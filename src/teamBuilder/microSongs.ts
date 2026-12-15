import { Event, getDefaultCutoffEvent, getLatestSongRankingEventId, hasSongRanking } from '@/types/Event'
import { Server } from '@/types/Server'
import { defaultSongMetaSkill, Song } from '@/types/Song'
import type { SongSelection } from './types'
import { CalculationError } from './client'

export interface MicroRequest {
    normal?: boolean
    mirror?: boolean
    eventId?: number
    songId?: number
    songName?: string
    difficulty?: number
    slot?: number
    fps?: 60 | 120
    text?: boolean
    useEasyBG?: boolean
    compress?: boolean
}

type Choice = SongSelection & { name: string, slot?: number }
type Selection = { eventId: number, choices: Choice[] } |
    { event: Event, songs: SongSelection[], slot: number }

export function microSongName(song: Song, server: Server) {
    return song.musicTitle?.[server] || song.musicTitle?.find(Boolean) || `歌曲 ${song.songId}`
}

// Use the no-Fever default from the team builder. Explicit difficulties
// (including EASY = 0) must never be silently substituted.
export function microDifficulty(song: Song, difficulty?: number) {
    const levels = Object.keys(song.difficulty ?? {}).map(Number)
        .filter(id => id >= 0 && id <= 4 && song.difficulty[id]?.playLevel)
    if (!song.isExist || !levels.length) throw new CalculationError(`未收录歌曲 ${song.songId} 的谱面。`)
    if (difficulty !== undefined) {
        if (!levels.includes(difficulty)) {
            const names = ['EZ', 'NM', 'HD', 'EX', 'SP']
            throw new CalculationError(`歌曲 ${song.songId} 没有 ${names[difficulty]} 谱面，可选 ${levels.map(id => names[id]).join('、')}。`)
        }
        return difficulty
    }
    if (levels.every(id => song.meta?.[id]?.[defaultSongMetaSkill.duration])) return song.getMaxMetaDiffId(false)
    return levels.includes(3) ? 3 : Math.max(...levels)
}

async function rankingSongs(event: Event, server: Server): Promise<number[]> {
    // Fetch the detail once. preparePayload reuses this Event, including
    // event bonuses and the same chart selection that was offered on the card.
    const detail = await event.getData(false).catch(() => null)
    const lists = detail?.['musics']
    for (const region of new Set([server, Server.jp])) {
        const rows = lists?.[region]
        if (Array.isArray(rows)) {
            const ids = rows.slice().sort((a, b) => (a?.seq ?? Infinity) - (b?.seq ?? Infinity))
                .map(row => Number(row?.musicId ?? row)).filter(id => Number.isSafeInteger(id) && id > 0)
            if (ids.length) return [...new Set(ids)]
        }
        const ids = event.getSongIds(region)
        if (ids.length) return ids
    }
    return []
}

export async function selectMicroSongs(server: Server, input: MicroRequest): Promise<Selection> {
    const { eventId, songId, songName, difficulty, slot } = input
    const current = eventId == null ? getDefaultCutoffEvent(server) : undefined
    const id = eventId ?? (hasSongRanking(current?.eventType) ? current.eventId : getLatestSongRankingEventId(server))
    if (!id) throw new CalculationError('本服还没有歌榜活动，请用「微操计算 -e 332」指定活动。')
    const event = current?.eventId === id ? current : new Event(id)
    if (!event.isExist) throw new CalculationError(`活动 ${id} 不存在。`)
    if (!hasSongRanking(event.eventType)) throw new CalculationError(`活动 ${id} 没有歌榜，请用 -e 指定对邦、挑战或组曲活动。`)
    const medley = event.eventType === 'medley'
    if (slot != null && (!medley || ![1, 2, 3].includes(slot))) throw new CalculationError('只有组曲可指定曲位 1、2、3。')
    const custom = songId != null || !!songName
    const ids = !custom || medley ? await rankingSongs(event, server) : []
    if (medley && ids.length !== 3) throw new CalculationError(`活动 ${id} 缺少完整的三首组曲，请检查活动资料。`)
    if (!custom && !ids.length) throw new CalculationError(`活动 ${id} 暂无歌榜曲目，可用「微操计算 801 ex -e ${id}」自选。`)

    let candidates: Song[]
    if (songName) {
        const { resolveSongsForQuery } = await import('@/routers/searchTextInfo')
        const match = await resolveSongsForQuery([server, Server.jp], songName, server)
        if (match.ok === false) throw new CalculationError(match.error)
        candidates = match.songs
    } else {
        const options = songId != null ? [songId] : slot ? [ids[slot - 1]] : ids
        candidates = options.map(n => new Song(n))
    }
    const multiple = candidates.length > 1
    const choices: Choice[] = candidates.filter(song => !multiple ||
        (song.isExist && (difficulty == null || song.difficulty?.[difficulty]?.playLevel))).map(song => ({
        songId: song.songId, name: microSongName(song, server), difficulty: microDifficulty(song, difficulty),
        ...(medley && { slot: slot ?? (ids.indexOf(song.songId) + 1 || 1) }),
    }))
    if (!choices.length) throw new CalculationError('没有匹配该难度的谱面，请更换歌曲或难度。')
    if (multiple) return { eventId: id, choices }
    const selected = choices[0]
    const target = { songId: selected.songId, difficulty: selected.difficulty }
    // Medley combo, item choice and card exclusivity depend on all three
    // songs. The chosen slot only selects the image and this temporary edit.
    const songs = medley ? ids.map((n, i) => i === selected.slot - 1 ? target :
        { songId: n, difficulty: microDifficulty(new Song(n)) }) : [target]
    return { event, songs, slot: selected.slot ?? 1 }
}
