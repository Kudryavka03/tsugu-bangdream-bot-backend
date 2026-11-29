import { Canvas, CanvasRenderingContext2D } from 'skia-canvas'
import { Band } from "@/types/Band"
import { Server, getServerByPriority } from "@/types/Server"
import { Song, SongMetaSkill } from "@/types/Song"
import { getSongMetaReference } from "@/types/SongQueryMeta"
import { drawText, releaseCanvas, setFontStyle } from "@/image/text"
import { resizeImage } from "@/components/utils"
import { drawDifficulityList, drawDifficulity, drawDifficulityListInListWithNotes, drawDifficulityListWithDiff, drawDifficulityWithNotes } from "@/components/list/difficulty"
import { globalDefaultServer, serverNameFullList } from "@/config"
import { drawList } from '../list'
import { drawDottedLine } from '@/image/dottedLine'
import { formatSeconds } from './time'
import mainAPI from '@/types/_Main'
import { drawRoundedImage } from '@/image/surfaceShadow'

type SongListMetaSkill = ReturnType<typeof getSongMetaReference>
const difficultyShortNames = ['EZ', 'NM', 'HD', 'EX', 'SP']

export interface SongQueryMetaReference {
    fever: SongListMetaSkill
    noFever: SongListMetaSkill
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
    skill?: SongListMetaSkill
): Promise<void> {
    var server = getServerByPriority(song.publishedAt, displayedServerList)
    var songImage = await song.getSongJacketImage()

    drawRoundedImage(ctx, songImage, x + 50, y + 5, 65, 65, { radius: 8 })
    //id
    var IDImage = await drawText({
        text: song.songId.toString(),
        textSize: 23,
        lineHeight: 37.5,
        maxWidth: 800
    })
    ctx.drawImage(IDImage, x, y)
    let feverStatus = false // 是否指定了fever
    if (useFever !=null && useFever !=undefined) feverStatus = true
    //曲名与乐队名
    var fullText = `${song.musicTitle[server]}\n`
    const candidateIds = difficulty == null ? [2, 3, 4] : [difficulty]
    const noMetaText = difficulty == null ? `该歌曲在${serverNameFullList[displayedServerList[0]]}尚未实装` : '该难度暂无出分数据'
    // 未指定难度时，继续展示 HD/EX/SP 中出分最高的两个难度。
    if (song.hasMeta && feverStatus) {
       // console.log(feverStatus,useFever)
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
            //const metaFalse = song.calcMeta(false, id)
            const percent = Math.round(meta / referenceMeta * 10000) / 100
            //const percentFalse = Math.round(metaFalse / sosMeta * 1000) / 10
            candidates.push({ id, metaTrue:meta, metaFalse:meta, percentTrue:percent, percentFalse:percent })
        }
        if (candidates.length === 0) {
            fullText += noMetaText
        } else {
            const scoreKey = (c: {metaTrue:number, metaFalse:number}) => {
                if (useFever === true) return c.metaTrue
                if (useFever === false) return c.metaFalse
                return c.metaTrue // default: match drawEventStageSongHorizontal (uses fever)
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
    } else if (song.hasMeta && !feverStatus){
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
            const scoreKey = (c: {metaTrue:number, metaFalse:number}) => {
                if (useFever === true) return c.metaTrue
                if (useFever === false) return c.metaFalse
                return c.metaTrue // default: match drawEventStageSongHorizontal (uses fever)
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
    } else{
        fullText += noMetaText
    }
    if (!text) {
        //如果没有传入text参数，使用乐队名
        fullText += `\n${new Band(song.bandId).bandName[server]}`
    }
    else {
        //如果传入了text参数，使用text参数代替乐队名
        fullText += `\n${text}`
    }
    fullText += ` ${formatSeconds(song.length)} \n`
    var textImage = await drawText({
        text: fullText,
        textSize: 18,
        lineHeight: 25, //37.5
        maxWidth: 800
    })
    ctx.drawImage(textImage, x + 120, y)


    //难度
    if (difficulty == null) {
        var difficultyImage = await drawDifficulityListInListWithNotes(song, 50, 10)
    }
    else {
        var difficultyImage = await drawDifficulity(difficulty, song.difficulty[difficulty].playLevel, 45, true,song.notes?.[difficulty])
        //var difficultyImage = await drawDifficulityWithNotes(difficulty, song.difficulty[difficulty].playLevel, 45,true,song.notes[difficulty])
    }
    ctx.drawImage(difficultyImage, x + 800 - difficultyImage.width, y + 75 / 2 - difficultyImage.height / 2)
}

export async function drawSongInListForQuerySong(song: Song, difficulty?: number, text?: string, displayedServerList: Server[] = globalDefaultServer, useFever?: boolean, queryMetaReference?: SongQueryMetaReference, skill?: SongListMetaSkill): Promise<Canvas> {
    var canvas = new Canvas(800, 75)
    await drawSongInListForQuerySongInto(canvas.getContext("2d"), 0, 0, song, difficulty, text, displayedServerList, useFever, queryMetaReference, skill)
    return canvas
}

export async function drawSongInList(song: Song, difficulty?: number, text?: string, displayedServerList: Server[] = globalDefaultServer): Promise<Canvas> {
    var server = getServerByPriority(song.publishedAt, displayedServerList)
    var songImage = await song.getSongJacketImage()

    var canvas = new Canvas(800, 75)
    var ctx = canvas.getContext("2d")
    drawRoundedImage(ctx, songImage, 50, 5, 65, 65, { radius: 8 })
    //id
    var IDImage = await drawText({
        text: song.songId.toString(),
        textSize: 23,
        lineHeight: 37.5,
        maxWidth: 800
    })
    ctx.drawImage(IDImage, 0, 0)

    //曲名与乐队名
    var fullText = `${song.musicTitle[server]}`
    if (!text) {
        //如果没有传入text参数，使用乐队名
        fullText += `\n${new Band(song.bandId).bandName[server]}`
    }
    else {
        //如果传入了text参数，使用text参数代替乐队名
        fullText += `\n${text}`
    }
    var textImage = await drawText({
        text: fullText,
        textSize: 23,
        lineHeight: 37.5,
        maxWidth: 800
    })
    ctx.drawImage(textImage, 120, 0)


    //难度
    if (difficulty == undefined) {
        var difficultyImage = await drawDifficulityListInListWithNotes(song, 50, 10)
    }
    else {
        var difficultyImage = await drawDifficulity(difficulty, song.difficulty[difficulty].playLevel, 45, true,song.notes?.[difficulty])
        //var difficultyImage = await drawDifficulityWithNotes(difficulty, song.difficulty[difficulty].playLevel, 45,true,song.notes[difficulty])
    }
    ctx.drawImage(difficultyImage, 800 - difficultyImage.width, 75 / 2 - difficultyImage.height / 2)
    return canvas
}

export async function drawSongListInList(songs: Song[], difficulty?: number, text?: string, displayedServerList: Server[] = globalDefaultServer): Promise<Canvas> {
    let height: number = 75 * songs.length + 10 * (songs.length - 1)
    let canvas = new Canvas(760, height)
    let ctx = canvas.getContext("2d")
    let x = 0
    let y = 0
    let views: Canvas[] = []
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
    for (let i = 0; i < songs.length; i++) {
        views.push(resizeImage({ image: await drawSongInList(songs[i], difficulty, text, displayedServerList), widthMax: 760 }))
        views.push(line)
    }
    views.pop()
    for (let i = 0; i < views.length; i++) {
        ctx.drawImage(views[i], x, y)
        y += views[i].height
    }
    return await drawList({
        key: '歌榜歌曲',
        content: [canvas],
        textSize: canvas.height,
        lineHeight: canvas.height + 20,
        spacing: 0
    })
}
export async function drawSongListInListWithMoreDetail(songs: Song[], difficulty?: number, text?: string, displayedServerList: Server[] = globalDefaultServer, useFever?: boolean, key = '歌榜歌曲', skill?: SongMetaSkill): Promise<Canvas> {
    let height: number = 75 * songs.length + 10 * (songs.length - 1)
    let canvas = new Canvas(760, height)
    let ctx = canvas.getContext("2d")
    let x = 0
    let y = 0
    let views: Canvas[] = []
    const metaSkill = useFever == null ? undefined : getSongMetaReference(useFever, skill)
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
    for (let i = 0; i < songs.length; i++) {
        views.push(resizeImage({ image: await drawSongInListForQuerySong(songs[i], difficulty, text, displayedServerList, useFever, undefined, metaSkill), widthMax: 760 }))
        views.push(line)
    }
    views.pop()
    for (let i = 0; i < views.length; i++) {
        ctx.drawImage(views[i], x, y)
        y += views[i].height
    }
    return await drawList({
        key: key,
        content: [canvas],
        textSize: canvas.height,
        lineHeight: canvas.height + 20,
        spacing: 0
    })
}
export async function drawSongListInListWithMoreDetailCustomKey(songs: Song[], difficulty?: number, text?: string, displayedServerList: Server[] = globalDefaultServer,useFever?:boolean,key?): Promise<Canvas> {
    let height: number = 75 * songs.length + 10 * (songs.length - 1)
    let canvas = new Canvas(760, height)
    let ctx = canvas.getContext("2d")
    let x = 0
    let y = 0
    let views: Canvas[] = []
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
    for (let i = 0; i < songs.length; i++) {
        views.push(resizeImage({ image: await drawSongInListForQuerySong(songs[i], difficulty, text, displayedServerList,useFever), widthMax: 760 }))
        views.push(line)
    }
    views.pop()
    for (let i = 0; i < views.length; i++) {
        ctx.drawImage(views[i], x, y)
        y += views[i].height
    }
    return await drawList({
        key: key,
        content: [canvas],
        textSize: canvas.height,
        lineHeight: canvas.height + 20,
        spacing: 0
    })
}
export async function drawSongListInListWithMoreDetailKey(songs: Song[], difficulty?: number, text?: string, displayedServerList: Server[] = globalDefaultServer,useFever?:boolean): Promise<Canvas> {
    let height: number = 75 * songs.length + 10 * (songs.length - 1)
    let canvas = new Canvas(760, height)
    let ctx = canvas.getContext("2d")
    let x = 0
    let y = 0
    let views: Canvas[] = []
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
    for (let i = 0; i < songs.length; i++) {
        views.push(resizeImage({ image: await drawSongInListForQuerySong(songs[i], difficulty, undefined, displayedServerList,useFever), widthMax: 760 }))
        views.push(line)
    }
    views.pop()
    for (let i = 0; i < views.length; i++) {
        ctx.drawImage(views[i], x, y)
        y += views[i].height
    }
    return await drawList({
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
    ctx.drawImage(titleImage, 20, 0)
    ctx.drawImage(bandImage, 20, titleImage.height)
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
    ctx.drawImage(IDImage, (width - jacketSize) / 2, topHeight + spacing + jacketSize)
    var difficultyImage = await drawDifficulityListWithDiff(song, difficulty, 60, 10)
    // if (difficulty == undefined) {
    //     var difficultyImage = drawDifficulityList(song, 60, 10)
    // }
    // else {
    //     var difficultyImage = drawDifficulity(difficulty, song.difficulty[difficulty].playLevel, 45)
    // }
    ctx.drawImage(difficultyImage, (width - difficultyImage.width) / 2, jacketSize + IDImage.height + spacing + spacing + topHeight)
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
    ctx.drawImage(IDImage, 0, jacketSize)
    var difficultyImage = await drawDifficulity(difficulty, song.difficulty[difficulty].playLevel, 60)
    // if (difficulty == undefined) {
    //     var difficultyImage = drawDifficulityList(song, 60, 10)
    // }
    // else {
    //     var difficultyImage = drawDifficulity(difficulty, song.difficulty[difficulty].playLevel, 45)
    // }
    ctx.drawImage(difficultyImage, jacketSize + spacing, (jacketSize - difficultyImage.height) / 2)
    return canvas
}
