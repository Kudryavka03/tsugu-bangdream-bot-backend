import { Card } from "@/types/Card";
import mainAPI, { preCacheIcon, setMainAPI } from "@/types/_Main"
import { match, checkRelationList, createFullNameMatcher, FuzzySearchResult } from "@/fuzzySearch"
import { Canvas } from 'skia-canvas'
import { drawDatablockHorizontal } from '@/components/dataBlock';
import { line } from '@/components/list';
import { stackImage } from '@/components/utils'
import { drawCrispImage } from '@/image/resample'
import { drawScheduleTitle } from '@/components/title';
import { MAX_PRE_ENCODE_PIXELS, outputFinalBuffer } from '@/image/output'
import { Server, getIcon, getServerByName, getServerByPriority } from '@/types/Server'
import { Event, getPresentEvent, sortEventList } from '@/types/Event';
import type { SongMetaSkill } from '@/types/Song';
import { drawCardListInList } from '@/components/list/cardIconList';
import { GetProbablyTimeDifference, canEstimateEventStart, changeTimefomant } from '@/components/list/time';
import { drawTextWithImages, measureTextWithImagesHeight } from '@/image/text';
import { drawEventDetail, getEventGachaAndCardList } from './eventDetail'
import { drawDottedLine } from '@/image/dottedLine'
import { statConfig } from '@/components/list/stat'
import { globalDefaultServer } from '@/config';
import { Image } from 'skia-canvas';
import pLimit from 'p-limit'
import { logger } from "@/logger";
import { drawTips } from "@/components/tips";
import { getLogicalHeight } from '@/image/surfaceShadow';
import { getEventListPageRanges, planEventListLayout, type EventListColumn, type EventListPage } from './eventListLayout';
import { appendEventListRewardStamps, drawEventListHeading } from './eventListVisual';
import { scheduleQueryList, type QueryListCheckpoint } from './queryListPriority';
import { runWithRenderScope } from '@/image/renderScope';
const configuredEventConcurrency = Number(process.env.TSUGU_EVENT_LIST_CONCURRENCY)
const eventSubConcurrency = Number.isFinite(configuredEventConcurrency) && configuredEventConcurrency > 0
    ? Math.floor(configuredEventConcurrency)
    : 6
const limitSub = pLimit(eventSubConcurrency);
const limitMain = pLimit(7);
const maxHeight = 7000
const maxColumns = 5
const eventTextSize = 26;
const eventTextMaxWidth = 720;
const eventBannerHeight = 140;
const eventBannerGap = 24;
const eventCardLineHeight = 156;
const eventCardMaxWidth = 1140;
const eventColumnMinWidth = 1160;
// The 1100px card row fits eight 180×210 card icons scaled to ~140px tall, including spacing.
const cardsPerRow = 8;
import { parentPort, threadId,isMainThread  } from'worker_threads';
import { loadImageOnce } from "@/components/card";

if (!isMainThread && parentPort) {
    console.log = (...args) => {
      parentPort!.postMessage({
        type: 'log',
        threadId,
        args
      });
    };
  }



//表格用默认虚线


export async function initForWorker() {
    await loadImageOnce()
    await preCacheIcon()
}
export function matchEventList(matches: FuzzySearchResult, displayedServerList: Server[], fullMatchOnly = false): Event[] {
    const tempEventList: Event[] = [];
    const fullMatches: Event[] = [];
    // 聊天指令重复输入时，后端会收到剩下的「查活动」前缀。
    const matchesName = createFullNameMatcher(matches._all?.flatMap(term =>
        typeof term === 'string' ? [term, term.trimStart().replace(/^(?:查活动\s+)+/, '')] : []
    ));

    for (const eventId of Object.keys(mainAPI['events'] ?? {}).map(Number)) {
        const tempEvent = new Event(eventId);
        if (!displayedServerList.some(server => tempEvent.startAt[server] != null)) continue;
        const isFullMatch = matchesName(tempEvent.eventName, tempEvent.nickname);
        if (!isFullMatch && (fullMatchOnly || fullMatches.length > 0)) continue;
        let isMatch = isFullMatch || match(matches, tempEvent, ['eventId']);

        //如果有数字关系词，则判断关系词
        if (matches._relationStr != undefined) {
            //如果之后范围的话则直接判断
            if (isMatch || Object.keys(matches).length == 1) {
                isMatch = checkRelationList(tempEvent.eventId, matches._relationStr as string[])
            }
        }

        if (isMatch) {
            (isFullMatch ? fullMatches : tempEventList).push(tempEvent);
        }
    }
    return fullMatches.length ? fullMatches : tempEventList;
}

export async function drawEventList(matches: FuzzySearchResult, displayedServerList: Server[] = globalDefaultServer, compress: boolean, apiData?: object, mainServer: Server = displayedServerList[0] ?? globalDefaultServer[0], feverSkill?: SongMetaSkill, prioritizeQuery = false): Promise<Array<Buffer | string>> {
    if (apiData) {
        setMainAPI(apiData);
    }
    const tempEventList = matchEventList(matches, displayedServerList);
    if (tempEventList.length === 0) {
        return ['没有搜索到符合条件的活动'];
    }
    const render = (checkpoint?: QueryListCheckpoint) => runWithRenderScope(() => tempEventList.length === 1
        ? drawEventDetail(tempEventList[0].eventId, [...new Set([mainServer, ...displayedServerList])], true, compress, mainServer, feverSkill)
        : renderEventList(tempEventList, displayedServerList, compress, mainServer, prioritizeQuery, checkpoint));
    return prioritizeQuery ? scheduleQueryList(tempEventList.length, render) : render();
}

async function settleEventBatch<T>(tasks: Promise<T>[]): Promise<T[]> {
    const results = await Promise.allSettled(tasks);
    return results.map(result => {
        if (result.status === 'rejected') throw result.reason;
        return result.value;
    });
}

async function mapEventBatches<T, U>(items: T[], run: (item: T) => Promise<U>, checkpoint?: QueryListCheckpoint): Promise<U[]> {
    const output: U[] = [];
    const batchSize = 6;
    for (let start = 0; start < items.length; start += batchSize) {
        if (checkpoint) await checkpoint();
        output.push(...await settleEventBatch(items.slice(start, start + batchSize).map(run)));
    }
    return output;
}

async function renderEventList(tempEventList: Event[], displayedServerList: Server[], compress: boolean, mainServer: Server, planBeforeDrawing: boolean, checkpoint?: QueryListCheckpoint): Promise<Array<Buffer | string>> {
    sortEventList(tempEventList, displayedServerList);
    if (!planBeforeDrawing && tempEventList.length >= 25 && isMainThread) return null;

    const heavyLoad = tempEventList.length >= 25 || !isMainThread;
    const limit = checkpoint || heavyLoad ? limitSub : limitMain;
    const countText = `共${tempEventList.length}条结果`;
    let eventResults: Canvas[];
    if (!planBeforeDrawing) {
        if (heavyLoad) logger('drawEventList', `Concurrent Level down to sync draw! Reason: tempEventList is too large,size is ${tempEventList.length}`);
        await Promise.all(tempEventList.map(event => event.initFull(false)));
        eventResults = await Promise.all(tempEventList.map(event => limit(() => drawEventInList(event, displayedServerList, mainServer))));
    }
    if (checkpoint) await checkpoint();
    const title = await drawScheduleTitle('Event List', `活动列表 · ${countText}`);
    const tips = heavyLoad ? await drawTips({text:'[优先级降级] 查询数量过多，CiRCLE工作人员喘不过气啦！'}) : undefined;
    const eventListPageLimits = { rowGap: line.height, maxHeight, maxColumns };
    const layoutOptions = {
        ...eventListPageLimits,
        maxPixels: compress === false ? undefined : MAX_PRE_ENCODE_PIXELS,
        columnGap: 30,
        minimumColumnWidth: eventColumnMinWidth,
        outerWidth: 200,
        // drawDatablockHorizontal padding, output margin and component gaps.
        outerHeight: 100 + 80 + getLogicalHeight(title) + 34 * (tips ? 3 : 2) + (tips ? getLogicalHeight(tips) : 0),
        minimumOutputWidth: Math.max(title.width, tips?.width ?? 0),
    };
    const output: Array<Buffer | string> = [];
    if (!planBeforeDrawing) {
        const pages = planEventListLayout(eventResults, layoutOptions);
        for (const [index, page] of pages.entries()) {
            const pageTitle = pages.length === 1 ? title : await drawScheduleTitle('Event List', `活动列表 ${index + 1}/${pages.length} · ${countText}`);
            output.push(await encodeEventPage(eventResults, page, pageTitle, tips, compress));
            for (const column of page.columns) eventResults.fill(undefined, column.start, column.end);
        }
    } else {
        const rows = await mapEventBatches(tempEventList, event => limit(async () => {
            await event.initFull(false);
            return prepareEventListRow(event, displayedServerList, mainServer);
        }), checkpoint);
        if (checkpoint) await checkpoint();
        const ranges = getEventListPageRanges(rows.map(measureEventListRowHeight), eventListPageLimits);
        const releaseAfterEncode = ranges.length > 1;
        for (const [index, range] of ranges.entries()) {
            const pageRows = await mapEventBatches(rows.slice(range.start, range.end), row =>
                limit(() => drawEventInList(row.event, displayedServerList, mainServer, row)), checkpoint);
            let releaseRows = releaseAfterEncode;
            try {
                if (checkpoint) await checkpoint();
                const pages = planEventListLayout(pageRows, layoutOptions);
                releaseRows ||= pages.length > 1;
                for (const [subIndex, page] of pages.entries()) {
                    const pageNumber = releaseAfterEncode ? `${index + 1}/${ranges.length}` : '';
                    const subPageNumber = pages.length > 1 ? `${subIndex + 1}/${pages.length}` : '';
                    const label = [pageNumber, subPageNumber].filter(Boolean).join(' · ');
                    const pageTitle = label ? await drawScheduleTitle('Event List', `活动列表 ${label} · ${countText}`) : title;
                    try {
                        output.push(await encodeEventPage(pageRows, page, pageTitle, tips, compress, checkpoint, releaseRows));
                    } finally {
                        if (pageTitle !== title) pageTitle.width = 1;
                    }
                }
            } finally {
                if (releaseRows) {
                    for (const canvas of pageRows) canvas.width = 1;
                }
                rows.fill(undefined, range.start, range.end);
                tempEventList.fill(undefined, range.start, range.end);
            }
        }
    }
    if (output.length > 1) output.unshift('活动列表过长，已经拆分输出');
    return output;
}

async function encodeEventPage(rows: Canvas[], page: EventListPage, title: Canvas, tips: Canvas | undefined, compress: boolean, checkpoint?: QueryListCheckpoint, releaseAfterEncode = false): Promise<Buffer> {
    const images: Canvas[] = [];
    let body: Canvas | undefined;
    try {
        for (const [index, column] of page.columns.entries()) {
            if (checkpoint && index > 0) await checkpoint();
            if (index > 0) images.push(drawDottedLine({
                width: 30, height: page.height,
                startX: 15, startY: 5, endX: 15, endY: page.height - 5,
                radius: 2, gap: 10, color: '#a8a8a8',
            }));
            images.push(drawEventColumn(rows, column));
        }
        body = await drawDatablockHorizontal({ list: images });
        if (checkpoint) await checkpoint();
        return await outputFinalBuffer({ imageList: tips ? [title, body, tips] : [title, body], useEasyBG: true, compress, releaseCanvasAfterEncode: releaseAfterEncode });
    } finally {
        if (releaseAfterEncode) {
            if (body) body.width = 1;
            for (const canvas of images) canvas.width = 1;
        }
    }
}

function drawEventColumn(rows: Canvas[], column: EventListColumn): Canvas {
    const images: Canvas[] = [];
    const rowLine = column.width === line.width ? line : drawDottedLine({
        width: column.width, height: line.height,
        startX: 5, startY: line.height / 2, endX: column.width - 5, endY: line.height / 2,
        radius: 2, gap: 10, color: '#a8a8a8',
    });
    for (let index = column.start; index < column.end; index++) {
        if (index > column.start) images.push(rowLine);
        images.push(rows[index]);
    }
    const content = stackImage(images);
    // A single short activity can be narrower than the shared row separators.
    if (content.width === column.width) return content;
    const canvas = new Canvas(column.width, content.height);
    canvas.getContext('2d').drawCanvas(content, 0, 0);
    return canvas;
}

interface EventListRow {
    event: Event;
    heading: string;
    content: (string | Image)[];
    cards: Card[];
}

async function prepareEventListRow(event: Event, displayedServerList: Server[], mainServer: Server): Promise<EventListRow> {
    const nameServer = getServerByPriority(event.eventName.map(name => name || null), [mainServer, ...displayedServerList]);
    const heading = `ID: ${event.eventId}  ${event.getTypeName()}  ${event.eventName[nameServer] ?? ''}`;
    const timeServers = displayedServerList.slice(0, 2);
    const presentByServer = new Map<Server, Event | null>();
    const times = timeServers.map(server => {
        if (event.startAt[server] == null && canEstimateEventStart(server)) {
            if (!presentByServer.has(server)) presentByServer.set(server, getPresentEvent(server));
            const currentEvent = presentByServer.get(server);
            const estimated = currentEvent ? GetProbablyTimeDifference(event.eventId, currentEvent, server) : NaN;
            if (Number.isFinite(estimated)) {
                return `${changeTimefomant(estimated, server)} (预计开放)\n`;
            }
        }
        return `${changeTimefomant(event.startAt[server], server)} - ${changeTimefomant(event.endAt[server], server)}\n`;
    });

    const attributes = Object.entries(event.getAttributeList());
    const characters = Object.entries(event.getCharacterList());
    let statText = '';
    for (const [stat, value] of Object.entries(event.eventCharacterParameterBonus)) {
        if (stat !== 'eventId' && value != 0) statText += ` ${statConfig[stat].name} +${value}%`;
    }
    const [serverIcons, attributeIconGroups, characterIconGroups, gachaResults] = await Promise.all([
        Promise.all(timeServers.map(server => getIcon(server, eventTextSize))),
        Promise.all(attributes.map(([, values]) => Promise.all(values.map(attribute => attribute.getIcon(eventTextSize))))),
        Promise.all(characters.map(([, values]) => Promise.all(values.map(character => character.getIcon())))),
        Promise.all(displayedServerList.map(server => getEventGachaAndCardList(event, server, true))),
    ]);

    const content: EventListRow['content'] = [];
    for (const [index, icon] of serverIcons.entries()) content.push(icon, times[index]);
    for (const [index, [percent]] of attributes.entries()) content.push(...attributeIconGroups[index], `+${percent}% `);
    for (const [index, [percent]] of characters.entries()) content.push(...characterIconGroups[index], `+${percent}% `);
    content.push(statText);

    const gachaCards = new Map<number, Card>();
    for (const { gachaCardList } of gachaResults) {
        for (const card of gachaCardList) {
            if (!gachaCards.has(card.cardId)) gachaCards.set(card.cardId, card);
        }
    }
    const cards = [...gachaCards.values(), ...event.rewardCards.map(cardId => new Card(cardId))];
    return { event, heading, content, cards };
}

function measureEventListRowHeight(row: EventListRow): number {
    const textHeight = measureTextWithImagesHeight({
        content: row.content,
        textSize: eventTextSize,
        maxWidth: eventTextMaxWidth,
    });
    const headingHeight = eventTextSize * 4 / 3;
    const bannerAndTextHeight = Math.max(eventBannerHeight, headingHeight + textHeight);
    const iconRows = Math.max(1, Math.ceil((row.cards.length + 1) / cardsPerRow));
    return bannerAndTextHeight + iconRows * eventCardLineHeight;
}

async function drawEventInList(event: Event, displayedServerList: Server[], mainServer: Server, prepared?: EventListRow): Promise<Canvas> {
    const row = prepared ?? await prepareEventListRow(event, displayedServerList, mainServer);
    const [banner, stamps, cards] = await Promise.all([
        event.getBannerImage([...new Set([mainServer, ...displayedServerList])]),
        event.getRewardStamp(mainServer),
        drawCardListInList({
            cardList: row.cards,
            lineHeight: eventCardLineHeight,
            trainingStatus: false,
            cardIdVisible: true,
            leftPadding: 3,
            maxWidth: eventCardMaxWidth,
        }),
    ]);
    const title = drawEventListHeading(row.heading, eventTextSize, eventTextMaxWidth);
    const text = drawTextWithImages({ content: row.content, textSize: eventTextSize, maxWidth: eventTextMaxWidth });
    const bannerW = Math.floor(banner.width * eventBannerHeight / banner.height);
    const textX = bannerW + eventBannerGap;
    const topW = textX + Math.max(title.width, text.width);
    const topH = Math.max(eventBannerHeight, title.height + text.height);
    const cardsWithStamps = appendEventListRewardStamps(cards, stamps ?? [], eventCardLineHeight, {
        cardCount: row.cards.length,
        cardsPerRow,
        leftPadding: 3,
        cardIdVisible: true,
    });

    const rowCanvas = new Canvas(Math.max(topW, cardsWithStamps.width), topH + cardsWithStamps.height);
    const rctx = rowCanvas.getContext('2d');
    drawCrispImage(rctx, banner, 0, 0, bannerW, eventBannerHeight);
    rctx.drawCanvas(title, textX, 0);
    rctx.drawCanvas(text, textX, title.height);
    rctx.drawCanvas(cardsWithStamps, 0, topH);
    return rowCanvas;
}
