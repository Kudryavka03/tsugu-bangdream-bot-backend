import { drawSongInList } from "@/components/list/song"
import { Song, SongMetaSkill, getMetaRanking } from "@/types/Song"
import { drawDatablock } from '@/components/dataBlock'
import { Image, Canvas } from 'skia-canvas'
import { drawDottedLine } from '@/image/dottedLine'
import { Server } from "@/types/Server"
import { globalDefaultServer, serverNameFullList } from "@/config"

// 紧凑化虚线分割
const line = drawDottedLine({
    width: 800,
    height: 10,
    startX: 5,
    startY: 5,
    endX: 795,
    endY: 5,
    radius: 2,
    gap: 10,
    color: "#a8a8a8"
})

export async function drawSongMetaListDataBlock(
    withFever: boolean,
    song: Song,
    topLeftText?: string,
    displayedServerList: Server[] = globalDefaultServer,
    skill?: SongMetaSkill,
    difficulty?: number
) {
    const rankings = displayedServerList.map(server => {
        const entries = getMetaRanking(withFever, server, skill)
        const songEntries = entries.filter(entry => entry.songId === song.songId)
        return { server, maxMeta: entries[0]?.meta, songEntries }
    })
    const list: Array<Image | Canvas> = []
    const difficultyIds = difficulty == null ? Object.keys(song.difficulty).map(Number) : [difficulty]
    for (const difficultyId of difficultyIds) {
        const labels: string[] = []
        for (const { server, maxMeta, songEntries } of rankings) {
            const entry = songEntries.find(songEntry => songEntry.difficulty === difficultyId)
            if (entry && maxMeta > 0) {
                const percent = Math.round(entry.meta / maxMeta * 10000) / 100
                labels.push(`${serverNameFullList[server]}: ${percent}% #${entry.rank + 1}`)
            }
        }
        list.push(await drawSongInList(song, difficultyId, labels.join(' '), displayedServerList))
        list.push(line)
    }

    list.pop()
    return drawDatablock({ list, topLeftText })
}

export async function drawMetaListDataBlock(Fever: boolean, server: Server, topLeftText?: string) {
    var metaRanking = getMetaRanking(Fever, server)
    var maxMeta = metaRanking[0].meta
    var list: Array<Image | Canvas> = []
    var max = 50
    for (let i = 0; i < max; i++) {
        if (i >= metaRanking.length) {
            break
        }
        var song = new Song(metaRanking[i].songId)
        var difficultyId = metaRanking[i].difficulty
        //保留两位小数
        var precent = metaRanking[i].meta / maxMeta * 100
        list.push(await drawSongInList(song, difficultyId, `相对分数: ${precent.toFixed(2)}% #${metaRanking[i].rank + 1}`))
        list.push(line)
    }
    list.pop()
    return (drawDatablock({ list, topLeftText }))
}
