import { Card } from "@/types/Card";
import { Character } from "@/types/Character";
import mainAPI, { setMainAPI } from "@/types/_Main"
import { match, checkRelationList, FuzzySearchResult } from "@/fuzzySearch"
import { Canvas } from 'skia-canvas'
import { drawCardIcon, loadImageOnce } from "@/components/card"
import { drawDatablockHorizontal } from '@/components/dataBlock';
import { stackImage } from '@/components/utils'
import { drawTitle } from '@/components/title';
import { outputFinalBuffer } from '@/image/output'
import { drawCrispImage } from '@/image/resample'
import { Server } from '@/types/Server'
import { globalDefaultServer } from '@/config';

import { drawCardDetail } from '@/view/cardDetail';
import { scheduleQueryList, type QueryListCheckpoint } from '@/view/queryListPriority';
import { parentPort, threadId, isMainThread } from 'worker_threads';
import pLimit from "p-limit";
const limitSub = pLimit(2);
const limitMain = pLimit(7);
const limitTask = isMainThread ? limitMain : limitSub;
if (!isMainThread && parentPort) {
    console.log = (...args) => {
      parentPort!.postMessage({
        type: 'log',
        threadId,
        args
      });
    };
  }

const maxWidth = 7000
const characterIconWidth = 100;
const gridHorizontalPadding = 200;
const cardColumnWidth = 140;

export async function drawCardList(matches: FuzzySearchResult, displayedServerList: Server[] = globalDefaultServer, useEasyBG: boolean,compress: boolean,after_training:boolean = true,apiData?:object, prioritizeQuery = false): Promise<Array<Buffer | string>> {
    if (apiData) {
        setMainAPI(apiData)
    }
    //计算模糊搜索结果
    const tempCardList: Array<Card> = matchCardList(matches, displayedServerList);

    if (tempCardList.length == 0) {
        return ['没有搜索到符合条件的卡牌']
    }

    if (!prioritizeQuery && tempCardList.length > 100 && isMainThread) return null

    const render = (checkpoint?: QueryListCheckpoint) => tempCardList.length === 1
        ? drawCardDetail(tempCardList[0].cardId, displayedServerList, useEasyBG, compress)
        : renderCardGrid(tempCardList, compress, after_training, checkpoint, prioritizeQuery);
    return prioritizeQuery ? scheduleQueryList(tempCardList.length, render) : render();
}

async function renderCardGrid(tempCardList: Card[], compress: boolean, afterTraining: boolean, checkpoint?: QueryListCheckpoint, paginateBeforeDrawing = false): Promise<Array<Buffer | string>> {
    const runRow = <T>(task: () => Promise<T>): Promise<T> => {
        if (!checkpoint) return limitTask(task);
        return limitSub(async () => {
            await checkpoint();
            return task();
        });
    };
    //计算表格，X轴为颜色，Y轴为角色
    var characterIdList: number[] = [];
    var attributeList: Array<'cool' | 'happy' | 'pure' | 'powerful'> = [];
    for (let i = 0; i < tempCardList.length; i++) {
        const tempCard = tempCardList[i];
        if (!characterIdList.includes(tempCard.characterId)) {
            characterIdList.push(tempCard.characterId);
        }
        if (!attributeList.includes(tempCard.attribute)) {
            attributeList.push(tempCard.attribute);
        }
    }
    var cardListImage: Canvas;
    var characterIconImageList: Canvas[] = [];//角色头像列表，画在最左边
    //画角色头像Icon函数
    async function drawCharacterIcon(characterId: number | null): Promise<Canvas> {
        const tempCanvas = new Canvas(characterIconWidth, 140);
        const ctx = tempCanvas.getContext('2d');
        if (characterId == null) {
            return tempCanvas;
        }
        const character = new Character(characterId);
        const characterIcon = await character.getIcon();
        drawCrispImage(ctx, characterIcon, 0, 25, 75, 75);
        return tempCanvas;
    }
    characterIdList.sort((a, b) => {
        return a - b;
    })
    //如果角色数量大于5，则颜色作为X轴，角色作为Y轴
    if (characterIdList.length > 5) {
        const attributeRows = attributeList.map(attribute => characterIdList.map(characterId =>
            getCardListByAttributeAndCharacterId(tempCardList, attribute, characterId)));
        const gridWidth = attributeRows.reduce((width, rows) =>
            width + Math.max(...rows.map(getCardRowWidth)), characterIconWidth + gridHorizontalPadding);

        if (paginateBeforeDrawing && gridWidth > maxWidth) {
            const output: Array<Buffer | string> = ['卡牌列表过长，已经拆分输出'];
            for (const rows of attributeRows) {
                if (checkpoint) await checkpoint();
                output.push(await renderAttributePage(rows));
            }
            return output;
        }

        let drawCardListLinePromise = []
        let drawCharacterIconImageListPromise = []
        var tempAttributeImageList: Canvas[] = []//每一个颜色的所有角色的列
        for (let i = 0; i < attributeRows.length; i++) {
            for (let j = 0; j < characterIdList.length; j++) {
                const characterId = characterIdList[j];
                const tempAttributeCardList = attributeRows[i][j];
                //const cardTask = drawCardListLine(tempAttributeCardList).then(result => tempAttributeCardImageList.push(result));

                drawCardListLinePromise.push(runRow(() => drawCardListLine(tempAttributeCardList, afterTraining, checkpoint)));
                //promise.push(tempAttributeCardImageList.push(await drawCardListLine(tempAttributeCardList)));
                //promise.push(cardTask)
                //画角色头像
                if (i == 0) {
                //const iconTask = drawCharacterIcon(characterId).then(result => characterIconImageList.push(result));
                   // promise.push(characterIconImageList.push(await drawCharacterIcon(characterId)));
                   //promise.push(iconTask)
                   drawCharacterIconImageListPromise.push(runRow(() => drawCharacterIcon(characterId)));
                }
            }

        }
        const L5Result = await collectCardDraws([
            collectCardDraws<Canvas>(drawCardListLinePromise, checkpoint),
            collectCardDraws<Canvas>(drawCharacterIconImageListPromise, checkpoint),
        ], checkpoint);
        drawCardListLinePromise.length = 0
        drawCharacterIconImageListPromise.length = 0    // clear mem
        //await Promise.all(promise)
        var k = 0;
        for (let i = 0; i < attributeList.length; i++) {
            if (checkpoint) await checkpoint();
            var tempAttributeCardImageList: Canvas[] = []//这个颜色的所有角色的行
            for (let j = 0; j < characterIdList.length; j++) {
                tempAttributeCardImageList.push(L5Result[0][k++])
            }
            tempAttributeImageList.push(stackImage(
                tempAttributeCardImageList,true
            ));
            //characterIconImageList.push(L5Result[1][i])
        }
        L5Result[0].length = 0
        for(var l5r2 of L5Result[1]){
            characterIconImageList.push(l5r2)
        }
        //console.log(tempAttributeCardImageList)
        const characterIconImage = stackImage(characterIconImageList,true);
        L5Result[1].length = 0  // clear mem
        tempAttributeImageList.unshift(characterIconImage);
        // 横向数据块默认额外占用 200 像素的留白。
        const width = tempAttributeImageList.reduce((sum, image) => sum + image.width, gridHorizontalPadding);
        if (width > maxWidth) {
            let tempImageList: Array<Buffer | string> = []
            tempImageList.push('卡牌列表过长，已经拆分输出')
            for (const tempCanv of tempAttributeImageList.slice(1)) {
                if (checkpoint) await checkpoint();
                const all = []
                all.push(await drawDatablockHorizontal({ list: [characterIconImage, tempCanv] }))
                if (checkpoint) await checkpoint();
                const buffer = await outputFinalBuffer({
                    imageList: all,
                    useEasyBG: true,
                    compress: compress,
                    highClarity: true,
                })
                tempImageList.push(buffer)
            }
            return tempImageList
        }
        if (checkpoint) await checkpoint();
        cardListImage = await drawDatablockHorizontal({ list: tempAttributeImageList });
        var all = []
        all.push(await drawTitle('查询', '卡牌列表'))
        all.push(cardListImage)
        if (checkpoint) await checkpoint();
        var buffer = await outputFinalBuffer({
            imageList: all,
            useEasyBG: true,
            compress: compress,
            highClarity: true,
        })
        return [buffer]
    }
    else {
        var tempCardImageList: Canvas[] = []//总列
        let promise = []
        let promiseList =[]
        for (let i = 0; i < characterIdList.length; i++) {
            const characterId = characterIdList[i];
            let icon = true
            for (let j = 0; j < attributeList.length; j++) {
                const attribute = attributeList[j];
                let tempAttributeCardList = getCardListByAttributeAndCharacterId(tempCardList, attribute, characterId);
               
                if (tempAttributeCardList.length != 0) {
                    //promise.push(tempCardImageList.push(await drawCardListLine(tempAttributeCardList)));
                    //const drawLine =drawCardListLine(tempAttributeCardList).then(ra=>tempCardImageList.push(ra))
                    //promise.push(drawLine)
                    //console.log(characterId)
                    promiseList.push(runRow(() => drawCardListLine(tempAttributeCardList, afterTraining, checkpoint)));
                    //画角色头像
                    if (icon) {
                      //icon = false
                        //promise.push(characterIconImageList.push(await drawCharacterIcon(characterId)));
                        //const drawIconTask = drawCharacterIcon(characterId).then(rb=>characterIconImageList.push(rb))
                        //promise.push(drawIconTask)
                        promise.push(runRow(() => drawCharacterIcon(characterId)));
                      icon = false
                      
                    }
                    else {
                    //const drawIconTask = drawCharacterIcon(null).then(rc=>characterIconImageList.push(rc))
                        //promise.push(characterIconImageList.push(await drawCharacterIcon(null)));
                        //promise.push(drawIconTask)
                        promise.push(runRow(() => drawCharacterIcon(null)));
                    }
                }
            }
        }
        const results = await collectCardDraws([
            collectCardDraws<Canvas>(promiseList, checkpoint),
            collectCardDraws<Canvas>(promise, checkpoint),
        ], checkpoint);
        promiseList.length = 0
        promise.length = 0
        for(var n = 0;n<results[0].length;n++){
            tempCardImageList.push(results[0][n])
            characterIconImageList.push(results[1][n])
        }
        results[0].length = 0
        results[1].length = 0


        
        if (checkpoint) await checkpoint();
        const cardListImageWithoutCharacterIcon = stackImage(
            tempCardImageList,true
        )
        var characterIconImage = stackImage(characterIconImageList);
        cardListImage = await drawDatablockHorizontal({ list: [characterIconImage, cardListImageWithoutCharacterIcon] });
        var all = []
        all.push(await drawTitle('查询', '卡牌列表'))
        all.push(cardListImage)
        if (checkpoint) await checkpoint();
        var buffer = await outputFinalBuffer({
            imageList: all,
            useNoneBG: true,
            compress: compress,
            highClarity: true,
        })
        return [buffer]
    }

    async function renderAttributePage(cardRows: Card[][]): Promise<Buffer> {
        const canvases: Canvas[] = [];
        const keep = (canvas: Canvas) => {
            canvases.push(canvas);
            return canvas;
        };
        try {
            const rowTasks = cardRows.map(cards => runRow(async () => keep(await drawCardListLine(cards, afterTraining, checkpoint))));
            const avatarTasks = characterIdList.map(id => runRow(async () => keep(await drawCharacterIcon(id))));
            const images = (await Promise.allSettled([...rowTasks, ...avatarTasks])).map(result => {
                if (result.status === 'rejected') throw result.reason;
                return result.value;
            });
            if (checkpoint) await checkpoint();
            const avatarColumn = keep(stackImage(images.slice(cardRows.length)));
            const cardColumn = keep(stackImage(images.slice(0, cardRows.length)));
            const page = keep(await drawDatablockHorizontal({ list: [avatarColumn, cardColumn] }));
            if (checkpoint) await checkpoint();
            return await outputFinalBuffer({ imageList: [page], useEasyBG: true, compress, highClarity: true, releaseCanvasAfterEncode: true });
        } finally {
            // These canvases belong only to this page. Reset composites before their source rows.
            for (const canvas of canvases.reverse()) canvas.getContext('2d').reset();
        }
    }
}

//计算模糊搜索结果
export function matchCardList(matches: FuzzySearchResult, displayedServerList: Server[]) {
    var tempCardList: Array<Card> = [];//最终输出的卡牌列表
    var cardIdList: Array<number> = Object.keys(mainAPI['cards']).map(Number);//所有卡牌ID列表
    console.log(matches)
    for (let i = 0; i < cardIdList.length; i++) {
        const tempCard = new Card(cardIdList[i]);
        if (tempCard.type == 'others') {
            continue;
        }
        
        var isMatch = match(matches, tempCard, ['cardId']);
        //console.log(tempCard.cardId, 1, isMatch)
        /*
        //如果在所有所选服务器列表中都不存在，则不输出
        var numberOfReleasedServer = 0;
        for (var j = 0; j < displayedServerList.length; j++) {
            var server = displayedServerList[j];
            if (tempCard.releasedAt[server] != null) {
                numberOfReleasedServer++;
            }
        }
        if (numberOfReleasedServer == 0) {
            isMatch = false;
        }
        */  // 全服务器输出
        //console.log(tempCard.cardId, 2, isMatch)

        //如果有数字关系词，则判断关系词
        if (matches._relationStr != undefined) {
            //如果之后范围的话则直接判断
            if (isMatch || Object.keys(matches).length == 1) {
                isMatch = checkRelationList(tempCard.cardId, matches._relationStr as string[])
            }
        }
        //console.log(tempCard.cardId, 3, isMatch)

        if (isMatch) {
            tempCardList.push(tempCard);
        }
    }
    return tempCardList;
}

function getCardListByAttributeAndCharacterId(cardFullList: Card[], attribute: 'cool' | 'happy' | 'pure' | 'powerful', characterId: number) {
    var cardList: Card[] = [];
    for (let i = 0; i < cardFullList.length; i++) {
        const tempCard = cardFullList[i];
        if (tempCard.attribute == attribute && tempCard.characterId == characterId) {
            cardList.push(tempCard);
        }
    }
    return cardList;
}

function getCardRowWidth(cards: Card[]): number {
    return Math.max(1, cards.length * cardColumnWidth);
}

//每个颜色和角色的一行
async function drawCardListLine(cardList: Card[], afterTraining: boolean, checkpoint?: QueryListCheckpoint) {
    if (cardList.length == 0) {
        return new Canvas(1, 140);
    }
    const maxX = getCardRowWidth(cardList)
    const maxY = 140
    const canvas = new Canvas(maxX, maxY)
    const ctx = canvas.getContext('2d')
    //排序，稀有度高的在前面，其中技能加成高的在前面
    cardList.sort((a, b) => {
        if (a.rarity > b.rarity) {
            return -1;
        } else if (a.rarity < b.rarity) {
            return 1;
        } else {
            if (a.scoreUpMaxValue > b.scoreUpMaxValue) {
                return -1;
            } else if (a.scoreUpMaxValue < b.scoreUpMaxValue) {
                return 1;
            } else {
                return 0;
            }
        }
    });
    //画卡牌，从左到右，宽度120，间隔20
    const batchSize = checkpoint ? 4 : cardList.length;
    for (let start = 0; start < cardList.length; start += batchSize) {
        if (checkpoint) await checkpoint();
        const icons = await collectCardDraws(cardList.slice(start, start + batchSize).map(card => drawCardIcon({
            card,
            trainingStatus: afterTraining,
            cardIdVisible: true,
            skillTypeVisible: true
        })), checkpoint);
        for (const [offset, icon] of icons.entries()) {
            const ratio = 120 / icon.width;
            drawCrispImage(ctx, icon, (start + offset) * cardColumnWidth, 0, icon.width * ratio, icon.height * ratio);
        }
    }
    return canvas
}

async function collectCardDraws<T>(draws: Promise<T>[], checkpoint?: QueryListCheckpoint): Promise<T[]> {
    try {
        return await Promise.all(draws);
    } catch (error) {
        if (checkpoint) await Promise.allSettled(draws);
        throw error;
    }
}
