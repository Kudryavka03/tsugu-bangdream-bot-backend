import { Gacha } from "@/types/Gacha";
import { Card } from "@/types/Card";
import { drawCardIcon } from "@/components/card";
import { drawTitle } from "@/components/title";
import { Canvas, CanvasRenderingContext2D } from 'skia-canvas';
import { drawTextWithImages, drawTextMeasureText, drawTextToCtx } from "@/image/text";
import { outputFinalBuffer } from '@/image/output'
import { drawChild } from '@/image/resample'
import { getServerByPriority, Server } from "@/types/Server";
import { drawDatablock } from "@/components/dataBlock";
import { drawGachaDatablock } from "@/components/dataBlock/gacha";
import { logger } from "@/logger";
import { drawTips } from "@/components/tips";
import { parentPort, threadId,isMainThread  } from'worker_threads';
import { setMainAPI } from "@/types/_Main";
import { inheritSurfaceDecorations, roundedRectPath } from '@/image/surfaceShadow';
import { runWithRenderScope } from '@/image/renderScope';
import { GUIDE_THEME, guideGradient, drawGuideStar } from '@/image/theme';

if (!isMainThread && parentPort) {
    console.log = (...args) => {
      parentPort!.postMessage({
        type: 'log',
        threadId,
        args
      });
    };
  }
const maxWidth = 230 * 5
const immediate = () => new Promise(res => setImmediate(res));// 降低优先级用

/**
 * Resolve the set of pick-up card IDs for the active gacha server.
 */
export function getGachaPickUpCardIdSet(gacha: Gacha, server?: Server): Set<number> {
    const targetServer = server ?? getServerByPriority(gacha.publishedAt);
    const details = targetServer != null ? gacha.details?.[targetServer] : undefined;
    if (details) {
        const pickUpSet = new Set<number>();
        for (const cardId in details) {
            if (!Object.prototype.hasOwnProperty.call(details, cardId)) continue;
            const entry = details[cardId];
            if (entry?.pickup || entry?.pickUp) {
                pickUpSet.add(Number(cardId));
            }
        }
        return pickUpSet;
    }
    if (Array.isArray(gacha.pickUpCardId)) {
        return new Set(gacha.pickUpCardId);
    }
    return new Set();
}

/**
 * Sort aggregated gacha result card IDs by rarity descending, pick-up cards first within the same rarity, then ID ascending.
 */
export function sortGachaResultCardIds(
    cardIds: string[],
    getRarity: (cardId: number) => number,
    pickUpCardIdSet: Set<number>,
): string[] {
    return [...cardIds].sort((a, b) => {
        const idA = parseInt(a, 10);
        const idB = parseInt(b, 10);
        const rarityDiff = getRarity(idB) - getRarity(idA);
        if (rarityDiff !== 0) return rarityDiff;
        const pickUpDiff = Number(pickUpCardIdSet.has(idB)) - Number(pickUpCardIdSet.has(idA));
        if (pickUpDiff !== 0) return pickUpDiff;
        return idA - idB;
    });
}

export async function drawRandomGacha(gacha: Gacha, times: number = 10, compress: boolean,apiData?:object): Promise<Array<Buffer | string>> {
    return runWithRenderScope(async () => {
    //console.log(gacha)
    if (apiData && times < 10001) { // 如果是worker且抽卡次数小于10001
        if (Object.keys(apiData).length > 0) {
            setMainAPI(apiData);
        }
        // 重构嘎查对象
        gacha = gacha ? new Gacha(gacha.gachaId) : gacha;
    }
    if (!apiData && times >300) return null; //如果不是worker且次数大于300，返回null，由路由引导至worker进行抽卡
    if (times > 10000) {
        return ['错误: 抽卡次数过多, 请不要超过10000次']
    }
    if (!gacha || !gacha.isExist) {
        return ['错误: 该卡池不存在']
    }
    await gacha.initFull()
    const drawBannerPromise = drawGachaBanner(gacha).catch(err => {
        console.error('drawGachaBanner error:', err);
        return null;
    });
    const server = getServerByPriority(gacha.publishedAt)
    if (server == null || gacha.rates?.[server] == null) return ['错误: 该卡池未提供概率分布数据']
    const pickUpCardIdSet = getGachaPickUpCardIdSet(gacha, server)
    let gachaImage: Canvas;
    if (times <= 10) {
        const cardImageList: Canvas[] = []
        var promiseLess10 = []
        for (let i = 0; i < times; i++) {
            const card = getGachaRandomCard(gacha, i, server)
            promiseLess10.push(drawGachaCard(card, 1, 230, pickUpCardIdSet.has(card.cardId)))
        }
        var pl10Result = await Promise.all(promiseLess10)
        for(var pl10 of pl10Result){
            cardImageList.push(pl10)
        }
        gachaImage = drawTextWithImages({
            textSize: 230,
            lineHeight: 230,
            content: cardImageList,
            maxWidth: maxWidth,
            spacing: 0,
        })
    }
    else {
        var heavyLoad = false
        const gachaList: { [cardId: number]: number } = {};
        const promises: Promise<void>[] = [];
        if (times >200) {
            heavyLoad = true
            logger('drawRandomGacha','Task Priority Level DOWN Beacuse too much counts.')
        }
        for (let i = 0; i < times; i++) {
            promises.push(
                (async () => {
                    /*
                    if (times >300) 
                        await immediate();  // 降低优先级
                    */
                    const card = getGachaRandomCard(gacha, i, server);
                    if (!gachaList[card.cardId]) {
                        gachaList[card.cardId] = 1;
                    } else {
                        gachaList[card.cardId]++;
                    }
                })()
            );
        }

        await Promise.all(promises);

        const cardImageList: Canvas[] = [];
        const cardCache = new Map<number, Card>();
        const getCard = (cardId: number) => {
            let card = cardCache.get(cardId);
            if (!card) {
                card = new Card(cardId);
                cardCache.set(cardId, card);
            }
            return card;
        };
        const cardIdList = sortGachaResultCardIds(
            Object.keys(gachaList),
            (cardId) => getCard(cardId).rarity,
            pickUpCardIdSet,
        );

        const cardPromises: Promise<Canvas>[] = [];
        for (const cardId of cardIdList) {
            if (Object.prototype.hasOwnProperty.call(gachaList, cardId)) {
                const numericCardId = parseInt(cardId, 10);
                const card = getCard(numericCardId);
                cardPromises.push(drawGachaCard(card, gachaList[cardId], 115, pickUpCardIdSet.has(numericCardId)));
            }
        }

        const cardImageResults = await Promise.all(cardPromises);
        cardImageList.push(...cardImageResults);

        gachaImage = drawTextWithImages({
            textSize: 115,
            lineHeight: 115,
            content: cardImageList,
            maxWidth: maxWidth,
            spacing: 0,
        });


    }

    const all = []
    all.push(await drawTitle('卡池', '抽卡模拟'))
    all.push(await drawDatablock({
        list: [gachaImage]
    }))
    //下方banner与ok按钮
    const banner = await drawBannerPromise;
    if (banner) all.push(banner);
    if (heavyLoad) all.push(await drawTips({text:'[优先级降级] 模拟数量过多，CiRCLE工作人员喘不过气啦！'}))
    var buffer = await outputFinalBuffer({
        imageList: all,
        useEasyBG: true,
        compress: compress,
    })
    return [buffer]
    });
}

function drawPickUpPlate(
    ctx: CanvasRenderingContext2D,
    cardX: number,
    cardY: number,
    cardWidth: number,
    size: number,
    scale: number,
    numberOfCard: number,
) {
    const stackLayers = numberOfCard > 1 ? Math.min(6, numberOfCard - 1) : 0;
    const stackOffset = Math.round(stackLayers * 4 * scale);
    const pad = Math.round(8 * scale);
    const edgeMargin = Math.max(2, Math.round(3 * scale));
    const plateLeft = Math.max(edgeMargin, cardX - Math.max(pad, stackOffset + Math.round(4 * scale)));
    const plateTop = Math.max(edgeMargin, cardY - Math.max(pad, stackOffset + Math.round(4 * scale)));
    const plateRight = Math.min(size - edgeMargin, cardX + cardWidth + pad);
    const plateBottom = size - Math.max(1, Math.round(2 * scale));
    const plateWidth = Math.max(1, plateRight - plateLeft);
    const plateHeight = Math.max(1, plateBottom - plateTop);
    const plateRadius = Math.max(6, Math.round(14 * scale));

    ctx.save();
    const fillGrad = ctx.createLinearGradient(0, plateTop, 0, plateBottom);
    fillGrad.addColorStop(0, '#fff1f6');
    fillGrad.addColorStop(1, '#ffe0ec');
    ctx.fillStyle = fillGrad;
    roundedRectPath(ctx, plateLeft, plateTop, plateWidth, plateHeight, plateRadius);
    ctx.fill();

    const lineWidth = Math.max(1.5, 2.5 * scale);
    const inset = lineWidth / 2;
    ctx.strokeStyle = GUIDE_THEME.primary;
    ctx.lineWidth = lineWidth;
    roundedRectPath(
        ctx,
        plateLeft + inset,
        plateTop + inset,
        plateWidth - lineWidth,
        plateHeight - lineWidth,
        Math.max(1, plateRadius - inset),
    );
    ctx.stroke();
    ctx.restore();
}

function drawPickUpBadge(
    ctx: CanvasRenderingContext2D,
    cardX: number,
    cardY: number,
    cardWidth: number,
    scale: number,
) {
    const badgeScale = scale < 1 ? Math.max(scale, 0.62) : scale;
    const badgeHeight = Math.round(30 * badgeScale);
    const badgeWidth = Math.round(68 * badgeScale);
    const margin = Math.max(3, Math.round(6 * scale));
    const badgeX = cardX + cardWidth - badgeWidth - margin;
    const badgeY = cardY + cardWidth - badgeHeight - margin;
    const badgeRadius = badgeHeight / 2;

    ctx.save();
    ctx.shadowColor = 'rgba(130, 0, 45, 0.36)';
    ctx.shadowBlur = Math.max(2, Math.round(4 * badgeScale));
    ctx.shadowOffsetY = Math.max(1, Math.round(1.5 * badgeScale));
    ctx.fillStyle = guideGradient(ctx, badgeX, badgeY, badgeWidth, badgeHeight);
    roundedRectPath(ctx, badgeX, badgeY, badgeWidth, badgeHeight, badgeRadius);
    ctx.fill();
    ctx.restore();

    const strokeWidth = Math.max(1.5, 2.5 * badgeScale);
    const inset = strokeWidth / 2;
    ctx.save();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = strokeWidth;
    roundedRectPath(
        ctx,
        badgeX + inset,
        badgeY + inset,
        badgeWidth - strokeWidth,
        badgeHeight - strokeWidth,
        Math.max(1, badgeRadius - inset),
    );
    ctx.stroke();
    ctx.restore();

    const fontSize = Math.max(11, Math.round(19 * badgeScale));
    const starRadius = 5.5 * badgeScale;
    const gap = Math.max(2, Math.round(3.5 * badgeScale));
    ctx.save();
    ctx.font = `${fontSize}px Montserrat, sans-serif`;
    const metrics = ctx.measureText('UP');
    const textWidth = metrics.width;
    const totalContentWidth = starRadius * 2 + gap + textWidth;
    const contentStartX = badgeX + (badgeWidth - totalContentWidth) / 2;
    const centerY = badgeY + badgeHeight / 2;
    drawGuideStar(ctx, contentStartX + starRadius, centerY, starRadius, '#fff4a8', false);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const textBaselineY = centerY + (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
    ctx.fillText('UP', contentStartX + starRadius * 2 + gap, textBaselineY);
    ctx.restore();
}

//画抽卡模拟的卡牌
export async function drawGachaCard(card: Card, numberOfCard = 1, size = 230, isPickUp = false): Promise<Canvas> {
    const scale = size / 230;
    const cardWidth = Math.round(180 * scale);
    const cardIconWithId = await drawCardIcon({
        card: card,
        trainingStatus: false,
        cardTypeVisible: false,
        cardIdVisible: true,
        cardIdColor: isPickUp ? '#d6285f' : '#a7a7a7',
    }, cardWidth);
    const roundedSize = Math.max(1, Math.round(size));
    const canvas = new Canvas(roundedSize, roundedSize);
    const ctx = canvas.getContext('2d');
    const cardX = Math.round(35 * scale);
    const cardY = Math.round(20 * scale);
    if (isPickUp) {
        drawPickUpPlate(ctx, cardX, cardY, cardWidth, size, scale, numberOfCard);
    }
    if (numberOfCard > 1) {
        for (let layer = Math.min(6, numberOfCard - 1); layer > 0; layer--) {
            const offset = Math.round(layer * 4 * scale);
            ctx.drawImage(cardIconWithId, 0, 0, cardWidth, cardWidth,
                cardX - offset, cardY - offset, cardWidth, cardWidth);
        }
    }
    if (isPickUp) {
        ctx.save();
        ctx.shadowColor = 'rgba(255, 59, 114, 0.32)';
        ctx.shadowBlur = Math.max(4, Math.round(8 * scale));
        ctx.fillStyle = 'rgba(255, 59, 114, 0.12)';
        roundedRectPath(ctx, cardX, cardY, cardWidth, cardWidth, Math.max(4, Math.round(10 * scale)));
        ctx.fill();
        ctx.restore();
    }
    drawChild(ctx, cardIconWithId, cardX, cardY);
    if (numberOfCard > 1) {
        const text = `x${numberOfCard}`;
        const textSize = 30 * scale;
        const maxWidth = 80 * scale;
        const textWidth = Math.min(maxWidth, drawTextMeasureText(text, textSize));
        drawTextToCtx(ctx, 215 * scale - textWidth, 195 * scale, {
            text,
            textSize,
            maxWidth,
            color: isPickUp ? '#d6285f' : '#A7A7A7',
        });
    }
    if (isPickUp) {
        drawPickUpBadge(ctx, cardX, cardY, cardWidth, scale);
    }
    return canvas;
}

//从该卡池随机抽取一张卡牌,返回卡牌id,第10发保底
function getGachaRandomCard(gacha: Gacha, times: number, server = getServerByPriority(gacha.publishedAt)) {
    const gachaDetails = gacha.details[server]
    const gachaRates = gacha.rates[server]
    if (gachaRates == null) return null
    //计算稀有度
    let cardRarity = parseInt(getRandomRarity(gachaRates))
    if (times % 10 == 9 && cardRarity < 3) {//第十发保底
        cardRarity = 3
    }
    const rarityTotalWeight = gachaRates[cardRarity].weightTotal
    const cardId = getCardByWeight(cardRarity, rarityTotalWeight, gachaDetails)
    const card = new Card(parseInt(cardId))
    return card
}
function randomNumber(max: number) {
    return Math.random() * max
}
//根据权重随机抽取一张卡牌
function getCardByWeight(Rarity: number, totalWeight: number, cardWeightList: { [cardId: string]: { rarityIndex: number, weight: number } }) {
    const randomNum = randomNumber(totalWeight)
    let currentWeight = 0
    for (const key in cardWeightList) {
        if (cardWeightList.hasOwnProperty(key)) {
            if (cardWeightList[key].rarityIndex !== Rarity) {
                continue
            }
            const card = cardWeightList[key];
            currentWeight += card.weight
            if (randomNum < currentWeight) {
                return key
            }
        }
    }
}

//根据权重随机抽取稀有度
function getRandomRarity(rarities: { [rarity: string]: { rate: number, weightTotal: number } }): string | null {
    let totalRate = 0;
    // 计算所有几率的总和
    for (const key in rarities) {
        if (rarities.hasOwnProperty(key)) {
            totalRate += rarities[key].rate;
        }
    }

    // 生成一个 0 到总几率的随机数
    const randomNum = randomNumber(totalRate)

    let currentRate = 0;
    // 根据随机数落在的几率范围，返回对应的 rarity
    for (const key in rarities) {
        if (rarities.hasOwnProperty(key)) {
            const rarity = rarities[key];
            currentRate += rarity.rate;
            if (randomNum < currentRate) {
                return key;
            }
        }
    }
}

/*
const okButton = drawRoundedRectWithText({
    text: 'ok',
    textColor: '#FFFFFF',
    textSize: 60,
    color: '#FE3B73',
    textAlign: 'center',
    width: 280,
    height: 80,
    radius: 20,
    strokeColor: '#FFFFFF',
    strokeWidth: 5,
})
*/

//画下方的卡池Banner与抽卡按钮
async function drawGachaBanner(gacha: Gacha) {
    const gachaBannerImage = await drawGachaDatablock(gacha, undefined, undefined, maxWidth / 2);
    const canvas = new Canvas(maxWidth + 200, gachaBannerImage.height);
    const ctx = canvas.getContext('2d');
    //ctx.drawImage(okButton, 1010, 0)
    ctx.drawImage(gachaBannerImage, 50, 0)
    inheritSurfaceDecorations(canvas, gachaBannerImage, 50, 0)
    return canvas
}

