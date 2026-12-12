import { Gacha } from "@/types/Gacha";
import { Card } from "@/types/Card";
import { drawCardIcon } from "@/components/card";
import { drawTitle } from "@/components/title";
import { Canvas } from 'skia-canvas';
import { drawTextWithImages, drawTextMeasureText, drawTextToCtx } from "@/image/text";
import { outputFinalBuffer } from '@/image/output'
import { getServerByPriority } from "@/types/Server";
import { drawDatablock } from "@/components/dataBlock";
import { drawGachaDatablock } from "@/components/dataBlock/gacha";
import { logger } from "@/logger";
import { drawTips } from "@/components/tips";
import { parentPort, threadId,isMainThread  } from'worker_threads';
import { setMainAPI } from "@/types/_Main";
import { inheritSurfaceDecorations } from '@/image/surfaceShadow';
import { runWithRenderScope } from '@/image/renderScope';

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
    if (gacha.rates[getServerByPriority(gacha.publishedAt)] == null) return ['错误: 该卡池未提供概率分布数据']
    let gachaImage: Canvas;
    if (times <= 10) {
        const cardImageList: Canvas[] = []
        var promiseLess10 = []
        for (let i = 0; i < times; i++) {
            promiseLess10.push(drawGachaCard(getGachaRandomCard(gacha, i)))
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
                    const card = getGachaRandomCard(gacha, i);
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
        const cardIdList = Object.keys(gachaList);
        cardIdList.sort((a, b) => {
            const cardA = new Card(parseInt(a));
            const cardB = new Card(parseInt(b));
            return cardB.rarity - cardA.rarity;
        });

        const cardPromises: Promise<Canvas>[] = [];
        for (let i = 0; i < cardIdList.length; i++) {
            const cardId = cardIdList[i];
            if (Object.prototype.hasOwnProperty.call(gachaList, cardId)) {
                const card = new Card(parseInt(cardId));
                cardPromises.push(drawGachaCard(card, gachaList[cardId], 115));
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

//画抽卡模拟的卡牌
async function drawGachaCard(card: Card, numberOfCard = 1, size = 230): Promise<Canvas> {
    const scale = size / 230;
    const cardWidth = Math.round(180 * scale);
    const cardIconWithId = await drawCardIcon({
        card: card,
        trainingStatus: false,
        cardTypeVisible: false,
        cardIdVisible: true,
    }, cardWidth);
    const canvas = new Canvas(size, size);
    const ctx = canvas.getContext('2d');
    const cardX = Math.round(35 * scale);
    const cardY = Math.round(20 * scale);
    if (numberOfCard > 1) {
        for (let layer = Math.min(6, numberOfCard - 1); layer > 0; layer--) {
            const offset = Math.round(layer * 4 * scale);
            ctx.drawImage(cardIconWithId, 0, 0, cardWidth, cardWidth,
                cardX - offset, cardY - offset, cardWidth, cardWidth);
        }
    }
    ctx.drawImage(cardIconWithId, cardX, cardY);
    if (numberOfCard > 1) {
        const text = `x${numberOfCard}`;
        const textSize = 30 * scale;
        const maxWidth = 80 * scale;
        const textWidth = Math.min(maxWidth, drawTextMeasureText(text, textSize));
        drawTextToCtx(ctx, 215 * scale - textWidth, 195 * scale, {
            text,
            textSize,
            maxWidth,
            color: '#A7A7A7',
        });
    }
    return canvas;
}

//从该卡池随机抽取一张卡牌,返回卡牌id,第10发保底
function getGachaRandomCard(gacha: Gacha, times: number) {
    const server = getServerByPriority(gacha.publishedAt)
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

