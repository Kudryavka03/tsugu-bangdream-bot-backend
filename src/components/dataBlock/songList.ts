import { drawSongInList, drawSongInListInto } from "@/components/list/song"
import { Song } from "@/types/Song"
import { drawDatablock } from '@/components/dataBlock'
import { Image, Canvas, CanvasRenderingContext2D } from 'skia-canvas'
import { drawDottedLine } from '@/image/dottedLine'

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

export async function drawSongListDataBlock(
    songList: Song[],
    topLeftText?: string,
    renderSong?: (song: Song) => Promise<Canvas>,
    renderSongInto?: (ctx: CanvasRenderingContext2D, x: number, y: number, song: Song) => Promise<void>,
) {
    if (songList.length === 0) {
        return drawDatablock({ list: [], topLeftText })
    }
    if (renderSongInto || !renderSong) {
        const intoFn = renderSongInto ?? ((ctx: CanvasRenderingContext2D, x: number, y: number, s: Song) => drawSongInListInto(ctx, x, y, s))
        const rowStride = 75 + line.height
        const totalHeight = songList.length * 75 + Math.max(0, songList.length - 1) * line.height
        const colCanvas = new Canvas(800, totalHeight)
        const ctx = colCanvas.getContext('2d')
        await Promise.all(
            songList.map(async (song, idx) => {
                const y = idx * rowStride
                await intoFn(ctx, 0, y, song)
                if (idx < songList.length - 1) {
                    ctx.drawImage(line, 0, y + 75)
                }
            })
        )
        return drawDatablock({ list: [colCanvas], topLeftText })
    }
    var list: Array<Image | Canvas> = []
    var drawSongInListResult = await Promise.all(songList.map(s => renderSong(s)))
    for (var r of drawSongInListResult) {
        list.push(r)
        list.push(line)
    }
    list.pop()
    return drawDatablock({ list, topLeftText })
}
export async function drawSongListWithoutDataBlock(songList: Song[], topLeftText?: string) {
    var list: Array<Image | Canvas> = []
    var drawSongInListPromise = []
    for (let i = 0; i < songList.length; i++) {
        drawSongInListPromise.push(drawSongInList(songList[i]))
    }
    var drawSongInListResult = await Promise.all(drawSongInListPromise)
    for(var r of drawSongInListResult){
        list.push(r)
        list.push(line)
    }
    list.pop()
    return (list)
}
