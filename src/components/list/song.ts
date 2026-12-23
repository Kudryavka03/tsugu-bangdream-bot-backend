import { Canvas, CanvasRenderingContext2D, Image } from 'skia-canvas'
import { Band } from "@/types/Band"
import { Server, getServerByPriority } from "@/types/Server"
import { Song, SongMetaSkill } from "@/types/Song"
import { getSongMetaReference } from "@/types/SongQueryMeta"
import { drawText, drawTextToCtx } from "@/image/text"
import {
    drawDifficulity,
    drawDifficulityImage,
    drawDifficulityListInListWithNotesInto,
    drawDifficulityListWithDiff,
} from "@/components/list/difficulty"
import { globalDefaultServer, serverNameFullList } from "@/config"
import { drawList } from '../list'
import { drawDottedLineImage } from '@/image/dottedLine'
import { formatSeconds } from './time'
import mainAPI from '@/types/_Main'
import { drawRoundedImage } from '@/image/surfaceShadow'
import { drawChild } from '@/image/resample'

type SongListMetaSkill = ReturnType<typeof getSongMetaReference>
const difficultyShortNames = ['EZ', 'NM', 'HD', 'EX', 'SP']

export interface SongQueryMetaReference {
    fever: SongListMetaSkill
    noFever: SongListMetaSkill
}

function resolveBandNameFast(bandId: number, server: Server): string {
    return mainAPI['bands']?.[bandId.toString()]?.['bandName']?.[server] ?? new Band(bandId).bandName[server]
}

export async function drawSongInListForQuerySongInto(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    song: Song,
    difficulty?: number,
    text?: string,
    displayedServerList: Server[] = globalDefaultServer,
    useFever?: boolean,
    queryMetaReference?: SongQueryMetaReference,
    skill?: SongListMetaSkill,
    rowWidth: number = 800,
    jacket?: Image,
): Promise<void> {
    const server = getServerByPriority(song.publishedAt, displayedServerList)
    drawRoundedImage(ctx, jacket ?? await song.getSongJacketImage(), x + 50, y + 5, 65, 65, { radius: 8 })

    // id（直接绘制到目标ctx，零子Canvas）
    drawTextToCtx(ctx, x, y, {
        text: song.songId.toString(),
        textSize: 23,
        lineHeight: 37.5,
        maxWidth: rowWidth,
    })

    const feverStatus = useFever != null && useFever != undefined
    let fullText = `${song.musicTitle[server]}\n`
    const candidateIds = difficulty == null ? [2, 3, 4] : [difficulty]
    const noMetaText = difficulty == null ? `该歌曲在${serverNameFullList[displayedServerList[0]]}尚未实装` : '该难度暂无出分数据'

    if (song.hasMeta && feverStatus) {
        const referenceMeta = skill?.referenceMeta ?? new Song(306).calcMeta(useFever, 3)
        const candidates: Array<{
            id: number,
            metaTrue: number,
            metaFalse: number,
            percentTrue: number,
            percentFalse: number
        }> = []
        for (const id of candidateIds) {
            if (song.difficulty[id] === undefined || song.meta[id] === undefined) continue
            const meta = song.calcMeta(useFever, id, skill?.scoreUp, skill?.duration)
            const percent = Math.round(meta / referenceMeta * 10000) / 100
            candidates.push({ id, metaTrue: meta, metaFalse: meta, percentTrue: percent, percentFalse: percent })
        }
        if (candidates.length === 0) {
            fullText += noMetaText
        } else {
            const scoreKey = (c: { metaTrue: number, metaFalse: number }) => {
                if (useFever === true) return c.metaTrue
                if (useFever === false) return c.metaFalse
                return c.metaTrue
            }
            candidates.sort((a, b) => scoreKey(b) - scoreKey(a))
            const top = candidates.slice(0, 2)
            for (const c of top) {
                const short = difficultyShortNames[c.id]
                if (useFever === true) {
                    fullText += `${short}分数 ${c.percentTrue}% `
                } else if (useFever === false) {
                    fullText += `${short}分数 ${c.percentFalse}% `
                } else {
                    fullText += `${short}分数 ${c.percentTrue}%/${c.percentFalse}% `
                }
            }
        }
    } else if (song.hasMeta && !feverStatus) {
        const feverSkill = queryMetaReference?.fever
        const noFeverSkill = queryMetaReference?.noFever
        const referenceMetaTrue = feverSkill?.referenceMeta ?? new Song(306).calcMeta(true, 3)
        const referenceMetaFalse = noFeverSkill?.referenceMeta ?? new Song(306).calcMeta(false, 3)
        const candidates: Array<{
            id: number,
            metaTrue: number,
            metaFalse: number,
            percentTrue: number,
            percentFalse: number
        }> = []
        for (const id of candidateIds) {
            if (song.difficulty[id] === undefined || song.meta[id] === undefined) continue
            const metaTrue = song.calcMeta(true, id, feverSkill?.scoreUp, feverSkill?.duration)
            const metaFalse = song.calcMeta(false, id, noFeverSkill?.scoreUp, noFeverSkill?.duration)
            const percentTrue = Math.round(metaTrue / referenceMetaTrue * 10000) / 100
            const percentFalse = Math.round(metaFalse / referenceMetaFalse * 10000) / 100
            candidates.push({ id, metaTrue, metaFalse, percentTrue, percentFalse })
        }
        if (candidates.length === 0) {
            fullText += noMetaText
        } else {
            const scoreKey = (c: { metaTrue: number, metaFalse: number }) => {
                if (useFever === true) return c.metaTrue
                if (useFever === false) return c.metaFalse
                return c.metaTrue
            }
            candidates.sort((a, b) => scoreKey(b) - scoreKey(a))
            const top = candidates.slice(0, 2)
            for (const c of top) {
                const short = difficultyShortNames[c.id]
                if (useFever === true) {
                    fullText += `${short}分数 ${c.percentTrue}% `
                } else if (useFever === false) {
                    fullText += `${short}分数 ${c.percentFalse}% `
                } else {
                    fullText += `${short}分数${c.percentTrue}%/${c.percentFalse}% `
                }
            }
        }
    } else {
        fullText += noMetaText
    }
    if (!text) {
        fullText += `\n${resolveBandNameFast(song.bandId, server)}`
    } else {
        fullText += `\n${text}`
    }
    fullText += ` ${formatSeconds(song.length)} \n`
    drawTextToCtx(ctx, x + 120, y, {
        text: fullText,
        textSize: 18,
        lineHeight: 25,
        maxWidth: rowWidth,
    })

    // 难度（直绘或命中全局难度圆缓存，零子Canvas分配）
    if (difficulty == null) {
        await drawDifficulityListInListWithNotesInto(ctx, x + rowWidth, y + 75 / 2, song, 50, 10)
    } else {
        const difficultyImage = await drawDifficulityImage(difficulty, song.difficulty[difficulty].playLevel, 45, true, song.notes?.[difficulty])
        ctx.drawImage(difficultyImage, Math.round(x + rowWidth - difficultyImage.width), Math.round(y + 75 / 2 - difficultyImage.height / 2))
    }
}

export async function drawSongInListForQuerySong(song: Song, difficulty?: number, text?: string, displayedServerList: Server[] = globalDefaultServer, useFever?: boolean, queryMetaReference?: SongQueryMetaReference, skill?: SongListMetaSkill): Promise<Canvas> {
    const canvas = new Canvas(800, 75)
    await drawSongInListForQuerySongInto(canvas.getContext("2d"), 0, 0, song, difficulty, text, displayedServerList, useFever, queryMetaReference, skill)
    return canvas
}

export async function drawSongInListInto(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    song: Song,
    difficulty?: number,
    text?: string,
    displayedServerList: Server[] = globalDefaultServer,
    rowWidth: number = 800,
    jacket?: Image,
): Promise<void> {
    const server = getServerByPriority(song.publishedAt, displayedServerList)
    drawRoundedImage(ctx, jacket ?? await song.getSongJacketImage(), x + 50, y + 5, 65, 65, { radius: 8 })

    drawTextToCtx(ctx, x, y, {
        text: song.songId.toString(),
        textSize: 23,
        lineHeight: 37.5,
        maxWidth: rowWidth,
    })

    let fullText = `${song.musicTitle[server]}`
    if (!text) {
        fullText += `\n${resolveBandNameFast(song.bandId, server)}`
    } else {
        fullText += `\n${text}`
    }
    drawTextToCtx(ctx, x + 120, y, {
        text: fullText,
        textSize: 23,
        lineHeight: 37.5,
        maxWidth: rowWidth,
    })

    if (difficulty == undefined) {
        await drawDifficulityListInListWithNotesInto(ctx, x + rowWidth, y + 75 / 2, song, 50, 10)
    } else {
        const difficultyImage = await drawDifficulityImage(difficulty, song.difficulty[difficulty].playLevel, 45, true, song.notes?.[difficulty])
        ctx.drawImage(difficultyImage, Math.round(x + rowWidth - difficultyImage.width), Math.round(y + 75 / 2 - difficultyImage.height / 2))
    }
}

export async function drawSongInList(song: Song, difficulty?: number, text?: string, displayedServerList: Server[] = globalDefaultServer): Promise<Canvas> {
    const canvas = new Canvas(800, 75)
    await drawSongInListInto(canvas.getContext("2d"), 0, 0, song, difficulty, text, displayedServerList)
    return canvas
}

const embeddedSongLine = drawDottedLineImage({
    width: 760,
    height: 10,
    startX: 5,
    startY: 5,
    endX: 755,
    endY: 5,
    radius: 2,
    gap: 10,
    color: "#a8a8a8"
})

async function renderEmbeddedSongCanvas(
    songs: Song[],
    drawInto: (ctx: CanvasRenderingContext2D, y: number, song: Song, jacket: Image) => Promise<void>,
): Promise<Canvas> {
    const height = Math.max(1, 75 * songs.length + 10 * (songs.length - 1))
    const canvas = new Canvas(760, height)
    if (songs.length === 0) return canvas
    const ctx = canvas.getContext("2d")
    const stride = 75 + embeddedSongLine.height
    const jackets = await Promise.all(songs.map(song => song.getSongJacketImage()))
    for (let i = 0; i < songs.length; i++) {
        const y = i * stride
        await drawInto(ctx, y, songs[i], jackets[i])
        if (i < songs.length - 1) {
            ctx.drawImage(embeddedSongLine, 0, y + 75)
        }
    }
    return canvas
}

export async function drawSongListInList(songs: Song[], difficulty?: number, text?: string, displayedServerList: Server[] = globalDefaultServer): Promise<Canvas> {
    const canvas = await renderEmbeddedSongCanvas(songs, (ctx, y, song, jacket) =>
        drawSongInListInto(ctx, 0, y, song, difficulty, text, displayedServerList, 760, jacket)
    )
    return drawList({
        key: '歌榜歌曲',
        content: [canvas],
        textSize: canvas.height,
        lineHeight: canvas.height + 20,
        spacing: 0
    })
}
export async function drawSongListInListWithMoreDetail(songs: Song[], difficulty?: number, text?: string, displayedServerList: Server[] = globalDefaultServer, useFever?: boolean, key = '歌榜歌曲', skill?: SongMetaSkill): Promise<Canvas> {
    const metaSkill = useFever == null ? undefined : getSongMetaReference(useFever, skill)
    const canvas = await renderEmbeddedSongCanvas(songs, (ctx, y, song, jacket) =>
        drawSongInListForQuerySongInto(ctx, 0, y, song, difficulty, text, displayedServerList, useFever, undefined, metaSkill, 760, jacket)
    )
    return drawList({
        key: key,
        content: [canvas],
        textSize: canvas.height,
        lineHeight: canvas.height + 20,
        spacing: 0
    })
}
export async function drawSongListInListWithMoreDetailCustomKey(songs: Song[], difficulty?: number, text?: string, displayedServerList: Server[] = globalDefaultServer,useFever?:boolean,key?): Promise<Canvas> {
    const canvas = await renderEmbeddedSongCanvas(songs, (ctx, y, song, jacket) =>
        drawSongInListForQuerySongInto(ctx, 0, y, song, difficulty, text, displayedServerList, useFever, undefined, undefined, 760, jacket)
    )
    return drawList({
        key: key,
        content: [canvas],
        textSize: canvas.height,
        lineHeight: canvas.height + 20,
        spacing: 0
    })
}
export async function drawSongListInListWithMoreDetailKey(songs: Song[], difficulty?: number, text?: string, displayedServerList: Server[] = globalDefaultServer,useFever?:boolean): Promise<Canvas> {
    const canvas = await renderEmbeddedSongCanvas(songs, (ctx, y, song, jacket) =>
        drawSongInListForQuerySongInto(ctx, 0, y, song, difficulty, undefined, displayedServerList, useFever, undefined, undefined, 760, jacket)
    )
    return drawList({
        key: text,
        content: [canvas],
        textSize: canvas.height,
        lineHeight: canvas.height + 20,
        spacing: 0
    })
}
export async function drawSongInListBig(song: Song, difficulty?: number, displayedServerList: Server[] = globalDefaultServer): Promise<Canvas> {
    var server = getServerByPriority(song.publishedAt, displayedServerList)
    const width = 400, spacing = 20, jacketSize = 250
    var titleImage = await drawText({
        text: song.musicTitle[server],
        textSize: 40,
        maxWidth: width - 2 * spacing
    })
    var bandImage = await drawText({
        text: new Band(song.bandId).bandName[server],
        textSize: 30,
        maxWidth: width - 2 * spacing
    })
    var topHeight = titleImage.height + bandImage.height
    var canvas = new Canvas(width, jacketSize + 150 + topHeight)
    var ctx = canvas.getContext("2d")
    drawChild(ctx, titleImage, 20, 0)
    drawChild(ctx, bandImage, 20, titleImage.height)
    drawRoundedImage(
        ctx,
        await song.getSongJacketImage(),
        (width - jacketSize) / 2,
        topHeight + spacing,
        jacketSize,
        jacketSize,
        { radius: 16 },
    )
    var IDImage = await drawText({
        text: 'ID:' + song.songId.toString(),
        textSize: 30,
        lineHeight: 37.5,
        maxWidth: jacketSize,
        color: '#a7a7a7'
    })
    drawChild(ctx, IDImage, (width - jacketSize) / 2, topHeight + spacing + jacketSize)
    var difficultyImage = await drawDifficulityListWithDiff(song, difficulty, 60, 10)
    // if (difficulty == undefined) {
    //     var difficultyImage = drawDifficulityList(song, 60, 10)
    // }
    // else {
    //     var difficultyImage = drawDifficulity(difficulty, song.difficulty[difficulty].playLevel, 45)
    // }
    drawChild(ctx, difficultyImage, (width - difficultyImage.width) / 2, jacketSize + IDImage.height + spacing + spacing + topHeight)
    return canvas
}
export async function drawSongInListMid(song: Song, difficulty?: number, displayedServerList: Server[] = globalDefaultServer): Promise<Canvas> {
    var server = getServerByPriority(song.publishedAt, displayedServerList)
    const height = 210, spacing = 10, jacketSize = 180
    var canvas = new Canvas(jacketSize + 150, height)
    var ctx = canvas.getContext("2d")
    drawRoundedImage(ctx, await song.getSongJacketImage(), 0, 0, jacketSize, jacketSize, { radius: 14 })
    var IDImage = await drawText({
        text: 'ID:' + song.songId.toString(),
        textSize: 30,
        lineHeight: 37.5,
        maxWidth: jacketSize,
        color: '#a7a7a7'
    })
    drawChild(ctx, IDImage, 0, jacketSize)
    var difficultyImage = await drawDifficulity(difficulty, song.difficulty[difficulty].playLevel, 60)
    // if (difficulty == undefined) {
    //     var difficultyImage = drawDifficulityList(song, 60, 10)
    // }
    // else {
    //     var difficultyImage = drawDifficulity(difficulty, song.difficulty[difficulty].playLevel, 45)
    // }
    drawChild(ctx, difficultyImage, jacketSize + spacing, (jacketSize - difficultyImage.height) / 2)
    return canvas
}
