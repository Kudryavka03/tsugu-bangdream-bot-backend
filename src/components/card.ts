import { assetsRootPath } from '@/config'
import { setFontStyle } from '@/image/text'
import { Band } from '@/types/Band'
import { Attribute } from '@/types/Attribute'
import { Card } from '@/types/Card'
import { Image, Canvas, loadImage } from 'skia-canvas'
import { downloadFileCache } from '@/api/downloadFileCache'
import { drawCardIconSkill } from '@/components/skill'
import * as path from 'path'
import { Skill } from '@/types/Skill'
import { Bestdoriurl } from "@/config"
import { drawCrispImage } from '@/image/resample'
import { assetErrorImage, loadImageFromPath } from '@/image/utils';
import { loadOrCreateDiskThumb } from '@/image/renderScope';
import { parentPort, threadId,isMainThread  } from'worker_threads';
import { Server } from '@/types/Server'
var cardTypeIconList: { [type: string]: Image } = {}
var starList: { [type: string]: Image } = {}
var limitBreakIcon: Image
const cardIconFrameCache = new Map<string, Promise<Image>>()
const cardIllustrationFrameCache = new Map<string, Promise<Image>>()


if (!isMainThread && parentPort) {
    console.log = (...args) => {
      parentPort!.postMessage({
        type: 'log',
        threadId,
        args
      });
    };
  }
var loadImageOnceFinished = false
export async function loadImageOnce() {
    if(!loadImageOnceFinished){
    cardTypeIconList.limited = await loadImageFromPath(path.join(assetsRootPath, '/Card/L.png'));
    cardTypeIconList.dreamfes = await loadImageFromPath(path.join(assetsRootPath, '/Card/D.png'));
    cardTypeIconList.kirafes = await loadImageFromPath(path.join(assetsRootPath, '/Card/K.png'));
    cardTypeIconList.birthday = await loadImageFromPath(path.join(assetsRootPath, '/Card/B.png'));
    starList.normal = await loadImageFromPath(path.join(assetsRootPath, '/Card/star.png'));
    starList.trained = await loadImageFromPath(path.join(assetsRootPath, '/Card/star_trained.png'));
    limitBreakIcon = await loadImageFromPath(path.join(assetsRootPath, '/Card/limitBreakRank.png'));
    
    loadImageOnceFinished = true
    }
}
//if (isMainThread)loadImageOnce()
loadImageOnce()
//根据稀有度与属性，获得图标框
async function getCardIconFrame(rarity: number, attribute: 'cool' | 'happy' | 'pure' | 'powerful'): Promise<Image> {
    const baseUrl = `${Bestdoriurl}/res/image/card-`
    if (rarity == 1) {
        var imageUrl = baseUrl + '1-' + attribute + '.png'

    }
    else {
        var imageUrl = baseUrl + rarity.toString() + '.png'
    }
    const cached = cardIconFrameCache.get(imageUrl)
    if (cached) return await cached
    const pending = downloadFileCache(imageUrl).then((buffer) => loadImage(buffer))
    cardIconFrameCache.set(imageUrl, pending)
    try {
        return await pending
    } catch (error) {
        cardIconFrameCache.delete(imageUrl)
        throw error
    }
}

//根据稀有度与属性，获得插画框
async function getCardIllustrationFrame(rarity: number, attribute: 'cool' | 'happy' | 'pure' | 'powerful'): Promise<Image> {
    const baseUrl = `${Bestdoriurl}/res/image/frame-`
    if (rarity == 1) {
        var imageUrl = baseUrl + '1-' + attribute + '.png'

    }
    else {
        var imageUrl = baseUrl + rarity.toString() + '.png'
    }
    const cached = cardIllustrationFrameCache.get(imageUrl)
    if (cached) return await cached
    const pending = downloadFileCache(imageUrl).then((buffer) => loadImage(buffer))
    cardIllustrationFrameCache.set(imageUrl, pending)
    try {
        return await pending
    } catch (error) {
        cardIllustrationFrameCache.delete(imageUrl)
        throw error
    }
}




interface drawCardIconOptions {
    card: Card
    trainingStatus: boolean,
    illustTrainingStatus?: boolean,
    limitBreakRank?: number,
    level?: number,
    cardIdVisible?: boolean,
    skillTypeVisible?: boolean,
    cardTypeVisible?: boolean,
    skillLevel?: number,
    server?:Server
}

//画卡icon
export async function drawCardIcon({
    card,
    trainingStatus,
    illustTrainingStatus,
    limitBreakRank = 0,
    cardIdVisible = false,
    skillTypeVisible = false,
    cardTypeVisible = true,
    skillLevel,
    server
}: drawCardIconOptions): Promise<Canvas> {
    trainingStatus = card.ableToTraining(trainingStatus)
    illustTrainingStatus ??= trainingStatus
    //console.log("drawCardIcon")
    const canvas: Canvas = cardIdVisible ? new Canvas(180, 210) : new Canvas(180, 180);
    const ctx = canvas.getContext('2d');
    if (card.cardId === 947) illustTrainingStatus = false
    if (!loadImageOnceFinished) await loadImageOnce()
    // ★ 所有异步操作先不 await，而是创建 Promise
    const pCardIcon = card.getCardIconImage(illustTrainingStatus,server);
    const pFrame = getCardIconFrame(card.rarity, card.attribute);
    const pAttributeIcon = new Attribute(card.attribute).getIcon();
    const pBandIcon = new Band(card.bandId).getIcon();

    let pSkillTypeIcon: Promise<Canvas> | undefined;
    if (skillTypeVisible) {
        const skill = new Skill(card.skillId)
        pSkillTypeIcon = drawCardIconSkill(skill)
    }

    // ★ 等待所有 Promise 一次性并发完成
    const [
        cardIcon,
        frame,
        attributeIcon,
        bandIcon,
        skillTypeIcon
    ] = await Promise.all([
        pCardIcon,
        pFrame,
        pAttributeIcon,
        pBandIcon,
        pSkillTypeIcon ?? Promise.resolve(undefined)
    ]);

    // === 从这里开始完全与你原来的绘图逻辑一致 ===

    drawCrispImage(ctx, cardIcon, 0, 0, 180, 180);

    if (cardIdVisible) {
        ctx.textAlign = 'start'
        ctx.textBaseline = 'middle'
        setFontStyle(ctx, 30, 'old')
        ctx.fillStyle = '#a7a7a7'
        ctx.fillText(`ID:${card.cardId}`, 4, 195)
    }

    if (skillLevel != undefined) {
        ctx.fillStyle = '#ff0000'
        ctx.fillRect(138, 91, 35, 39)
        ctx.fillStyle = '#ffffff'
        ctx.textAlign = 'center'
        setFontStyle(ctx, 35, 'old')
        ctx.fillText(skillLevel.toString(), 155.5, 107.5)
    } else if (cardTypeVisible) {
        if (cardTypeIconList[card.type] != undefined) {
            ctx.drawImage(cardTypeIconList[card.type], 138, 91)
        }
    }

    if (skillTypeIcon) {
        ctx.drawImage(skillTypeIcon, 180 - skillTypeIcon.width, 142)
    }

    ctx.drawImage(frame, 0, 0);
    drawCrispImage(ctx, attributeIcon, 132.5, 3, 45.26, 45.26);
    drawCrispImage(ctx, bandIcon, 0, 0, 45, 45);

    if (limitBreakRank != 0) {
        drawCrispImage(ctx, limitBreakIcon, 137, 51, 39, 39)
        setFontStyle(ctx, 25, 'old')
        ctx.fillStyle = '#ffffff'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(limitBreakRank.toString(), 155, 70)
    }

    const star = trainingStatus?starList.trained : starList.normal
    for (var i = 0; i < card.rarity; i++) {
        drawCrispImage(ctx, star, 4, 150 - 26 * i, 29, 29)
    }

    return canvas;
}

/**
 * Disk-backed lossless pre-baked 180px card icon for static views
 * (`limitBreakRank === 0 && skillLevel === undefined`).
 * Always persists only the canonical `card_180` tier on disk (`180x180` or `180x210`)
 * so all views share a single disk cache entry per card, scaling in memory when `targetWidth` is requested.
 */
export async function drawCardIconCached(
    options: drawCardIconOptions,
    targetWidth?: number,
): Promise<Image | Canvas> {
    const {
        card,
        trainingStatus,
        illustTrainingStatus,
        limitBreakRank = 0,
        cardIdVisible = false,
        skillTypeVisible = false,
        cardTypeVisible = true,
        skillLevel,
        server,
    } = options;

    if (limitBreakRank !== 0 || skillLevel !== undefined) {
        const icon = await drawCardIcon(options);
        if (!targetWidth || Math.abs(targetWidth - icon.width) < 0.01) return icon;
        const ratio = targetWidth / icon.width;
        const scaled = new Canvas(Math.round(targetWidth), Math.round(icon.height * ratio));
        drawCrispImage(scaled.getContext('2d'), icon, 0, 0, scaled.width, scaled.height);
        icon.width = 1;
        return scaled;
    }

    const effTrain = card.ableToTraining(trainingStatus);
    const effIllust = card.cardId === 947 ? false : (illustTrainingStatus ?? effTrain);
    const effServer = card.cardId < 10000 ? 'auto' : (server ?? 'auto');
    const rawKey = `v1:${card.cardId}:${effTrain ? 1 : 0}:${effIllust ? 1 : 0}:${cardIdVisible ? 1 : 0}:${skillTypeVisible ? 1 : 0}:${cardTypeVisible ? 1 : 0}:${effServer}:w180`;

    const baseImage = await loadOrCreateDiskThumb('card_180', rawKey, async () => {
        const errImg = await assetErrorImage;
        const rawPortrait = await card.getCardIconImage(effIllust, server);
        const cacheable = rawPortrait !== errImg;
        const fullCanvas = await drawCardIcon(options);
        return { canvas: fullCanvas, cacheable };
    });

    if (!targetWidth || Math.abs(targetWidth - baseImage.width) < 0.01) {
        return baseImage;
    }
    const ratio = targetWidth / baseImage.width;
    const scaled = new Canvas(Math.round(targetWidth), Math.round(baseImage.height * ratio));
    drawCrispImage(scaled.getContext('2d'), baseImage, 0, 0, scaled.width, scaled.height);
    return scaled;
}

interface drawCardIllustrationOptions {
    card: Card
    trainingStatus: boolean,
    isList?: boolean,
    server?:Server
}
//画卡插画
export async function drawCardIllustration({
    card,
    trainingStatus,
    isList = false,
    server
}: drawCardIllustrationOptions): Promise<Canvas> {
    //console.log('drawCardIllustration')
    trainingStatus = card.ableToTraining(trainingStatus)
    var PromiseList = []
    //var CardIllustrationImage = await card.getCardIllustrationImage(trainingStatus)
    PromiseList.push(card.getCardIllustrationImage(trainingStatus,server))
    PromiseList.push(getCardIllustrationFrame(card.rarity, card.attribute))
    var PromiseResult = await Promise.all(PromiseList)
    
    var CardIllustrationImage = PromiseResult[0]
    const canvas = new Canvas(1360, 905)
    var ctx = canvas.getContext("2d")
    //将cardIllustration等比例缩放至宽度为1334
    var scale = 1334 / CardIllustrationImage.width
    const illustrationCanvas = new Canvas(1334, 879)
    var illustrationCtx = illustrationCanvas.getContext("2d")
    var illustrationHeight = CardIllustrationImage.height * scale
    drawCrispImage(illustrationCtx, CardIllustrationImage, 0, (879 / 2) - (illustrationHeight / 2), 1334, illustrationHeight)
    ctx.drawImage(illustrationCanvas, 13, 13)
    //获得框
    //var Frame = await getCardIllustrationFrame(card.rarity, card.attribute)
    var Frame = PromiseResult[1]
    drawCrispImage(ctx, Frame, 0, 0, 1360, 905)
    var attributeIcon = await new Attribute(card.attribute).getIcon()
    drawCrispImage(ctx, attributeIcon, 1195, 11, 150, 150)
    var bandIcon = await new Band(card.bandId).getIcon()
    drawCrispImage(ctx, bandIcon, 11, 11, 150, 150)

    var star = starList[trainingStatus ? 'trained' : 'normal']
    if (!starList.normal || !starList.trained) {
        await loadImageOnce();
    }
    //console.log(typeof(starList.normal))
    for (var i = 0; i < card.rarity; i++) {//星星数量
        drawCrispImage(ctx, star, 5, 780 - 100 * i, 110, 110)
    }
    if (isList) {
        //等比例缩放到宽度为widthMax
        var scale = 800 / 1360
        var tempcanvas = new Canvas(800, 905 * scale)
        var tempCtx = tempcanvas.getContext("2d")
        drawCrispImage(tempCtx, canvas, 0, 0, 800, 905 * scale)
        canvas.width = 1
        return tempcanvas
    }
    else {
        return canvas
    }
}
