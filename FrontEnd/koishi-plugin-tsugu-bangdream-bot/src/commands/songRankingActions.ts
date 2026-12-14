import type { RankingHint } from '../api/getReplyFromBackend'
import { isServer, Server } from '../types/Server'
import type { QQPanel } from './qqActions'

export interface SongQueryContext {
    explicitServer?: boolean
    explicitSong?: boolean
}

type SongQuery = { tier: number | 'all', mainServer: Server, songId?: number, eventId?: number }
const positiveId = (id: number) => Number.isSafeInteger(id) && id > 0

// Earlier servers return a text list followed by command examples. Parse IDs and
// titles only, never copy an executable command from the response.
function textHint(text: string): RankingHint | undefined {
    const missing = /^(?:国服|日服|国际服|台服|韩服)没有已开始的活动提供歌曲\s*([1-9]\d{0,2})\s*的单曲歌榜[。.]?$/.exec(text)
    if (missing) return { kind: 'song-event', eventId: Number(missing[1]) }
    const medley = /^组曲活动只提供整组歌榜，请输入 gb (?:all|\d+) (?:jp|cn|tw|en|kr) -e (\d+)$/.exec(text)
    if (medley) return { kind: 'medley', eventId: Number(medley[1]) }
    const [first, ...lines] = text.split(/\r?\n/)
    const event = /^第\s*(\d+)\s*期活动有多首歌曲，请选择一首查询。?$/.exec(first)
    if (!event) return
    const songs: { id: number, title: string }[] = []
    for (const line of lines) {
        if (/^(?:输入示例|也可输入)[:：]/.test(line)) break
        const song = /^(\d+)\s+(.+)$/.exec(line.trim())
        if (!song) return
        songs.push({ id: Number(song[1]), title: song[2] })
    }
    if (songs.length >= 2) return { kind: 'song-choices', eventId: Number(event[1]), songs }
}

export function songRankingPanel(
    query: SongQuery, text: string, hint?: RankingHint, context: SongQueryContext = {},
): QQPanel | undefined {
    const { tier, mainServer, songId, eventId } = query
    if (!isServer(mainServer) || (tier !== 'all' && !Number.isSafeInteger(tier))) return
    hint ??= textHint(text.trim())
    if (!hint || hint.kind === 'monthly-empty' || !positiveId(hint.eventId)) return
    const target = hint.eventId
    const server = Server[mainServer]
    const prefix = tier === 'all' ? 'gball' : `gb ${tier}`
    if (hint.kind === 'song-event') {
        if (eventId != null || context.explicitSong || songId !== target) return
        const matched = positiveId(hint.matchedEventId)
            ? `\n歌曲 ${target} 匹配到的是第 ${hint.matchedEventId} 期活动。` : ''
        return {
            title: '歌榜查询',
            description: `${text}${matched}\n\n您是不是要找${target}期活动的歌榜？`,
            rows: [[{
                label: `第 ${target} 期歌榜`,
                command: `${prefix}${context.explicitServer ? ' ' + server : ''} -e ${target}`,
            }]],
        }
    }
    if (eventId != null && target !== eventId) return
    if (hint.kind === 'medley') {
        return {
            title: `第 ${target} 期组曲歌榜`,
            description: '这期活动只提供整组歌榜，请按活动查询。',
            rows: [[{ label: '查看整组歌榜', command: `${prefix} ${server} -e ${target}` }]],
            fallback: text,
        }
    }
    if (hint.kind !== 'song-choices' || !Array.isArray(hint.songs)) return
    const { songs } = hint
    if (!songs.length || songs.length > 5 || songs.some(song => !song || !positiveId(song.id) ||
        typeof song.title !== 'string' || !song.title.trim() || /[\r\n]/.test(song.title)) ||
        new Set(songs.map(song => song.id)).size !== songs.length) return
    const description = songId ? `本期没有歌曲 ${songId}，请选择下方的歌曲。` : '请选择一首歌曲查询。'
    return {
        title: `第 ${target} 期活动歌榜 · ${tier === 'all' ? '全部档位' : 'T' + tier}`,
        description,
        rows: songs.map(({ id, title }) => [{
            label: `${id} ${title.trim()}`,
            command: `${prefix} ${id} ${target} ${server}`,
        }]),
        fallback: songId ? [text, ...songs.map(({ id, title }) => `${title}　${prefix} ${id} ${target} ${server}`)].join('\n') : text,
    }
}
