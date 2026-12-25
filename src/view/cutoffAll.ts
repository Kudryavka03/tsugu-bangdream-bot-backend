import { Event } from '@/types/Event';
import { drawDailyIncrementList, drawList, line } from '@/components/list';
import { drawDatablock } from '@/components/dataBlock'
import { Image, Canvas, CanvasRenderingContext2D } from 'skia-canvas'
import { changeTimefomant } from '@/components/list/time';
import { Server } from '@/types/Server';
import { drawTitle } from '@/components/title'
import { outputFinalBuffer } from '@/image/output'
import { setFontStyle } from '@/image/text';
import { roundedRectPath } from '@/image/surfaceShadow';
import { getTextWidth } from '@/image/utils';
import { checkCutoffEventIfNeedFallbackToUpperServer, Cutoff } from "@/types/Cutoff";
import { CutoffEventTop } from '@/types/CutoffEventTop';
import {
    computeCutoffRhythmMetrics,
    CutoffRhythmMetrics,
    formatCompactWan,
    formatGapHours,
} from '@/types/cutoffCompareHelper';
import { drawCutoffChart } from '@/components/chart/cutoffChart'
import { serverNameFullList, tierListOfServer } from '@/config';
import { drawEventDatablock } from '@/components/dataBlock/event';
import { statusName } from '@/config';
import { drawTips } from '@/components/tips';
import { formatCutoffPredictions, getTop10AvgScore } from './cutoffDetail';

interface TierHeaderPillSpec {
    text: string;
    bg: string;
    border: string;
    color: string;
}

function measureHeaderPillWidth(ctx: CanvasRenderingContext2D, text: string, fontSize: number, padX: number): number {
    setFontStyle(ctx, fontSize, 'old');
    return Math.round(ctx.measureText(text).width + padX * 2);
}

function drawHeaderPillRight(
    ctx: CanvasRenderingContext2D,
    rightX: number,
    centerY: number,
    pill: TierHeaderPillSpec,
    fontSize: number,
    padX: number,
    height: number,
): number {
    ctx.save();
    setFontStyle(ctx, fontSize, 'old');
    const pillW = Math.round(ctx.measureText(pill.text).width + padX * 2);
    const leftX = Math.round(rightX - pillW);
    const topY = Math.round(centerY - height / 2);

    roundedRectPath(ctx, leftX, topY, pillW, height, height / 2);
    ctx.fillStyle = pill.bg;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = pill.border;
    ctx.stroke();

    ctx.fillStyle = pill.color;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(pill.text, leftX + padX, centerY + 1);
    ctx.restore();
    return pillW;
}

function buildTierGapPills(
    status: Cutoff['status'],
    curr: CutoffRhythmMetrics,
    upper: { tier: number; metrics: CutoffRhythmMetrics } | null,
    lower: { tier: number; metrics: CutoffRhythmMetrics } | null,
    roundIntegerWan: boolean,
): TierHeaderPillSpec[] {
    // Draw from right to left: [lower buffer (rightmost), upper chase (left of lower)]
    const pillsRightToLeft: TierHeaderPillSpec[] = [];
    const inProgress = status === 'in_progress';

    if (lower && lower.metrics.count > 0 && lower.metrics.latestEp > 0 && curr.latestEp >= lower.metrics.latestEp) {
        const bufEp = curr.latestEp - lower.metrics.latestEp;
        const chaseSpd = lower.metrics.refSpeed > 0 ? lower.metrics.refSpeed : curr.refSpeed;
        const bufHours = inProgress && chaseSpd > 0 ? formatGapHours(bufEp / chaseSpd) : '';
        pillsRightToLeft.push({
            text: `▼ 超T${lower.tier} +${formatCompactWan(bufEp, roundIntegerWan)}${bufHours ? `  守${bufHours}` : ''}`,
            bg: '#eefbf3',
            border: '#bce8ca',
            color: '#15803d',
        });
    }

    if (upper && upper.metrics.count > 0 && upper.metrics.latestEp > 0 && upper.metrics.latestEp >= curr.latestEp) {
        const gapEp = upper.metrics.latestEp - curr.latestEp;
        const chaseHours = inProgress && curr.refSpeed > 0 ? formatGapHours(gapEp / curr.refSpeed) : '';
        pillsRightToLeft.push({
            text: `▲ 距T${upper.tier} -${formatCompactWan(gapEp, roundIntegerWan)}${chaseHours ? `  追${chaseHours}` : ''}`,
            bg: '#fff3f5',
            border: '#fecdd6',
            color: '#be123c',
        });
    }

    return pillsRightToLeft;
}

function decorateTierRowWithGapPills(
    baseRow: Canvas,
    cutoff: Cutoff,
    curr: CutoffRhythmMetrics,
    upper: { tier: number; metrics: CutoffRhythmMetrics } | null,
    lower: { tier: number; metrics: CutoffRhythmMetrics } | null,
): Canvas {
    if (curr.count === 0 || curr.latestEp <= 0) return baseRow;

    let pills = buildTierGapPills(cutoff.status, curr, upper, lower, false);
    if (pills.length === 0) return baseRow;

    const ctx = baseRow.getContext('2d');
    const keyCapsuleHeight = 40; // drawRoundedRectWithText({ textSize: 30 }) -> 30 * 4/3 = 40
    const keyCapsuleWidth = Math.ceil(getTextWidth(`T${cutoff.tier}`, 30, 'old') + keyCapsuleHeight);
    const availableWidth = baseRow.width - keyCapsuleWidth - 12;
    const gapBetweenPills = 10;

    let fontSize = 19;
    let padX = 14;
    let pillHeight = 32;

    const totalWidth = (items: TierHeaderPillSpec[], fs: number, px: number) =>
        items.reduce((sum, p) => sum + measureHeaderPillWidth(ctx, p.text, fs, px), 0) +
        Math.max(0, items.length - 1) * gapBetweenPills;

    if (totalWidth(pills, fontSize, padX) > availableWidth) {
        pills = buildTierGapPills(cutoff.status, curr, upper, lower, true);
    }
    if (totalWidth(pills, fontSize, padX) > availableWidth) {
        fontSize = 17;
        padX = 10;
        pillHeight = 30;
    }

    const centerY = keyCapsuleHeight / 2;
    let rightCursor = baseRow.width;
    for (const pill of pills) {
        const w = drawHeaderPillRight(ctx, rightCursor, centerY, pill, fontSize, padX, pillHeight);
        rightCursor -= w + gapBetweenPills;
    }
    return baseRow;
}

async function loadT10ForCutoffAll(
    event: Event,
    mainServer: Server,
    fallbackStartAt?: number,
    fallbackEndAt?: number,
): Promise<{
    eventTop: CutoffEventTop;
    t10Cutoff: Cutoff | null;
    t1Metrics: CutoffRhythmMetrics | null;
} | null> {
    try {
        const eventTop = new CutoffEventTop(event.eventId, mainServer);
        if (!eventTop.isExist || eventTop.status === 'not_start') return null;
        await eventTop.initFull(0);
        if (!eventTop.isExist) return null;

        const t10History = eventTop.getTopTierHistory(10);
        if (!t10History.cutoffs.length) {
            return { eventTop, t10Cutoff: null, t1Metrics: null };
        }

        const startAt = Number.isFinite(eventTop.startAt) ? eventTop.startAt : fallbackStartAt;
        const endAt = Number.isFinite(eventTop.endAt) ? eventTop.endAt : fallbackEndAt;
        if (!Number.isFinite(startAt) || !Number.isFinite(endAt)) {
            return { eventTop, t10Cutoff: null, t1Metrics: null };
        }

        const t10Cutoff = new Cutoff(event.eventId, mainServer, 10, {
            startAt: startAt!,
            endAt: endAt!,
            eventType: event.eventType,
            dataSourceName: eventTop.dataSourceName,
        });
        t10Cutoff.event = event;
        await t10Cutoff.initFull({
            cutoffs: t10History.cutoffs,
            startAt: startAt!,
            endAt: endAt!,
            dataSourceName: eventTop.dataSourceName,
        });
        t10Cutoff.rate = 0;
        if (t10Cutoff.canPredict && t10Cutoff.cutoffs.length > 0) {
            t10Cutoff.predict();
        }

        const t1History = eventTop.getTopTierHistory(1);
        const t1Metrics = t1History.cutoffs.length > 0 ? computeCutoffRhythmMetrics(t1History.cutoffs) : null;

        return { eventTop, t10Cutoff, t1Metrics };
    } catch {
        return null;
    }
}

export async function drawCutoffAll(eventId: number, mainServer: Server, compress: boolean): Promise<Array<Buffer | string>> {
    var event = new Event(eventId)
    if (!event.isExist) {
        return ['活动不存在']
    }
    const requestedServer = mainServer
    mainServer = checkCutoffEventIfNeedFallbackToUpperServer(eventId,mainServer)
    /*
    if (event.startAt[mainServer] == undefined) {
        return ['活动在该服务器不存在']
    }
        */
    const bannerImageBox = drawEventDatablock(event, [mainServer]).catch(err => {
        console.error('drawEventDatablock error:', err);
        return null;
    });
    var all = []

    

    const list: Array<Image | Canvas> = []

    //初始化档线列表
    var tierList = tierListOfServer[Server[mainServer]]
    var cutoffList: Array<Cutoff> = []

    const loadAllTiers = (allowEmptyCutoffs: boolean): Promise<Cutoff[]> | null => {
        const tasks: Array<Promise<Cutoff>> = [];
        for (let i = 0; i < tierList.length; i++) {
            const tempCutoff = new Cutoff(eventId, mainServer, tierList[i]);
            if (tempCutoff.status == 'not_start') return null;
            tasks.push((async () => {
                await tempCutoff.initFull(undefined, requestedServer, undefined, { allowEmptyCutoffs });
                return tempCutoff;
            })());
        }
        return Promise.all(tasks);
    };

    const initialTierPromise = loadAllTiers(true);
    if (!initialTierPromise) return ['活动未开始'];

    let [cutoffPromiseR, topBundle] = await Promise.all([
        initialTierPromise,
        loadT10ForCutoffAll(event, mainServer, event.startAt[mainServer], event.endAt[mainServer]),
    ]);

    // 正常活动下若仅末端档位（如 T50000）长度为 0，表示尚未到达该档位，无需换源；
    // 仅当整期所有档位均为空且并非刚开服（如主源未收录的早期历史活动）时，才按多源回退重取。
    const firstCutoff = cutoffPromiseR[0];
    const allTiersEmpty = cutoffPromiseR.length > 0 && cutoffPromiseR.every(c => c.cutoffs.length === 0);
    const isFreshlyStarted = firstCutoff?.status === 'in_progress'
        && Number.isFinite(firstCutoff.startAt)
        && Date.now() - firstCutoff.startAt < 30 * 60_000;
    if (allTiersEmpty && !isFreshlyStarted) {
        const fallbackPromise = loadAllTiers(false);
        if (fallbackPromise) {
            cutoffPromiseR = await fallbackPromise;
        }
    }
    if (topBundle?.t10Cutoff?.latestCutoff) {
        cutoffList.push(topBundle.t10Cutoff);
    }
    for (var cor of cutoffPromiseR) {
        cutoffList.push(cor)
    }

    if (cutoffList.length === 0) {
        return ['活动未开始']
    }

        //状态
    list.push(await drawList({
        key: '状态',
        text: statusName[cutoffList[0].status]
    }))
    
    list.push(line)

    const displayedCutoffs = cutoffList.filter((c) => Boolean(c.latestCutoff));
    const rhythmByTier = displayedCutoffs.map((c) => ({
        tier: c.tier,
        metrics: computeCutoffRhythmMetrics(c.cutoffs),
    }));
    const t1UpperRef = topBundle?.t1Metrics && topBundle.t1Metrics.count > 0 && topBundle.t1Metrics.latestEp > 0
        ? { tier: 1, metrics: topBundle.t1Metrics }
        : null;

    //每个档线详细数据
    for (let idx = 0; idx < displayedCutoffs.length; idx++) {
        const cutoff = displayedCutoffs[idx]
        let cutoffContent: string[] = []
        if (cutoff.status == 'in_progress') {
            cutoffContent.push(formatCutoffPredictions(cutoff))
            cutoffContent.push(`最新分数线: ${cutoff.latestCutoff.ep.toString()}\n`)
            cutoffContent.push(`更新时间: ${changeTimefomant(cutoff.latestCutoff.time,cutoff.server)}\n`)
            cutoffContent.push(`日增: ` + `${cutoff.dailyIncrement.length == 0?0:cutoff.dailyIncrement.join('/')}`)
        }
        else if (cutoff.status == 'ended') {
            cutoffContent.push(`最终分数线:${cutoff.latestCutoff.ep.toString()}\n`)
            cutoffContent.push(`日增: ` + `${cutoff.dailyIncrement.length == 0?0:cutoff.dailyIncrement.join('/')}`)
        }

        const baseRow = await drawDailyIncrementList({
            key: `T${cutoff.tier}`,
            text: cutoffContent.join('')
        });
        const upper = idx > 0
            ? rhythmByTier[idx - 1]
            : (cutoff.tier === 10 ? t1UpperRef : null);
        const lower = idx < rhythmByTier.length - 1 ? rhythmByTier[idx + 1] : null;
        list.push(decorateTierRowWithGapPills(baseRow, cutoff, rhythmByTier[idx].metrics, upper, lower))
        list.push(line)
    }
    list.pop()
    list.push(new Canvas(800, 50))

    //折线图（列表保留 T10 及其上下档计算，但折线图不绘制 T10，避免高分压缩 T20 以后的曲线）
    // 总览只画各档的未来段；模型缺档时从实测尾点连到该档原预测，不铺开所有历史。
    const chartCutoffList = cutoffPromiseR.length > 0 ? cutoffPromiseR : cutoffList;
    const prediction = mainServer === Server.cn && requestedServer === mainServer ? 'current' : false;
    list.push(await drawCutoffChart(chartCutoffList, false, mainServer, false, prediction))

    //创建最终输出数组
    var listImage = await drawDatablock({ list })
    all.push(await drawTitle('档线列表', `${serverNameFullList[mainServer]}`))
    all.push(await bannerImageBox)
    all.push(listImage)
    // 检查当前活动是否已经开始
    const isEndEvent = cutoffList[0]?.status === 'ended'    // true为已举办
    if (isEndEvent) all.push(await drawTips({
            text: `当期顶配：${Math.round(await getTop10AvgScore(event, mainServer, null, topBundle?.eventTop))}`
        }))
    /*
    all.push(drawTips({
        text: '想给我们提供数据?\n可以在群聊238052000中提供数据\n也可以通过扫描右侧二维码进行上传\n手机可以长按图片扫描二维码\n我们会尽快将数据上传至服务器',
        image: await loadImageFromPath(path.join(assetsRootPath, 'shimowendang.png'))
    }))
    */
    var buffer = await outputFinalBuffer({
        imageList: all,
        useEasyBG: true,
        compress: compress,
    })
    return [buffer]
}
