import { Card, getAllCardsCached } from "@/types/Card";
import { Character } from "@/types/Character";
import mainAPI, { setMainAPI } from "@/types/_Main"
import { match, checkRelationList, FuzzySearchResult } from "@/fuzzySearch"
import { Canvas, CanvasRenderingContext2D } from 'skia-canvas'
import { drawCardIconInto } from "@/components/card"
import { drawDatablockHorizontal } from '@/components/dataBlock';
import { drawTitle } from '@/components/title';
import { outputFinalBuffer } from '@/image/output'
import { createPageEncodePipeline } from '@/image/pageEncodePipeline'
import { drawCrispImage } from '@/image/resample'
import { Server } from '@/types/Server'
import { globalDefaultServer } from '@/config';

import { drawCardDetail } from '@/view/cardDetail';
import { scheduleQueryList, type QueryListCheckpoint } from '@/view/queryListPriority';
import { parentPort, threadId, isMainThread } from 'worker_threads';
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

const maxWidth = 7000
const characterIconWidth = 100;
const gridHorizontalPadding = 200;
const cardColumnWidth = 140;

export async function drawCardList(matches: FuzzySearchResult, displayedServerList: Server[] = globalDefaultServer, useEasyBG: boolean, compress: boolean, after_training: boolean = true, apiData?: object, prioritizeQuery = false): Promise<Array<Buffer | string>> {
    if (apiData) {
        setMainAPI(apiData)
    }
    const tempCardList: Array<Card> = matchCardList(matches, displayedServerList);

    if (tempCardList.length == 0) {
        return ['没有搜索到符合条件的卡牌']
    }

    if (!prioritizeQuery && tempCardList.length > 100 && isMainThread) return null

    const render = (checkpoint?: QueryListCheckpoint) => runWithRenderScope(() =>
        tempCardList.length === 1
            ? drawCardDetail(tempCardList[0].cardId, displayedServerList, useEasyBG, compress)
            : renderCardGrid(tempCardList, compress, after_training, checkpoint, prioritizeQuery)
    );
    return prioritizeQuery ? scheduleQueryList(tempCardList.length, render) : render();
}

async function renderCardGrid(tempCardList: Card[], compress: boolean, afterTraining: boolean, checkpoint?: QueryListCheckpoint, paginateBeforeDrawing = false): Promise<Array<Buffer | string>> {
    const runRow = async <T>(task: () => Promise<T>): Promise<T> => {
        if (!checkpoint) return task();
        const pre = checkpoint();
        if (pre) await pre;
        const value = await task();
        const post = checkpoint();
        if (post) await post;
        return value;
    };

    // O(N) 单遍分组（替代 4×C×N 重复线性扫描）
    const characterIdSet = new Set<number>();
    const attributeSet = new Set<'cool' | 'happy' | 'pure' | 'powerful'>();
    const groupedMap = new Map<string, Card[]>();
    for (let i = 0; i < tempCardList.length; i++) {
        const tempCard = tempCardList[i];
        characterIdSet.add(tempCard.characterId);
        attributeSet.add(tempCard.attribute);
        const key = `${tempCard.attribute}:${tempCard.characterId}`;
        let bucket = groupedMap.get(key);
        if (!bucket) {
            bucket = [];
            groupedMap.set(key, bucket);
        }
        bucket.push(tempCard);
    }
    const characterIdList = Array.from(characterIdSet).sort((a, b) => a - b);
    const attributeList = Array.from(attributeSet);
    const getBucket = (attribute: 'cool' | 'happy' | 'pure' | 'powerful', characterId: number): Card[] =>
        groupedMap.get(`${attribute}:${characterId}`) ?? [];

    async function drawCharacterIconInto(ctx: CanvasRenderingContext2D, yOffset: number, characterId: number | null): Promise<void> {
        if (characterId == null) return;
        const character = new Character(characterId);
        const characterIcon = await character.getIcon();
        drawCrispImage(ctx, characterIcon, 0, yOffset + 25, 75, 75);
    }

    if (characterIdList.length > 5) {
        const attributeRows = attributeList.map(attribute =>
            characterIdList.map(characterId => getBucket(attribute, characterId))
        );
        const attributeWidths = attributeRows.map(rows => Math.max(1, ...rows.map(getCardRowWidth)));
        const gridWidth = attributeWidths.reduce((width, colW) => width + colW, characterIconWidth + gridHorizontalPadding);

        if (paginateBeforeDrawing && gridWidth > maxWidth) {
            const totalHeight = Math.max(140, characterIdList.length * 140);
            const avatarColumn = new Canvas(characterIconWidth, totalHeight);
            const avatarCtx = avatarColumn.getContext('2d');
            const pipeline = createPageEncodePipeline<Buffer>();
            try {
                const avatarSettled = await Promise.allSettled(
                    characterIdList.map((id, idx) =>
                        runRow(() => drawCharacterIconInto(avatarCtx, idx * 140, id))
                    )
                );
                for (const result of avatarSettled) {
                    if (result.status === 'rejected') throw result.reason;
                }
                for (let pageIdx = 0; pageIdx < attributeRows.length; pageIdx++) {
                    await pipeline.waitForSlot();
                    if (checkpoint) {
                        const prePage = checkpoint();
                        if (prePage) await prePage;
                    }
                    const { page, canvases } = await buildAttributePage(avatarColumn, attributeRows[pageIdx], attributeWidths[pageIdx]);
                    try {
                        if (checkpoint) {
                            const postPage = checkpoint();
                            if (postPage) await postPage;
                        }
                    } catch (err) {
                        for (const canvas of canvases.reverse()) canvas.getContext('2d').reset();
                        throw err;
                    }
                    pipeline.enqueue(
                        () => outputFinalBuffer({ imageList: [page], useEasyBG: true, compress, highClarity: true, releaseCanvasAfterEncode: true }),
                        () => {
                            for (const canvas of canvases.reverse()) canvas.getContext('2d').reset();
                        },
                    );
                }
                const buffers = await pipeline.finish();
                return ['卡牌列表过长，已经拆分输出', ...buffers];
            } catch (err) {
                await pipeline.drain();
                throw err;
            } finally {
                avatarColumn.getContext('2d').reset();
            }
        }

        const totalHeight = Math.max(140, characterIdList.length * 140);
        const characterIconImage = new Canvas(characterIconWidth, totalHeight);
        const charCtx = characterIconImage.getContext('2d');
        const attributeCanvases = attributeWidths.map(colW => new Canvas(colW, totalHeight));
        const attributeCtxs = attributeCanvases.map(c => c.getContext('2d'));

        const tasks: Promise<void>[] = [];
        for (let j = 0; j < characterIdList.length; j++) {
            const characterId = characterIdList[j];
            const yOffset = j * 140;
            tasks.push(runRow(() => drawCharacterIconInto(charCtx, yOffset, characterId)));
        }
        for (let i = 0; i < attributeRows.length; i++) {
            const colCtx = attributeCtxs[i];
            for (let j = 0; j < characterIdList.length; j++) {
                const cards = attributeRows[i][j];
                if (cards.length > 0) {
                    const yOffset = j * 140;
                    tasks.push(runRow(() => drawCardListLineInto(colCtx, yOffset, cards, afterTraining, checkpoint)));
                }
            }
        }
        await collectCardDraws(tasks, checkpoint);
        tasks.length = 0;

        const tempAttributeImageList: Canvas[] = [characterIconImage, ...attributeCanvases];
        const width = tempAttributeImageList.reduce((sum, image) => sum + image.width, gridHorizontalPadding);
        if (width > maxWidth) {
            const pipeline = createPageEncodePipeline<Buffer>();
            try {
                for (const tempCanv of attributeCanvases) {
                    await pipeline.waitForSlot();
                    if (checkpoint) {
                        const preBlock = checkpoint();
                        if (preBlock) await preBlock;
                    }
                    const block = await drawDatablockHorizontal({ list: [characterIconImage, tempCanv] });
                    try {
                        if (checkpoint) {
                            const postBlock = checkpoint();
                            if (postBlock) await postBlock;
                        }
                    } catch (err) {
                        block.getContext('2d').reset();
                        throw err;
                    }
                    pipeline.enqueue(
                        () => outputFinalBuffer({
                            imageList: [block],
                            useEasyBG: true,
                            compress: compress,
                            highClarity: true,
                            releaseCanvasAfterEncode: true,
                        }),
                        () => {
                            block.getContext('2d').reset();
                            tempCanv.getContext('2d').reset();
                        },
                    );
                }
                const buffers = await pipeline.finish();
                return ['卡牌列表过长，已经拆分输出', ...buffers];
            } catch (err) {
                await pipeline.drain();
                throw err;
            } finally {
                characterIconImage.getContext('2d').reset();
                for (const c of attributeCanvases) c.getContext('2d').reset();
            }
        }
        if (checkpoint) {
            const preCompose = checkpoint();
            if (preCompose) await preCompose;
        }
        const [titleImage, cardListImage] = await Promise.all([
            drawTitle('查询', '卡牌列表'),
            drawDatablockHorizontal({ list: tempAttributeImageList }),
        ]);
        if (checkpoint) {
            const preEncode = checkpoint();
            if (preEncode) await preEncode;
        }
        const buffer = await outputFinalBuffer({
            imageList: [titleImage, cardListImage],
            useEasyBG: true,
            compress: compress,
            highClarity: true,
        });
        return [buffer];
    } else {
        const activeRows: Array<{ cards: Card[]; avatarId: number | null }> = [];
        for (let i = 0; i < characterIdList.length; i++) {
            const characterId = characterIdList[i];
            let firstForChar = true;
            for (let j = 0; j < attributeList.length; j++) {
                const cards = getBucket(attributeList[j], characterId);
                if (cards.length !== 0) {
                    activeRows.push({
                        cards,
                        avatarId: firstForChar ? characterId : null,
                    });
                    firstForChar = false;
                }
            }
        }

        const totalHeight = Math.max(140, activeRows.length * 140);
        const maxCardWidth = Math.max(1, ...activeRows.map(r => getCardRowWidth(r.cards)));
        const characterIconImage = new Canvas(characterIconWidth, totalHeight);
        const charCtx = characterIconImage.getContext('2d');
        const cardListImageWithoutCharacterIcon = new Canvas(maxCardWidth, totalHeight);
        const cardCtx = cardListImageWithoutCharacterIcon.getContext('2d');

        const tasks: Promise<void>[] = [];
        for (let rowIdx = 0; rowIdx < activeRows.length; rowIdx++) {
            const { cards, avatarId } = activeRows[rowIdx];
            const yOffset = rowIdx * 140;
            tasks.push(runRow(() => drawCardListLineInto(cardCtx, yOffset, cards, afterTraining, checkpoint)));
            if (avatarId != null) {
                tasks.push(runRow(() => drawCharacterIconInto(charCtx, yOffset, avatarId)));
            }
        }
        await collectCardDraws(tasks, checkpoint);
        tasks.length = 0;

        if (checkpoint) {
            const preSmallCompose = checkpoint();
            if (preSmallCompose) await preSmallCompose;
        }
        const [titleImage, cardListImage] = await Promise.all([
            drawTitle('查询', '卡牌列表'),
            drawDatablockHorizontal({ list: [characterIconImage, cardListImageWithoutCharacterIcon] }),
        ]);
        if (checkpoint) {
            const preSmallEncode = checkpoint();
            if (preSmallEncode) await preSmallEncode;
        }
        const buffer = await outputFinalBuffer({
            imageList: [titleImage, cardListImage],
            useNoneBG: true,
            compress: compress,
            highClarity: true,
        });
        return [buffer];
    }

    async function buildAttributePage(avatarColumn: Canvas, cardRows: Card[][], colWidth: number): Promise<{ page: Canvas; canvases: Canvas[] }> {
        const canvases: Canvas[] = [];
        const keep = (canvas: Canvas) => {
            canvases.push(canvas);
            return canvas;
        };
        try {
            const totalHeight = Math.max(140, characterIdList.length * 140);
            const cardColumn = keep(new Canvas(colWidth, totalHeight));
            const cardCtx = cardColumn.getContext('2d');

            const rowTasks = cardRows.map((cards, idx) =>
                cards.length > 0
                    ? runRow(() => drawCardListLineInto(cardCtx, idx * 140, cards, afterTraining, checkpoint))
                    : Promise.resolve()
            );
            const settled = await Promise.allSettled(rowTasks);
            for (const result of settled) {
                if (result.status === 'rejected') throw result.reason;
            }
            if (checkpoint) {
                const prePageCompose = checkpoint();
                if (prePageCompose) await prePageCompose;
            }
            const page = keep(await drawDatablockHorizontal({ list: [avatarColumn, cardColumn] }));
            return { page, canvases };
        } catch (err) {
            for (const canvas of canvases.reverse()) canvas.getContext('2d').reset();
            throw err;
        }
    }
}

//计算模糊搜索结果
export function matchCardList(matches: FuzzySearchResult, displayedServerList: Server[]) {
    const tempCardList: Array<Card> = [];
    const allCards = getAllCardsCached();
    for (let i = 0; i < allCards.length; i++) {
        const tempCard = allCards[i];
        if (tempCard.type == 'others') {
            continue;
        }

        let isMatch = match(matches, tempCard, ['cardId']);

        if (matches._relationStr != undefined) {
            if (isMatch || Object.keys(matches).length == 1) {
                isMatch = checkRelationList(tempCard.cardId, matches._relationStr as string[]);
            }
        }

        if (isMatch) {
            tempCardList.push(tempCard);
        }
    }
    return tempCardList;
}

function getCardRowWidth(cards: Card[]): number {
    return Math.max(1, cards.length * cardColumnWidth);
}

async function drawCardListLineInto(
    ctx: CanvasRenderingContext2D,
    yOffset: number,
    cardList: Card[],
    afterTraining: boolean,
    checkpoint?: QueryListCheckpoint,
): Promise<void> {
    if (cardList.length === 0) return;
    const sorted = [...cardList].sort((a, b) => {
        if (a.rarity !== b.rarity) return b.rarity - a.rarity;
        return b.scoreUpMaxValue - a.scoreUpMaxValue;
    });
    await collectCardDraws(
        sorted.map(async (card, index) => {
            if (checkpoint) {
                const pre = checkpoint();
                if (pre) await pre;
            }
            await drawCardIconInto(ctx, index * cardColumnWidth, yOffset, {
                card,
                trainingStatus: afterTraining,
                cardIdVisible: true,
                skillTypeVisible: true,
            }, 120);
            if (checkpoint) {
                const post = checkpoint();
                if (post) await post;
            }
        }),
        checkpoint,
    );
}

async function collectCardDraws<T>(draws: Promise<T>[], checkpoint?: QueryListCheckpoint): Promise<T[]> {
    try {
        return await Promise.all(draws);
    } catch (error) {
        if (checkpoint) await Promise.allSettled(draws);
        throw error;
    }
}
