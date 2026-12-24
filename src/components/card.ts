import { assetsRootPath } from '@/config'
import { setFontStyle } from '@/image/text'
import { Band } from '@/types/Band'
import { Attribute } from '@/types/Attribute'
import { Card } from '@/types/Card'
import { Image, Canvas, CanvasRenderingContext2D, loadImage } from 'skia-canvas'
import { downloadFileCache } from '@/api/downloadFileCache'
import { drawCardIconSkill, drawCardIconSkillImage } from '@/components/skill'
import * as path from 'path'
import { Skill } from '@/types/Skill'
import { Bestdoriurl } from "@/config"
import { drawCrispImage, drawLanczosImage, getResampleOutputScale } from '@/image/resample'
import { drawRoundedRectWithText } from '@/image/drawRect'
import { assetErrorImageBuffer, getTextWidth, loadImageFromPath } from '@/image/utils';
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
let localCardAssets: Promise<void> | undefined
export async function loadImageOnce() {
    if (!localCardAssets) {
        const load = (filename: string) => loadImageFromPath(path.join(assetsRootPath, 'Card', filename));
        localCardAssets = (async () => {
            [cardTypeIconList.limited, cardTypeIconList.dreamfes, cardTypeIconList.kirafes, cardTypeIconList.birthday,
                starList.normal, starList.trained, limitBreakIcon] = await Promise.all([
                load('L.png'), load('D.png'), load('K.png'), load('B.png'),
                load('star.png'), load('star_trained.png'), load('limitBreakRank.png'),
            ]);
        })().catch(error => {
            localCardAssets = undefined;
            throw error;
        });
    }
    return localCardAssets;
}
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
    const pending = downloadFileCache(imageUrl).then((buffer) => {
        if (buffer.equals(assetErrorImageBuffer)) {
            cardIconFrameCache.delete(imageUrl)
            return new Image(buffer)
        }
        return loadImage(buffer)
    })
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
    cardIdColor?: string,
    skillTypeVisible?: boolean,
    cardTypeVisible?: boolean,
    skillLevel?: number,
    leader?: boolean,
    server?:Server
}

//画卡icon（直接绘制到目标ctx，避免每张卡牌分配子Canvas）
export async function drawCardIconInto(
    ctx: CanvasRenderingContext2D,
    dx: number,
    dy: number,
    {
        card,
        trainingStatus,
        illustTrainingStatus,
        limitBreakRank = 0,
        cardIdVisible = false,
        cardIdColor = '#a7a7a7',
        skillTypeVisible = false,
        cardTypeVisible = true,
        skillLevel,
        leader = false,
        server
    }: drawCardIconOptions,
    targetWidth = 180,
): Promise<{ width: number; height: number }> {
    trainingStatus = card.ableToTraining(trainingStatus);
    illustTrainingStatus ??= trainingStatus;
    if (card.cardId === 947) illustTrainingStatus = false;
    const width = Math.max(1, Math.round(targetWidth));
    const scale = width / 180;
    const height = Math.round((cardIdVisible ? 210 : 180) * scale);
    const outScale = getResampleOutputScale();
    const attributeSize = Math.max(96, Math.round(47 * scale * outScale * 2));
    const bandSize = Math.max(1, Math.round(45 * scale));
    const bandSvgSize = Math.max(1, Math.round(45 * scale * outScale));
    const [cardIcon, frame, attributeIcon, bandIcon, skillTypeIcon] = await Promise.all([
        card.getCardIconImage(illustTrainingStatus, server),
        getCardIconFrame(card.rarity, card.attribute),
        new Attribute(card.attribute).getIcon(attributeSize),
        new Band(card.bandId).getIcon(bandSvgSize),
        skillTypeVisible
            ? (outScale > 1.001
                ? drawCardIconSkill(new Skill(card.skillId), scale)
                : drawCardIconSkillImage(new Skill(card.skillId), scale))
            : undefined,
        loadImageOnce(),
    ]);

    ctx.save();
    ctx.translate(dx, dy);
    ctx.imageSmoothingQuality = 'high';

    ctx.save();
    ctx.scale(scale, scale);
    if (cardIcon.width === cardIcon.height) {
        drawCrispImage(ctx, cardIcon, 0, 0, 180, 180);
    } else {
        const side = Math.min(cardIcon.width, cardIcon.height);
        drawCrispImage(ctx, cardIcon,
            (cardIcon.width - side) / 2, (cardIcon.height - side) / 2, side, side,
            0, 0, 180, 180);
    }

    if (cardIdVisible) {
        ctx.textAlign = 'start';
        ctx.textBaseline = 'middle';
        setFontStyle(ctx, 30, 'old');
        ctx.fillStyle = cardIdColor;
        ctx.fillText(`ID:${card.cardId}`, 4, 195);
    }

    if (skillLevel != undefined) {
        ctx.fillStyle = '#ff0000';
        ctx.fillRect(138, 91, 35, 39);
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        setFontStyle(ctx, 35, 'old');
        ctx.fillText(skillLevel.toString(), 155.5, 107.5);
    } else if (cardTypeVisible) {
        if (cardTypeIconList[card.type] != undefined) {
            drawCrispImage(ctx, cardTypeIconList[card.type], 138, 91);
        }
    }
    ctx.restore();

    if (skillTypeIcon) {
        const sx = width - skillTypeIcon.width;
        const sy = Math.round(142 * scale);
        if (skillTypeIcon instanceof Canvas) {
            ctx.drawCanvas(skillTypeIcon, sx, sy);
        } else {
            ctx.drawImage(skillTypeIcon, sx, sy);
        }
    }

    ctx.save();
    ctx.scale(scale, scale);
    drawCrispImage(ctx, frame, 0, 0);
    drawLanczosImage(ctx, attributeIcon, 132, 2, 47, 47);
    ctx.restore();

    drawCrispImage(ctx, bandIcon, 0, 0, bandSize, bandSize);

    ctx.save();
    ctx.scale(scale, scale);
    if (limitBreakRank != 0) {
        drawCrispImage(ctx, limitBreakIcon, 137, 51, 39, 39);
        setFontStyle(ctx, 25, 'old');
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(limitBreakRank.toString(), 155, 70);
    }

    const star = trainingStatus ? starList.trained : starList.normal;
    for (let i = 0; i < card.rarity; i++) {
        drawCrispImage(ctx, star, 4, 150 - 26 * i, 29, 29);
    }
    ctx.restore();

    if (leader) {
        const textSize = 20 * scale;
        const badgeHeight = Math.max(1, Math.round(textSize * 4 / 3));
        const badge = drawRoundedRectWithText({
            text: '队长', textSize, height: badgeHeight, width: Math.ceil(getTextWidth('队长', textSize, 'old')) + badgeHeight,
        });
        ctx.drawCanvas(badge, Math.round((width - badge.width) / 2), Math.round(5 * scale));
    }
    ctx.restore();
    return { width, height };
}

//画卡icon
export async function drawCardIcon(options: drawCardIconOptions, targetWidth = 180): Promise<Canvas> {
    const trainingStatus = options.card.ableToTraining(options.trainingStatus);
    const cardIdVisible = options.cardIdVisible ?? false;
    const width = Math.max(1, Math.round(targetWidth));
    const scale = width / 180;
    const height = Math.round((cardIdVisible ? 210 : 180) * scale);
    const canvas = new Canvas(width, height);
    await drawCardIconInto(canvas.getContext('2d'), 0, 0, { ...options, trainingStatus }, targetWidth);
    return canvas;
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
    trainingStatus = card.ableToTraining(trainingStatus);
    const width = isList ? 800 : 1360;
    const scale = width / 1360;
    const iconSize = Math.round(150 * scale);
    const [illustration, frame, attributeIcon, bandIcon] = await Promise.all([
        card.getCardIllustrationImage(trainingStatus, server),
        getCardIllustrationFrame(card.rarity, card.attribute),
        new Attribute(card.attribute).getIcon(iconSize),
        new Band(card.bandId).getIcon(iconSize),
        loadImageOnce(),
    ]);
    const canvas = new Canvas(width, Math.round(905 * scale));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.scale(scale, scale);
    const illustrationHeight = 1334 * illustration.height / illustration.width;
    ctx.save();
    ctx.beginPath();
    ctx.rect(13, 13, 1334, 879);
    ctx.clip();
    drawCrispImage(ctx, illustration, 13, 13 + (879 - illustrationHeight) / 2, 1334, illustrationHeight);
    ctx.restore();
    drawCrispImage(ctx, frame, 0, 0, 1360, 905);
    ctx.save();
    ctx.resetTransform();
    drawCrispImage(ctx, attributeIcon, Math.round(1195 * scale), Math.round(11 * scale), iconSize, iconSize);
    drawCrispImage(ctx, bandIcon, Math.round(11 * scale), Math.round(11 * scale), iconSize, iconSize);
    ctx.restore();

    const star = starList[trainingStatus ? 'trained' : 'normal'];
    for (let i = 0; i < card.rarity; i++) {
        drawCrispImage(ctx, star, 5, 780 - 100 * i, 110, 110);
    }
    ctx.resetTransform();
    return canvas;
}
