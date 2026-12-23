import { Canvas, CanvasRenderingContext2D, Image } from 'skia-canvas'
import { Song } from "@/types/Song"
import { drawText, drawTextMeasureText, drawTextToCtx, releaseCanvas } from "@/image/text"
import { difficultyColorList } from "@/types/Song"

const difficultyCanvasCache = new Map<string, Canvas>()
const difficultyImageCache = new Map<string, Image>()
const notesLineCanvasHeightCache = new Map<number, number>()

function getNotesCanvasHeight(imageHeight: number): number {
    let cached = notesLineCanvasHeightCache.get(imageHeight)
    if (cached === undefined) {
        const textSize = imageHeight / 3.5
        cached = Math.fround(textSize * 4 / 3)
        notesLineCanvasHeightCache.set(imageHeight, cached)
    }
    return cached
}

export async function drawDifficulityListInListWithNotesInto(
    ctx: CanvasRenderingContext2D,
    rightX: number,
    centerY: number,
    song: Song,
    imageHeight: number = 100,
    spacing: number = 10,
): Promise<void> {
    const difficultyKeys = Object.keys(song.difficulty)
    const difficultyCount = difficultyKeys.length
    if (difficultyCount === 0) return
    const totalWidth = imageHeight * difficultyCount + (difficultyCount - 1) * spacing
    const totalHeight = imageHeight + 10
    const baseX = rightX - totalWidth
    const baseY = centerY - totalHeight / 2
    const notesTextSize = imageHeight / 3.5
    const notesLineHeight = notesTextSize * 4 / 3
    const notesCanvasHeight = getNotesCanvasHeight(imageHeight)
    const hasNotes = song.notes && Object.keys(song.notes).length > 0

    for (let idx = 0; idx < difficultyKeys.length; idx++) {
        const i = parseInt(difficultyKeys[idx])
        const diffImage = await drawDifficulityImage(i, song.difficulty[i].playLevel, imageHeight - 10)
        const diffW = diffImage.width
        const blockX = baseX + i * (imageHeight + spacing)

        ctx.drawImage(diffImage, Math.round(blockX), Math.round(baseY + 2))

        const noteStr = !hasNotes ? "?" : song.notes[i].toString()
        const noteW = Math.max(1, Math.fround(drawTextMeasureText(noteStr, notesTextSize, 'old')))
        const notesTextX = blockX + diffW / 2 - noteW / 2 + 0.55
        const notesTextY = baseY + imageHeight - notesCanvasHeight + 11

        drawTextToCtx(ctx, notesTextX, notesTextY, {
            text: noteStr,
            textSize: notesTextSize,
            maxWidth: imageHeight * 3.5,
            lineHeight: notesLineHeight,
            forceSingleLine: true,
        })
    }
}

export async function drawDifficulityListInListWithNotes(song: Song, imageHeight: number = 100, spacing: number = 10,dif?:string): Promise<Canvas> {
    var difficultyCount = Object.keys(song.difficulty).length
    var totalWidth = imageHeight * difficultyCount + (difficultyCount - 1) * spacing
    var totalHeight = imageHeight + 10
    var canvas = new Canvas(Math.round(totalWidth), Math.round(totalHeight))
    var ctx = canvas.getContext("2d")
    await drawDifficulityListInListWithNotesInto(ctx, totalWidth, totalHeight / 2, song, imageHeight, spacing)
    return canvas
}
export async function drawDifficulityList(song: Song, imageHeight: number = 60, spacing: number = 10): Promise<Canvas> {
    var difficultyCount = Object.keys(song.difficulty).length
    var canvas = new Canvas(Math.round(imageHeight * difficultyCount + (difficultyCount - 1) * spacing), Math.round(imageHeight))
    var ctx = canvas.getContext("2d")
    for (var d in song.difficulty) {
        let i = parseInt(d)
        ctx.drawCanvas(await drawDifficulity(i, song.difficulty[i].playLevel, imageHeight), Math.round(i * (imageHeight + spacing)), 0)
    }
    return canvas
}
export async function drawDifficulityList2(song: Song, imageHeight: number = 60, spacing: number = 10): Promise<Canvas> {
    var difficultyCount = Object.keys(song.difficulty).length
    var canvas = new Canvas(Math.round(imageHeight * difficultyCount + (difficultyCount - 1) * spacing), Math.round(imageHeight))
    var ctx = canvas.getContext("2d")
    ctx.drawCanvas(new Canvas(Math.round(imageHeight), Math.round(imageHeight)),10,10)
    for (var d in song.difficulty) {
        let i = parseInt(d)
        ctx.drawCanvas(await drawDifficulity(i, song.difficulty[i].playLevel, imageHeight), Math.round(i * (imageHeight + spacing)), 0)
    }
    
    return canvas
}
export async function drawDifficulityWithNotes(difficultyType: number, playLevel: number, imageHeight: number,choose: boolean = true,notes?:number) {
    var tempcanv = new Canvas(Math.round(imageHeight), Math.round(imageHeight + 30))
    var ctx = tempcanv.getContext("2d")
    ctx.drawCanvas(await drawDifficulity(difficultyType,playLevel,imageHeight,choose),0,8)
    const notesText = await drawText({
        textSize: imageHeight / 3.5,
        text: notes.toString(),
        maxWidth: imageHeight * 3.5
    });
    ctx.drawCanvas(notesText, Math.round((tempcanv.width - notesText.width) / 2), Math.round(imageHeight + 8))
    return tempcanv
}


export async function drawDifficulity(difficultyType: number, playLevel: number, imageHeight: number,choose: boolean = true,notes?:number) {
    const cacheKey = `${difficultyType}:${playLevel}:${imageHeight}:${choose ? 1 : 0}:${notes ?? ''}`
    const cachedCanvas = difficultyCanvasCache.get(cacheKey)
    if (cachedCanvas) return cachedCanvas
    const h = Math.max(1, Math.round(imageHeight))
    var tempcanv = new Canvas(h, notes ? h + 30 : h)
    tempcanv.gpu = false
    var ctx = tempcanv.getContext("2d")
    let offset = notes?8:0
    //if (notes) ctx.drawImage(null,0,8)
    if (difficultyColorList[difficultyType] != undefined) {
        ctx.fillStyle = difficultyColorList[difficultyType]
    }
    else {
        ctx.fillStyle = "#f1f1f1"
    }
    if (choose) {
        ctx.arc(imageHeight / 2, (imageHeight / 2) + offset, imageHeight / 2, 0, 2 * Math.PI)
        ctx.fill()
    }
    else {
        ctx.lineWidth = 5
        ctx.arc(imageHeight / 2, imageHeight / 2, imageHeight / 2 - ctx.lineWidth / 2, 0, 2 * Math.PI)
        ctx.stroke()
    }
    var levelText = await drawText({
        textSize: imageHeight / 3 * 2,
        text: playLevel.toString(),
        maxWidth: imageHeight * 3
    })
    ctx.drawCanvas(levelText, Math.round(imageHeight / 2 - levelText.width / 2), Math.round((imageHeight / 2) + offset - levelText.height / 2))
    if(notes){
        const notesText = await drawText({
            textSize: imageHeight / 3.5,
            text: notes.toString(),
            maxWidth: imageHeight * 3.5
        });
        ctx.drawCanvas(notesText, Math.round((tempcanv.width - notesText.width) / 2), Math.round(imageHeight + offset))
    }
    difficultyCanvasCache.set(cacheKey, tempcanv)
    return (tempcanv)
}

/** Pre-rasterized cached difficulty badge Image for dense song lists. */
export async function drawDifficulityImage(difficultyType: number, playLevel: number, imageHeight: number, choose: boolean = true, notes?: number): Promise<Image> {
    const cacheKey = `${difficultyType}:${playLevel}:${imageHeight}:${choose ? 1 : 0}:${notes ?? ''}`
    const cachedImage = difficultyImageCache.get(cacheKey)
    if (cachedImage) return cachedImage
    const canvas = await drawDifficulity(difficultyType, playLevel, imageHeight, choose, notes)
    const image = new Image(canvas.toBufferSync('png'))
    difficultyImageCache.set(cacheKey, image)
    return image
}

export async function drawDifficulity2(difficultyType: number, playLevel: number, imageHeight: number,notes:number) {
    var tempcanv = new Canvas(Math.round(imageHeight + 60), Math.round(imageHeight + 60))
    var ctx = tempcanv.getContext("2d")
    if (difficultyColorList[difficultyType] != undefined) {
        ctx.fillStyle = difficultyColorList[difficultyType]
    }
    else {
        ctx.fillStyle = "#f1f1f1"
    }
    ctx.arc(imageHeight / 2, imageHeight / 2, imageHeight / 2, 0, 2 * Math.PI)
    ctx.fill()
    var levelText = await drawText({
        textSize: imageHeight / 3 * 2,
        text: playLevel.toString(),
        maxWidth: imageHeight * 3
    })
    ctx.drawCanvas(levelText, Math.round(imageHeight / 2 - levelText.width / 2), Math.round(imageHeight / 2 - levelText.height / 2))
    var noteNumber = await drawText({
        textSize: imageHeight / 3 * 2,
        text: notes.toString(),
        maxWidth: imageHeight * 3
    })
    ctx.drawCanvas(noteNumber, Math.round(imageHeight / 2 - levelText.width / 2), Math.round(imageHeight - levelText.height / 2))

    return (tempcanv)
}

export async function drawDifficulityListWithNotes(song: Song, imageHeight: number = 60, maxWidth = 800, difficulty?: number): Promise<Canvas> {
    const difficultyIds = difficulty == null ? Object.keys(song.difficulty).map(Number) : [difficulty]
    const difficultyCount = difficultyIds.length
    var canvas = new Canvas(Math.round(maxWidth), Math.round(imageHeight * 2))
    let spacing = (maxWidth - difficultyCount * imageHeight) / difficultyCount
    var ctx = canvas.getContext("2d")
    for (const difficultyId of difficultyIds) {
        const x = difficulty == null ? difficultyId * (imageHeight + spacing) : 0
        ctx.drawCanvas(await drawDifficulity(difficultyId, song.difficulty[difficultyId].playLevel, imageHeight), Math.round(x + imageHeight / 2), 0)
        let notesText = await drawText({
            textSize: imageHeight / 3 * 2,
            text: song.notes?.[difficultyId]?.toString() ?? '?',
            maxWidth: imageHeight * 3
        })
        ctx.drawCanvas(notesText, Math.round(x + imageHeight - notesText.width / 2), Math.round(imageHeight * 7 / 6))

    }
    return canvas
}

export async function drawDifficulityListWithDiff(song: Song, difficulty: number, imageHeight: number = 60, spacing: number = 10): Promise<Canvas> {
    var difficultyCount = Object.keys(song.difficulty).length
    var canvas = new Canvas(Math.round(imageHeight * difficultyCount + (difficultyCount - 1) * spacing), Math.round(imageHeight))
    var ctx = canvas.getContext("2d")
    for (var d in song.difficulty) {
        let i = parseInt(d)
        ctx.drawCanvas(await drawDifficulity(i, song.difficulty[i].playLevel, imageHeight, i == difficulty), Math.round(i * (imageHeight + spacing)), 0)
    }
    return canvas
}

