import { Image, Canvas } from 'skia-canvas'
import { drawTitle } from "@/components/title";
import { serverNameFullList } from "@/config";
import { CutoffEventTop } from "@/types/CutoffEventTop";
import { Event } from '@/types/Event';
import { Server } from "@/types/Server";
import { drawEventDatablock } from '@/components/dataBlock/event';
import { drawMonthlyRankingDatablock } from '@/components/dataBlock/monthlyRanking';
import { MonthlyRanking } from '@/types/MonthlyRanking';
import { getMonthlyRankingDisplayName, getMonthlyRankingTimeRange, isMonthlyRankingServer } from '@/types/monthlyRankingPeriod';
import { TrackerTop10 } from '@/types/TrackerTop';
import { drawDatablock } from '@/components/dataBlock';
import { outputFinalBuffer } from '@/image/output';
import { drawPlayerRankingInList } from '@/components/list/playerRanking';
import { drawCutoffEventTopChart } from '@/components/chart/cutoffChart';
import { drawCutoffScatterChart } from '@/components/chart/cutoffScatterChart';
import { songChartRouter } from '@/routers/songChart';
import { drawList, drawListMerge, drawListMergeMin, line } from '@/components/list';
import { drawDottedLine } from '@/image/dottedLine';
import { resizeImage } from '@/components/utils';
import { stackImage } from '@/components/utils';
import { logger } from '@/logger';
import { drawText, setFontStyle } from '@/image/text';
import { inheritSurfaceDecorations, roundedRectPath } from '@/image/surfaceShadow';
import { drawGuideSingleLineText, GUIDE_THEME } from '@/image/theme';
import { drawTips } from '@/components/tips';
import { changeTimePeriodFormat, changeTimefomant, formatSeconds, getDateByServerTimezone, getServerUtcOffset, normalizeTimestamp } from '@/components/list/time';
import mainAPI, { TopRateSpeed } from '@/types/_Main';
import { estimateChallengePoints } from '@/types/challengePointEstimate';
import { summarizeTopRateSpeedHour, summarizeTopRateSpeedWindow, TopRateTimeWindow } from '@/types/topRateSpeedWindow';
import {
    analyzeTopRateSleep,
    formatSleepDuration,
    MAX_TOP_RATE_SLEEP_ROWS,
    parseTopRateSleepMinutes,
} from '@/types/topRateSleep';
import { estimateFireFromEventTopPoints, estimateFireFromPlayerRating, formatTop10FireTips } from '@/types/fireConsumptionEstimate';
import { min } from 'moment';
import { getTop10AvgScore } from './cutoffDetail';
import { checkCutoffEventIfNeedFallbackToUpperServer, Cutoff } from '@/types/Cutoff';
import { drawT10CutoffSummary } from '@/view/t10CutoffSummary';
import { getTopTierHistory } from '@/types/TrackerTop';
import { fetchLatestPlayerProfiles } from '@/api/latestPlayerProfiles';
import { runWithRenderScope } from '@/image/renderScope';

type TopRateLimit = {
    min?: number,
    max?: number,
    minInclusive?: boolean,
    maxInclusive?: boolean
}

type PlayerRatingChange = {
    time: number,
    score: number
}

export type TopRateSourceKind = 'event' | 'monthly';

type TopRateDataSource = {
    isMonthly: boolean;
    server: Server;
    label: string;
    displayName: string;
    cutoff: CutoffEventTop | TrackerTop10;
    createInfoBlock: (topLeftText?: string) => Promise<Canvas | null>;
};

function createTopRateSource(targetId: number, mainServer: Server, sourceKind: TopRateSourceKind = 'event'): TopRateDataSource | string {
    if (sourceKind === 'monthly') {
        if (!isMonthlyRankingServer(mainServer)) {
            return `错误：${serverNameFullList[mainServer]} 暂不支持月榜前十查询`;
        }
        const monthlyRanking = new MonthlyRanking(targetId);
        if (!monthlyRanking.isExist) {
            return `错误：${serverNameFullList[mainServer]} 月榜 ${targetId} 不存在`;
        }
        const range = getMonthlyRankingTimeRange(mainServer, targetId);
        const startAt = range?.startAt ?? monthlyRanking.startAt[mainServer] ?? undefined;
        const endAt = range?.endAt ?? monthlyRanking.endAt[mainServer] ?? undefined;
        if (startAt == null || endAt == null) {
            return `错误：${serverNameFullList[mainServer]} 月榜 ${targetId} 时间无效`;
        }
        const displayName = getMonthlyRankingDisplayName(mainServer, targetId);
        const cutoff = new TrackerTop10({
            eventId: targetId,
            server: mainServer,
            type: 'monthly',
            startAt,
            endAt,
        });
        return {
            isMonthly: true,
            server: mainServer,
            label: '月榜',
            displayName,
            cutoff,
            createInfoBlock: (topLeftText?: string) =>
                drawMonthlyRankingDatablock(monthlyRanking, [mainServer], topLeftText).catch(error => {
                    logger('drawMonthlyRankingDatablock error:', error);
                    return null;
                }),
        };
    }
    const server = checkCutoffEventIfNeedFallbackToUpperServer(targetId, mainServer);
    const cutoff = new CutoffEventTop(targetId, server);
    return {
        isMonthly: false,
        server,
        label: '活动',
        displayName: `活动 ${targetId}`,
        cutoff,
        createInfoBlock: (topLeftText?: string) =>
            drawEventDatablock(new Event(targetId), [server], topLeftText).catch(error => {
                logger('drawEventDatablock error:', error);
                return null;
            }),
    };
}

export async function drawTopRateScatter(eventId: number, playerId: number, tier: number, maxCount: number | undefined, mainServer: Server, compress: boolean, day?: number, limit?: TopRateLimit, range?: TopRateTimeWindow, sourceKind: TopRateSourceKind = 'event'): Promise<Array<Buffer | string>> {
    const src = createTopRateSource(eventId, mainServer, sourceKind);
    if (typeof src === 'string') return [src];
    mainServer = src.server;
    const serverName = serverNameFullList[mainServer];
    const cutoff = src.cutoff;
    if (!cutoff.isExist || !Number.isFinite(cutoff.startAt) || !Number.isFinite(cutoff.endAt) || cutoff.status === 'not_start') {
        return [`错误：${serverName} ${src.displayName} 不存在或尚未开始`];
    }
    await cutoff.initFull();
    if (!cutoff.isExist) {
        return [`错误：${serverName} ${src.displayName} 前十数据不足`];
    }

    const ranking = cutoff.getLatestRanking();
    const selectedId = tier ? ranking[tier - 1]?.uid : Number(playerId);
    if (!selectedId) {
        return [`${serverName} ${src.displayName} 的最新前十榜单中没有该排名`];
    }

    const rating = cutoff.getPlayerSnapshotTimeline(selectedId, 'desc', true)
        .filter(({ time }) => Number.isFinite(time));
    if (!rating.some(({ value }) => Number.isFinite(value) && value >= 0)) {
        return [`玩家 ${selectedId} 在${serverName}${src.displayName}中没有前十记录`];
    }
    const dayRange = day ? getEventDayRange(cutoff.startAt, mainServer, day) : undefined;
    const begin = Math.max(normalizeTimestamp(cutoff.startAt), dayRange?.begin ?? -Infinity, range?.from ?? -Infinity);
    const eventEnd = normalizeTimestamp(cutoff.endAt);
    const availableEnd = cutoff.status === 'ended' ? eventEnd : Math.min(eventEnd, rating[0].time);
    const end = Math.min(availableEnd, dayRange?.end ?? Infinity, range?.to ?? Infinity);
    if (begin >= end) {
        return ['所选范围内没有可绘制的分数变动记录'];
    }

    const gaps = rating.slice(1).map((point, index) => rating[index].time - point.time)
        .filter(gap => gap > 0).sort((a, b) => a - b);
    // A gap spanning more than one typical sampling interval cannot establish a single increment.
    const maxSampleGap = gaps.length ? gaps[Math.floor(gaps.length / 2)] * 1.8 : Infinity;
    const changes = getPlayerRatingChanges(rating, begin, end, limit, maxSampleGap)
        .filter(({ time, score }) => Number.isFinite(time) && Number.isFinite(score))
        .slice(0, maxCount).reverse();
    if (!changes.length) {
        return ['所选范围内没有可绘制的分数变动记录'];
    }

    const points = changes.map(({ time, score }) => ({ x: time, y: score }));
    const title = await drawTitle(src.isMonthly ? '月榜散点图' : '查散点图', `${serverName} ${src.displayName}`);
    const index = ranking.findIndex(user => user.uid == selectedId);
    const playerName = cutoff.getUserNameById(selectedId) || selectedId.toString();
    const heading = index >= 0 ? `T${index + 1} ${playerName}` : playerName;
    const chart = drawCutoffScatterChart(points, mainServer, { begin, end });
    const formatTime = (time: number) => getDateByServerTimezone(time, mainServer).toISOString().slice(0, 16).replace('T', ' ');
    const chartNote = drawList({
        text: `${formatTime(begin)} 至 ${formatTime(end)}（服务器时间）\n散点表示连续前十记录间的分数差，横轴取两次记录的中间时刻。`,
        textSize: 20,
        color: GUIDE_THEME.muted,
        leftPadding: 16,
    });
    const statistics = drawScatterStatistics(points.map(point => point.y), day);
    const [block, eventInfo] = await Promise.all([
        drawDatablock({ list: [chart, chartNote, statistics], topLeftText: heading }),
        src.createInfoBlock(src.isMonthly ? '月榜信息' : '活动信息'),
    ]);
    const imageList = eventInfo ? [title, block, eventInfo] : [title, block];
    return [await outputFinalBuffer({ imageList, compress })];
}

function drawScatterStatistics(scores: number[], day?: number): Canvas {
    const sorted = [...scores].sort((a, b) => a - b);
    const count = sorted.length;
    const average = sorted.reduce((sum, score) => sum + score, 0) / count;
    const variance = sorted.reduce((sum, score) => sum + (score - average) ** 2, 0) / count;
    const median = (sorted[Math.floor((count - 1) / 2)] + sorted[Math.floor(count / 2)]) / 2;
    const formatPt = (score: number) => `${Math.round(score)} Pt`;
    const metrics = [
        ['变动次数', `${count.toLocaleString('zh-CN')} 次`],
        ['平均分差', formatPt(average)],
        ['标准差', formatPt(Math.sqrt(variance))],
        ['最小分差', formatPt(sorted[0])],
        ['中位分差', formatPt(median)],
        ['最大分差', formatPt(sorted[count - 1])],
    ];

    const canvas = new Canvas(800, 216);
    const ctx = canvas.getContext('2d');
    ctx.textBaseline = 'middle';
    ctx.fillStyle = GUIDE_THEME.text;
    setFontStyle(ctx, 27, 'old');
    const heading = day ? `图中散点统计 · 活动第 ${day} 天` : '图中散点统计';
    drawGuideSingleLineText(ctx, heading, 16, 24, 768);

    for (const [index, [label, value]] of metrics.entries()) {
        const x = 16 + (index % 3) * 260;
        const y = 48 + Math.floor(index / 3) * 88;
        roundedRectPath(ctx, x, y, 248, 80, GUIDE_THEME.cardRadius);
        ctx.fillStyle = GUIDE_THEME.surfaceTint;
        ctx.fill();
        ctx.fillStyle = GUIDE_THEME.muted;
        setFontStyle(ctx, 20, 'old');
        drawGuideSingleLineText(ctx, label, x + 18, y + 23, 212);
        ctx.fillStyle = GUIDE_THEME.text;
        setFontStyle(ctx, 30, 'old');
        drawGuideSingleLineText(ctx, value, x + 18, y + 54, 212);
    }
    return canvas;
}

export interface CutoffEventTopOptions {
    memorial?: boolean;
    latestPlayerData?: boolean;
}

type EventTopRanking = readonly { uid: number, point: number }[];

export async function drawCutoffEventTop(
    eventId: number,
    mainServer: Server,
    compress: boolean,
    options: CutoffEventTopOptions = {},
): Promise<Array<Buffer | string>> {
    return runWithRenderScope(async () => {
        mainServer = checkCutoffEventIfNeedFallbackToUpperServer(eventId, mainServer);
        const cutoffEventTop = new CutoffEventTop(eventId, mainServer);
        await cutoffEventTop.initFull(0);
        if (!cutoffEventTop.isExist) {
            return [`错误: ${serverNameFullList[mainServer]} 活动不存在或数据不足`];
        }

        const { cutoffs, latestRanking } = cutoffEventTop.getTopTierHistory(10);
        const latestCutoff = cutoffs.at(-1);
        if (!latestCutoff) {
            return [`错误: ${serverNameFullList[mainServer]} ${eventId} 前十数据不足`];
        }

        const event = new Event(eventId);
        const t10Cutoff = new Cutoff(eventId, mainServer, 10, {
            startAt: cutoffEventTop.startAt,
            endAt: cutoffEventTop.endAt,
            eventType: event.eventType,
            dataSourceName: cutoffEventTop.dataSourceName,
        });

        const summary = t10Cutoff
            .initFull({ cutoffs, dataSourceName: cutoffEventTop.dataSourceName })
            .then(() => drawT10CutoffSummary(t10Cutoff));
        const eventBlock = drawEventDatablock(event, [mainServer]).catch(err => {
            logger('drawEventDatablock error:', err);
            return null;
        });
        const [titleImage, summaryItems, eventBlockImage, [rows, chartImage], tipsImage] = await Promise.all([
            drawTitle('档线', `${serverNameFullList[mainServer]} 10档线`),
            summary,
            eventBlock,
            drawCutoffEventTopPlayers(cutoffEventTop, latestRanking, normalizeTimestamp(latestCutoff.time), options),
            options.memorial ? undefined : drawCutoffEventTopTips(event, cutoffEventTop, latestRanking),
        ]);

        const list = [...summaryItems, line, ...rows.filter(Boolean), new Canvas(800, 50), chartImage];
        const listImage = await drawDatablock({ list });
        const imageList = [titleImage, eventBlockImage, listImage, tipsImage].filter(Boolean);
        return [await outputFinalBuffer({ imageList, useEasyBG: true, compress: options.memorial ? false : compress })];
    });
}

async function drawCutoffEventTopPlayers(
    cutoff: CutoffEventTop,
    ranking: EventTopRanking,
    latestTime: number,
    { memorial, latestPlayerData }: CutoffEventTopOptions,
) {
    const finalists = new Set(ranking.map(({ uid }) => uid));
    const profiles = latestPlayerData ? await fetchLatestPlayerProfiles(cutoff.server, [...finalists]) : undefined;
    const names = profiles && new Map(ranking.map(({ uid }, i) => [uid, profiles.get(uid)?.name || `T${i + 1}`]));
    const endLag = latestTime - cutoff.endAt;
    const chartData = {
        startAt: cutoff.startAt,
        endAt: memorial && endLag > 0 && endLag <= 1000 ? latestTime : cutoff.endAt,
        getChartData: cutoff.getChartData.bind(cutoff),
        getUserNameById: (uid: number) => (names ? names.get(uid) : cutoff.getUserNameById(uid)) ?? `#${uid}`,
    };

    let excludedPlayerIds: Set<number> | undefined;
    if (memorial) {
        excludedPlayerIds = new Set();
        for (const uid of cutoff.getTrackedUids()) {
            if (!finalists.has(uid)) excludedPlayerIds.add(uid);
        }
    }

    const rows = ranking.map(({ uid, point }, i) => {
        const profile = profiles?.get(uid);
        const player = profiles ? profile : cutoff.getUserByUid(uid);
        return drawPlayerRankingInList(
            {
                ...player,
                uid,
                name: player?.name ?? (profiles && !profile ? '最新资料暂不可用' : undefined),
                degrees: player?.degrees ?? [],
                currentPt: point,
                ranking: i + 1,
            },
            i % 2 === 0 ? 'white' : '#f1f1f1',
            cutoff.server,
            undefined,
            undefined,
            memorial ? undefined : cutoff,
            profiles ? { hideUserId: profile?.publishUserId !== true } : undefined,
        );
    });

    return Promise.all([
        Promise.all(rows),
        drawCutoffEventTopChart(chartData, false, cutoff.server, undefined, undefined, undefined, excludedPlayerIds),
    ]);
}

async function drawCutoffEventTopTips(event: Event, cutoff: CutoffEventTop, ranking: EventTopRanking): Promise<Canvas> {
    const avgScore = await getTop10AvgScore(event, cutoff.server, null, cutoff);
    const t1 = ranking[0];
    const t10 = ranking[9];
    const t1Fire = estimateFireFromPlayerRating(cutoff.getPlayerSnapshotTimeline(t1.uid, 'asc', true), t1.point, event.eventType);
    const t10Fire = estimateFireFromPlayerRating(cutoff.getPlayerSnapshotTimeline(t10.uid, 'asc', true), t10.point, event.eventType);
    return drawTips({ text: formatTop10FireTips(avgScore, t1Fire, t10Fire) });
}

export async function drawTopRateDetail(eventId: number, playerId: number, tier: number, maxCount: number, mainServer: Server, compress: boolean, day?: number, limit?: TopRateLimit, sourceKind: TopRateSourceKind = 'event'): Promise<Array<Buffer | string>> {
    const src = createTopRateSource(eventId, mainServer, sourceKind);
    if (typeof src === 'string') return [src];
    mainServer = src.server;
    if (playerId == 1 || playerId == 0 || tier == 0) return drawTopRateSpeedRank(eventId, playerId, tier, maxCount, mainServer, compress, undefined, undefined, sourceKind);
    if (!src.isMonthly && playerId == 3) return drawTopRateSleep(eventId, 1007987242, tier, maxCount, mainServer, compress);
    if (!src.isMonthly && playerId == 4) return drawTopRateChanged(eventId, 1004512554, tier, maxCount, mainServer, compress);
    if (!maxCount) {
        maxCount = 20
    }
    if (maxCount > 400) return [`错误: 查岗次数过多，请适当缩减查岗的次数。次数过多会占用大量Bot硬件资源且图片可能会无法被正常送出。如需查T10时速表请回复${src.isMonthly ? 'm查岗' : '查岗'} 0`];
    const cutoffEventTop = src.cutoff;
    await cutoffEventTop.initFull(0);
    if (!cutoffEventTop.isExist) {
        return [`错误: ${serverNameFullList[mainServer]} ${src.displayName}不存在或数据不足`];
    }

    var all = [];
    let selectedTotalPt: number | undefined;
    const widthMax = 1000, line: Canvas = drawDottedLine({
        width: widthMax,
        height: 30,
        startX: 5,
        startY: 15,
        endX: widthMax - 5,
        endY: 15,
        radius: 2,
        gap: 10,
        color: "#a8a8a8"
    })
    all.push(await drawTitle(src.isMonthly ? '月榜查岗' : '查岗', src.isMonthly ? `${serverNameFullList[mainServer]} ${src.displayName}` : `${serverNameFullList[mainServer]}`));
    {
        const list: Array<Image | Canvas> = [];
        //名片
        var userInRankings = cutoffEventTop.getLatestRanking();
        var drawPlayerRankingInListPromise1 = []
        for (let i = 0; i < userInRankings.length; i++) {
            if (playerId && userInRankings[i].uid != playerId || tier && tier != i + 1) {
                continue
            }
            playerId = userInRankings[i].uid
            selectedTotalPt = userInRankings[i].point
            var user = cutoffEventTop.getUserByUid(playerId);
            drawPlayerRankingInListPromise1.push(drawPlayerRankingInList(user, 'white', mainServer, widthMax))
        }
        var drawPlayerRankingInListResult1 = await Promise.all(drawPlayerRankingInListPromise1)
        for (var r of drawPlayerRankingInListResult1) {
            if (r != undefined) {
                list.push(r);
            }
        }

        if (list.length > 0) {
            all.push(await drawDatablock({ list, maxWidth: widthMax }))
        }
        else
            return [`玩家当前不在${serverNameFullList[mainServer]}: ${src.displayName}前十名里`]
    }
    const eventType = src.isMonthly ? 'monthly' : (new Event(eventId).eventType ?? mainAPI['events']?.[eventId]?.eventType);
    const playerRating = cutoffEventTop.getPlayerSnapshotTimeline(playerId, 'desc', false)
    const hasLimit = limit != undefined && (limit.min != undefined || limit.max != undefined)
    const changeRange = day && day > 0 ? getEventDayRange(cutoffEventTop.startAt, mainServer, day) : undefined
    const changeBegin = changeRange?.begin
    const changeEnd = changeRange?.end
    const fireEstimate = !src.isMonthly && !hasLimit && selectedTotalPt !== undefined
        ? estimateFireFromPlayerRating(
            playerRating,
            selectedTotalPt,
            eventType,
            changeRange
                ? {
                    range: changeRange,
                    initialFireDeduction: day === 1 ? 12 : 0,
                    useBaselineZero: day === 1,
                }
                : undefined,
        )
        : undefined
    const playerRatingChanges = getPlayerRatingChanges(playerRating, changeBegin, changeEnd, limit)
    const filterTips = []
    if (day && day > 0) {
        filterTips.push(`第${day}天`)
    }
    if (limit?.min != undefined) {
        filterTips.push(`变动${limit.minInclusive ? '>=' : '>'}${limit.min}`)
    }
    if (limit?.max != undefined) {
        filterTips.push(`变动${limit.maxInclusive ? '<=' : '<'}${limit.max}`)
    }
    const filterTipsText = filterTips.length > 0 ? `${filterTips.join('，')}` : '无'
    //最近maxCount次分数变化
    {
        const list = [], imageList = []
        let count = 0
        if (!maxCount) {
            maxCount = 20
        }
        list.push(drawListMerge([await drawList({ key: '时间' }), await drawList({ key: '分数' }), await drawList({ key: '时间' }), await drawList({ key: '分数' })], widthMax))
        const halfLine: Canvas = drawDottedLine({
            width: widthMax / 2,
            height: 30,
            startX: 15,
            startY: 15,
            endX: widthMax / 2 - 15,
            endY: 15,
            radius: 2,
            gap: 10,
            color: "#a8a8a8"
        })
        for (const change of playerRatingChanges) {
            if (count == maxCount) {
                break
            }
            count += 1
            const mid = new Date(change.time)
            const timeChangeImage = drawListMerge([await drawList({ text: `${mid.toTimeString().slice(0, 8)}`}), await drawList({ text: `${change.score}`})], widthMax / 2)
            const ctx = timeChangeImage.getContext('2d')
            ctx.font = "18px old,Microsoft Yahei"
            ctx.fillText(`${mid.getMonth()+1}.${mid.getDate()}`, 45, 13)
            imageList.push(timeChangeImage)
            // list.push(line)
        }
        if (count == 0) {
            list.push(await drawList( {text: '数据不足'} ))
        }
        else {
            imageList.reverse()
            const leftImage = [], rightImage = []
            for (let i = 0; i < count + 1 >> 1; i += 1) {
                leftImage.push(imageList[i])
                leftImage.push(halfLine)
            }
            leftImage.pop()
            for (let i = count + 1 >> 1; i < count; i += 1) {
                rightImage.push(imageList[i])
                rightImage.push(halfLine)
            }
            if (count % 2 == 0)
                rightImage.pop()
            list.push(drawListMerge([stackImage(leftImage), stackImage(rightImage)], widthMax))
        }
        all.push(await drawDatablock({ list, topLeftText: `最近${maxCount}次分数变化`}))
    }
    if (!src.isMonthly && !hasLimit && mainAPI['events']?.[eventId]?.eventType === 'challenge') {
        const estimate = estimateChallengePoints(playerRating.map(({ time, value }) => ({
            time: normalizeTimestamp(time),
            value,
        })));
        if (estimate) {
            const rows = [
                ['估算协力次数', estimate.coopCount],
                ['估算协力获得的CP', estimate.earnedCp],
                ['把均Pt(协力/CP)', `${estimate.averageCoopPt} / ${estimate.averageClearPt}`],
                ['把均Pt(近50把)', `${estimate.recentAverageCoopPt} / ${estimate.recentAverageClearPt}`],
                ['估算清CP次数', estimate.clearCount],
                ['估算现有CP', estimate.remainingCp ?? '数据不足'],
                ['可归类分数占比', `${estimate.classifiedPercent}%`],
            ];
            const list = [];
            for (const [key, value] of rows) {
                if (list.length) list.push(line);
                list.push(drawListMerge([await drawList({ text: key.toString() }), await drawList({ text: value.toString() })]));
            }
            all.push(await drawDatablock({ list, topLeftText: 'CP估算 (Beta)' }));
        }
    }
    //近期统计数据
    const timeList = [1, 3, 12, 24]
    {
        const list = [], now = Date.now()
        const statWidths = [400, 220, 220, 160]
        list.push(drawListMerge([await drawList({ key: '时间', maxWidth: statWidths[0] }), await drawList({ key: '变动次数', maxWidth: statWidths[1] }), await drawList({ key: '平均间隔', maxWidth: statWidths[2] }), await drawList({ key: '平均分数', maxWidth: statWidths[3] })], widthMax, false, "top", statWidths))
        for (const a of timeList) {
            const begin = changeBegin ?? now - a * 60 * 60 * 1000
            const end = changeEnd ?? now
            const st = new Date(begin), ed = new Date(end)
            const timeImage = await drawList({ text: `${st.toTimeString().slice(0, 8)}~${ed.toTimeString().slice(0, 8)}`})
            const offset = Math.floor((end / 1000 / 60 - st.getTimezoneOffset()) / 24 / 60) - Math.floor((begin / 1000 / 60 - st.getTimezoneOffset()) / 24 / 60)
            // console.log(st.getTimezoneOffset())
            if (offset > 0) {
                const ctx = timeImage.getContext('2d')
                ctx.font = "18px old,Microsoft Yahei"
                ctx.fillText(`-${offset}`, 30, 13)
            }
            const rangeChanges = playerRatingChanges.filter(change => change.time >= begin && change.time < end)
            const count = rangeChanges.length
            const sumScore = rangeChanges.reduce((sum, change) => sum + change.score, 0)
            const timestamps = rangeChanges.map(change => change.time)
            const averageTime = getAverageTime(timestamps)
            list.push(drawListMerge([timeImage, await drawList({ text: `${count}` }), await drawList({ text: timestamps.length <= 1 ? '-' : `${(new Date(averageTime)).toTimeString().slice(3, 8)}` }), await drawList({ text: count == 0 ? '-' : `${Math.floor(sumScore / count)}` })], widthMax, false, "top", statWidths))
            list.push(line)
            if (changeBegin != undefined && changeEnd != undefined) {
                break
            }
        }
        list.pop()
        if (fireEstimate) {
            list.push(line)
            list.push(drawListMerge([
                await drawList({ key: day && day > 0 ? `第${day}天推测耗火` : '推测耗火', text: `约 ${fireEstimate.estimatedFire} 火`, maxWidth: widthMax / 2 }),
                await drawList({ key: '参考均增', text: `${fireEstimate.averageIncrementPt} Pt`, maxWidth: widthMax / 2 }),
            ], widthMax))
        }
        all.push(await drawDatablock({ list, topLeftText: `近期统计数据`}))
    }
    const detailInfoBlock = await src.createInfoBlock();
    if (detailInfoBlock) all.push(detailInfoBlock);
    all.push(await drawTips({ text: '筛选条件：' + filterTipsText }))
    // list.push(new Canvas(800, 50))

    // //折线图
    // list.push(await drawCutoffEventTopChart(cutoffEventTop, false, mainServer))

    // var listImage = drawDatablock({ list });
    // all.push(listImage);

    var buffer = await outputFinalBuffer({ imageList: all, useEasyBG: true, compress: compress, })

    return [buffer];
}

export async function drawTopRateSpeedRank(eventId: number, playerId: number, tier: number, maxCount: number, mainServer: Server, compress: boolean, apiData?: object, range?: TopRateTimeWindow, sourceKind: TopRateSourceKind = 'event'): Promise<Array<Buffer | string>> {
    return runWithRenderScope(async () => {
        if (range) return drawTopRateSpeedRankInWindow(eventId, mainServer, compress, range, sourceKind);
        const src = createTopRateSource(eventId, mainServer, sourceKind);
        if (typeof src === 'string') return [src];
        mainServer = src.server;
        var cutoffEventTop = src.cutoff;
        if (!src.isMonthly && playerId < 1) {    // 如果不等于114514就返回缓存。缓存每隔5分钟刷新一次
            if (TopRateSpeed) return TopRateSpeed   // 如果缓存不存在就走正常获取流程
        }
        let subTimeTips = src.isMonthly
            ? `月榜·${playerId == 2 ? '上个时段统计' : '即刻统计'}`
            : (playerId == 2 ? '上个时段统计' : '即刻统计');
        const drawEventDatablockPromise = src.createInfoBlock();
        await cutoffEventTop.initFull(0);
        if (!cutoffEventTop.isExist || !cutoffEventTop.points?.length) return [`该${src.label}的前十榜单数据不足`];

        const points = cutoffEventTop.points.map(point => ({ ...point, time: normalizeTimestamp(point.time) }));
        const summary = summarizeTopRateSpeedHour(points);
        if (!summary) return ['至少需要两次前十榜单记录'];
        const sortUidList = summary.rows.map(row => row.uid);

        // 判断是否在同一房间内（使用 Map 按时间分组，将 O(T*N + T*U^2) 降为 O(N)）
        let possibleAtSameRoom = []
        try {
            const pureData = points.filter(({ time }) => time >= summary.from && time <= summary.last);
            const byTime = new Map<number, Map<number, number>>();
            for (const pd of pureData) {
                let group = byTime.get(pd.time);
                if (!group) {
                    group = new Map<number, number>();
                    byTime.set(pd.time, group);
                }
                group.set(pd.uid, pd.value);
            }
            const timeList = Array.from(byTime.keys());
            const valueChangeData: number[][] = [];
            for (let t = 0; t < timeList.length; t++) {
                const tempData1 = byTime.get(timeList[t]);
                const tempData2 = t + 1 < timeList.length ? byTime.get(timeList[t + 1]) : undefined;
                const valueChangeUid: number[] = [];
                if (tempData1 && tempData2) {
                    for (const [uid, val1] of tempData1) {
                        const val2 = tempData2.get(uid);
                        if (val2 !== undefined && val1 !== val2) {
                            valueChangeUid.push(uid);
                        }
                    }
                }
                valueChangeData.push(valueChangeUid);
            }
            possibleAtSameRoom = inferPossibleRoomsByScoreChange(valueChangeData, sortUidList)
        }
        catch {
            // ignore room inference errors
        }
        const columns: [string, number][] = [
            ['排名', 200], ['UID', 300], ['昵称', 420], [playerId == 2 ? '统计时分数' : '分数', 275],
            ['上下分差', 250], ['1小时内分差', 300], ['速度排名', 300], ['分数变动次数', 300],
            ['把均PT', 200], ['前空白', 200], ['尾空白', 200], ['猜房间', 200],
        ];
        const rows = summary.rows.map((row, index) => {
            const rating = getRatingByPlayer(points, row.uid);
            const { leadingMinutes, trailingMinutes } = getTopRateBlankMinutes(rating, summary.from, summary.last);
            return [
                index + 1, row.uid, cutoffEventTop.getUserNameById(row.uid) || String(row.uid), row.score, row.gap,
                row.gain ?? '--', row.gain == null ? '--' : 1 + summary.rows.filter(candidate => candidate.gain != null && candidate.gain > row.gain).length,
                row.changeCount ?? '--', row.averageGain ?? '--',
                `${leadingMinutes ?? '--'}min`, `${trailingMinutes ?? '--'}min`,
                getPossibleRoom(possibleAtSameRoom, row.uid),
            ];
        });
        const timeTips = `统计时段：${changeTimefomant(summary.from, undefined, true)} - ${changeTimefomant(summary.last, undefined, true)}`;
        return drawTopRateSpeedReport(mainServer, subTimeTips, columns, rows,
            `${timeTips}\n次数按相邻榜单的增分统计，缺榜或分数回调时显示 --。\n仅在T10用户一直保持在一个房间，猜房间数据才具有可信度`, drawEventDatablockPromise, compress);
    });
}

function getTopRateBlankMinutes(rating: { time: number; value: number }[], start: number, end: number) {
    let firstChange: number | undefined;
    let lastChange: number | undefined;
    for (let i = 0; i + 1 < rating.length; i++) {
        const { time, value } = rating[i];
        if (time > end) continue;
        if (time < start) break;
        const previous = rating[i + 1].value;
        if (value < 0 || previous < 0 || value === previous) continue;

        firstChange = time;
        lastChange ??= time;
    }
    return {
        leadingMinutes: firstChange === undefined ? undefined : Math.floor((firstChange - start) / 60_000),
        trailingMinutes: lastChange === undefined ? undefined : Math.round((lastChange - end) / 60_000),
    };
}

async function drawTopRateSpeedRankInWindow(eventId: number, server: Server, compress: boolean, range: TopRateTimeWindow, sourceKind: TopRateSourceKind = 'event'): Promise<Array<Buffer | string>> {
    const src = createTopRateSource(eventId, server, sourceKind);
    if (typeof src === 'string') return [src];
    server = src.server;
    const cutoff = src.cutoff;
    if (!cutoff.isExist || cutoff.status === 'not_start' || !Number.isFinite(cutoff.startAt) || !Number.isFinite(cutoff.endAt)) {
        return [`错误：${serverNameFullList[server]} ${src.displayName} 不存在或尚未开始`];
    }
    await cutoff.initFull();
    if (!cutoff.isExist) return [`该${src.label}的前十榜单数据不足`];

    const from = Math.max(range.from ?? cutoff.startAt, cutoff.startAt);
    const to = Math.min(range.to ?? cutoff.endAt + 1, cutoff.endAt + 1);
    const points = cutoff.points.map(point => ({ ...point, time: normalizeTimestamp(point.time) }));
    const summary = summarizeTopRateSpeedWindow(points, from, to);
    if (!summary) return ['所选时段内至少需要两次前十榜单记录'];

    const columns: [string, number][] = [
        ['排名', 200], ['UID', 300], ['昵称', 420], ['时段末分数', 275], ['上下分差', 250],
        ['时段增量', 275], ['每小时PT', 275], ['速度排名', 230], ['变动次数', 235],
        ['次均PT', 235], ['前空白', 200], ['尾空白', 200],
    ];
    const rows = summary.rows.map((row, index) => [
        index + 1, row.uid, cutoff.getUserNameById(row.uid) || String(row.uid), row.score, row.gap,
        row.gain ?? '--', row.hourlyGain ?? '--', row.gain == null ? '--' : 1 + summary.rows.filter(candidate => candidate.gain != null && candidate.gain > row.gain).length,
        row.changeCount ?? '--', row.averageGain ?? '--',
        row.changeCount === 0 ? '未变动' : row.leadingMinutes == null ? '--' : `${row.leadingMinutes}min`,
        row.changeCount === 0 ? '未变动' : row.trailingMinutes == null ? '--' : `${row.trailingMinutes}min`,
    ]);
    const formatTime = (time: number) => getDateByServerTimezone(time, server).toISOString().slice(0, 19).replace('T', ' ');
    const timeTips = `采样时段：${formatTime(summary.first)} 至 ${formatTime(summary.last)}（服务器时间）\n排名取时段末榜单，变动按相邻记录计算，-- 表示记录不完整或分数回调。`;
    const eventInfo = src.createInfoBlock();
    return drawTopRateSpeedReport(server, src.isMonthly ? '月榜·时段统计' : '时段统计', columns, rows, timeTips, eventInfo, compress);
}

function placeTipsBesideEvent(event: Canvas, tips: Canvas, visualGap = 56): Canvas {
    // Both drawDatablock and drawTips carry 50px outer horizontal margins.
    const tipsCanvasX = event.width - 100 + visualGap;
    const tipsY = 12;
    const width = Math.max(event.width, tipsCanvasX + tips.width);
    const height = Math.max(event.height, tipsY + tips.height);
    const canvas = new Canvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(event, 0, 0);
    inheritSurfaceDecorations(canvas, event, 0, 0);
    ctx.drawImage(tips, tipsCanvasX, tipsY);
    return canvas;
}

async function drawTopRateSpeedReport(server: Server, subtitle: string, columns: [string, number][], rows: Array<Array<string | number>>, timeTips: string, eventInfo: Promise<Canvas | null>, compress: boolean): Promise<Buffer[]> {
    const width = columns.reduce((sum, [, columnWidth]) => sum + columnWidth, 0);
    const drawRow = (cells: Array<string | number>) => drawListMergeMin(cells.map((cell, index) => drawList({ key: String(cell), maxWidth: columns[index][1] })));
    const FullLine: Canvas = drawDottedLine({
        width,
        height: 30,
        startX: 15,
        startY: 15,
        endX: width,
        endY: 15,
        radius: 2,
        gap: 10,
        color: "#a8a8a8"
    });
    const list = [drawRow(columns.map(([name]) => name)), FullLine, ...rows.flatMap(row => [drawRow(row), FullLine])];
    const [title, table, event] = await Promise.all([
        drawTitle('T10时速排名', `${serverNameFullList[server]} ${subtitle}`),
        drawDatablock({ list }),
        eventInfo,
    ]);
    const visualGap = 56;
    const tipsMaxWidth = event ? Math.max(360, table.width - event.width - visualGap) : Math.max(360, table.width - 100);
    const tips = await drawTips({ text: timeTips, maxWidth: tipsMaxWidth });
    const footer = event ? placeTipsBesideEvent(event, tips, visualGap) : tips;
    return [await outputFinalBuffer({ imageList: [title, table, footer], compress })];
}

export async function drawTopRateSleep(eventId: number, playerId: number, tier: number, maxCount: number, mainServer: Server, compress: boolean, apiData?: object, sourceKind: TopRateSourceKind = 'event', sleepMinutes?: number): Promise<Array<Buffer | string>> {
    const parsedSleep = parseTopRateSleepMinutes(sleepMinutes);
    if (parsedSleep.ok === false) {
        return [parsedSleep.error];
    }
    const sleepThresholdMs = parsedSleep.minutes * 60 * 1000;
    const sleepThresholdText = formatSleepDuration(sleepThresholdMs);

    const src = createTopRateSource(eventId, mainServer, sourceKind);
    if (typeof src === 'string') return [src];
    mainServer = src.server;
    var cutoffEventTop = src.cutoff;

    const drawEventDatablockPromise = src.createInfoBlock();
    await cutoffEventTop.initFull(0);
    if (!cutoffEventTop.isExist) {
        return [`错误: ${serverNameFullList[mainServer]} ${src.displayName}不存在或数据不足`];
    }

    const userInRankings = cutoffEventTop.getLatestRanking();
    if (!playerId) {
        const rankedPlayer = userInRankings[tier - 1];
        if (!rankedPlayer) {
            return [`玩家当前不在${serverNameFullList[mainServer]}: ${src.displayName}前十名里`];
        }
        playerId = rankedPlayer.uid;
    }

    const timeColumnWidth = 540;
    const durationColumnWidth = 310;
    const widthMax = timeColumnWidth + timeColumnWidth + durationColumnWidth;

    const playerRating = cutoffEventTop.getPlayerSnapshotTimeline(playerId, 'asc', true);
    if (playerRating.length < 3) return ['数据唔够Bot统计喔'];
    const sleepSummary = analyzeTopRateSleep(playerRating, {
        startAt: cutoffEventTop.startAt,
        endAt: cutoffEventTop.endAt,
        breakTimeMs: sleepThresholdMs,
    });
    if (sleepSummary.validPointCount < 3) return ['数据唔够Bot统计喔'];
    if (sleepSummary.intervals.length > MAX_TOP_RATE_SLEEP_ROWS) {
        return [`错误: 停摆记录过多（共 ${sleepSummary.intervals.length} 条），请适当调大睡眠时间阈值`];
    }

    var all = [];
    all.push(await drawTitle(src.isMonthly ? '月榜查停摆' : '查停摆', src.isMonthly ? `${serverNameFullList[mainServer]} ${src.displayName}` : `${serverNameFullList[mainServer]}`));
    {
        const list: Array<Image | Canvas> = [];
        // 名片
        var drawPlayerRankingInListPromise1 = []
        for (let i = 0; i < userInRankings.length; i++) {
            if (playerId && userInRankings[i].uid != playerId || tier && tier != i + 1) {
                continue
            }
            playerId = userInRankings[i].uid
            var user = cutoffEventTop.getUserByUid(playerId);
            drawPlayerRankingInListPromise1.push(drawPlayerRankingInList(user, 'white', mainServer, widthMax))
        }
        var drawPlayerRankingInListResult1 = await Promise.all(drawPlayerRankingInListPromise1)
        for (var r of drawPlayerRankingInListResult1) {
            if (r != undefined) {
                list.push(r);
            }
        }

        if (list.length > 0) {
            all.push(await drawDatablock({ list, maxWidth: 400 + 400 + 200 + 200 + 250 }))
        }
        else {
            return [`玩家当前不在${serverNameFullList[mainServer]}: ${src.displayName}前十名里`]
        }
    }

    const drawCutoffEventTopChartPromise = drawCutoffEventTopChart(cutoffEventTop, false, mainServer, playerId, widthMax, 900).catch(err => {
        logger('drawCutoffEventTopChart error:', err);
        return null;
    });
    var list = [], imageList = [];

    const FullLine2: Canvas = drawDottedLine({
        width: widthMax,
        height: 30,
        startX: 15,
        startY: 15,
        endX: widthMax - 15,
        endY: 15,
        radius: 2,
        gap: 10,
        color: "#a8a8a8"
    });

    list.push(drawListMergeMin([
        drawList({ key: '开始时间', maxWidth: timeColumnWidth }),
        drawList({ key: '结束时间', maxWidth: timeColumnWidth }),
        drawList({ key: '停摆时长', maxWidth: durationColumnWidth }),
    ]));
    list.push(FullLine2);

    if (sleepSummary.intervals.length === 0) {
        imageList.push(drawList({ text: `暂无超过 ${sleepThresholdText} 的停摆记录`, maxWidth: widthMax }));
        imageList.push(FullLine2);
    } else {
        for (const interval of sleepSummary.intervals) {
            imageList.push(drawListMergeMin([
                drawList({ key: `${changeTimefomant(interval.start, undefined, true)}`, maxWidth: timeColumnWidth }),
                drawList({ key: `${changeTimefomant(interval.end, undefined, true)}`, maxWidth: timeColumnWidth }),
                drawList({ key: formatSleepDuration(interval.durationMs), maxWidth: durationColumnWidth }),
            ]));
            imageList.push(FullLine2);
        }
    }
    list.push(...imageList);
    list.push(drawListMerge([
        drawList({
            key: '合计睡眠时间',
            text: formatSleepDuration(sleepSummary.totalSleepMs),
            maxWidth: widthMax / 2,
        }),
        drawList({
            key: '平均每天睡眠时间',
            text: sleepSummary.averageDailySleepMs != null
                ? formatSleepDuration(sleepSummary.averageDailySleepMs)
                : '数据不足',
            maxWidth: widthMax / 2,
        }),
    ], widthMax, true));
    list.push(FullLine2);

    const chartImage = await drawCutoffEventTopChartPromise;
    if (chartImage) {
        list.push(chartImage);
    }
    all.push(await drawDatablock({ list, topLeftText: `停摆统计（阈值 ${sleepThresholdText}）` }));
    const eventDatablock = await drawEventDatablockPromise;
    if (eventDatablock) {
        all.push(eventDatablock);
    }

    var buffer = await outputFinalBuffer({ imageList: all, useEasyBG: true, compress: compress });
    return [buffer];
}

export async function drawTopRateChanged(eventId: number, playerId: number, tier: number, maxCount: number, mainServer: Server, compress: boolean, apiData?: object, sourceKind: TopRateSourceKind = 'event'): Promise<Array<Buffer | string>> {
    const src = createTopRateSource(eventId, mainServer, sourceKind);
    if (typeof src === 'string') return [src];
    mainServer = src.server;
    var cutoffEventTop = src.cutoff;

    const drawEventDatablockPromise = src.createInfoBlock();
    await cutoffEventTop.initFull(0);
    if (!cutoffEventTop.isExist) {
        return [`错误: ${serverNameFullList[mainServer]} ${src.displayName}不存在或数据不足`];
    }
    if (playerId == undefined) {
        var userInRankings = cutoffEventTop.getLatestRanking();
        if (!userInRankings[tier - 1]) {
            return [`玩家当前不在${serverNameFullList[mainServer]}: ${src.displayName}前十名里`];
        }
        playerId = userInRankings[tier - 1].uid
    }
    //console.log(playerId)
    var all = [];
    var breakTime = 1500000 // 如果间隔相差15min则认定为休息
    const playerRating = cutoffEventTop.getPlayerSnapshotTimeline(playerId, 'desc', false) // 按照最近到最远排名
    var changeTimeSt = [];
    var changeTimeEd = [];
    var changeTimeTotalPts = [];    // 总Pts
    var changeTimeCounts = [];  // 把均Pt
    var allCount = 0

/*
1. PlayRating中途会有-1的存在，先将-1的处理完毕
2. 从高到低排Pt
3. 重复的要特殊标记
*/
    var fixPlayerRating = []
    var oldValue = 0;
    var oldTime =0;
    for(var i = playerRating.length-1;i>0;i--){   //从尾倒回头,[i-1]永远要比[i]分数高,反向读取进fixPlayerRating
        if (playerRating[i].value == -1) {
        if(fixPlayerRating.length>0) fixPlayerRating[fixPlayerRating.length-1].isContinuous =false
        continue}
        var isContinuousStatus = false
        
        if(playerRating[i].value == oldValue) {
         if (playerRating[i-1].time-playerRating[i].time > breakTime) fixPlayerRating[fixPlayerRating.length-1].isContinuous =false
        continue
        }
        if(playerRating[i].value == playerRating[i-1].value)  isContinuousStatus = true
        oldValue = playerRating[i].value
        fixPlayerRating.push({time:playerRating[i].time,value:playerRating[i].value,isContinuous:isContinuousStatus,part:0})
    }
    // 这样处理完毕后，fixPlayerRating中就不会存在相同的value，以及value为-1的参数
    // 接下来开始处理fixPlayerRating，此时fixPlayerRating已经是从低到高排序了
    var tempSt = 0
    var tempEt = 0
    var isProcessing = false// 判定当前是新段还是旧段处理中
    var totalCount = 0
    var totalPts = 0
    var partIndex =0
    for(var i  = 1;i<fixPlayerRating.length;i++){

        if (fixPlayerRating[i].time-fixPlayerRating[i-1].time>=breakTime ){
            partIndex++
        }

        fixPlayerRating[i].part = partIndex
    }
    var partIndexRuntime = -1
    var  statusOKIndex = 2
    for(var i = 1;i<fixPlayerRating.length;i++){
        if(fixPlayerRating[i].time - fixPlayerRating[i-1] < breakTime) {    // 寻昭可以开始计算的Index
            statusOKIndex = i
            break
        }
    }
    
    for(var i  = statusOKIndex;i<fixPlayerRating.length;i++){ // 从第四个开始，因为第一个通常不准。
        if (partIndexRuntime == -1){    // 初始状态，初始化
            totalCount++
            tempSt =fixPlayerRating[i].time
            tempEt =fixPlayerRating[i].time
            //allCount++
            totalPts +=(fixPlayerRating[i].value - fixPlayerRating[i-1].value)
            partIndexRuntime=fixPlayerRating[i].part
            continue
         }
        if (fixPlayerRating[i].part>partIndexRuntime){//结束了上一轮但是由于上一轮没有统计分数，因此在这里统计
            allCount++
            //totalCount++
            //totalPts +=fixPlayerRating[i].value - fixPlayerRating[i-1].value
            if (tempSt == tempEt) tempSt -=(2*1000*60)
            changeTimeSt.push(tempSt)
            changeTimeEd.push(tempEt)
            changeTimeCounts.push(totalCount)
            changeTimeTotalPts.push(totalPts)
            totalCount=0
            tempEt=0
            tempSt=fixPlayerRating[i].time
            totalPts=0
            partIndexRuntime =fixPlayerRating[i].part   // 标记最新的Part
         }


        if (fixPlayerRating[i].part==partIndexRuntime){ 
            if (fixPlayerRating[i-1].isContinuous && fixPlayerRating[i-1].part!=partIndexRuntime){ // 如果上一个part跟这个part不一样，即新分段，如果是连续的 
                totalCount++
                tempEt =fixPlayerRating[i].time
                totalPts +=fixPlayerRating[i].value - fixPlayerRating[i-1].value    // 这里要注意，
            }
            if (fixPlayerRating[i-1].part==partIndexRuntime){   // 如果是连续的一段
                totalCount++
                tempEt =fixPlayerRating[i].time
                totalPts +=fixPlayerRating[i].value - fixPlayerRating[i-1].value    // 这里要注意，
            }
            tempEt =fixPlayerRating[i].time
            //如果上一段不标记连续，则是新的开始，跳过
         }
         if (i == fixPlayerRating.length-1){//处理最后一个分数
            allCount++
            if (tempSt == tempEt) tempSt -=(2*1000*60)
            changeTimeSt.push(tempSt)
            changeTimeEd.push(tempEt)
            changeTimeCounts.push(totalCount)
            changeTimeTotalPts.push(totalPts)
         }
    }
    var all = [];
    const timeColumnWidth = 560
    var widthMax = timeColumnWidth+timeColumnWidth+200+200+250
    all.push(await drawTitle(src.isMonthly ? '月榜查变动' : '查变动', src.isMonthly ? `${serverNameFullList[mainServer]} ${src.displayName}` : `${serverNameFullList[mainServer]}`));
    {
        const list: Array<Image | Canvas> = [];
        // var event = new Event(eventId);
        // all.push(await drawEventDatablock(event, [mainServer]));
        //名片
        var userInRankings = cutoffEventTop.getLatestRanking();
        var drawPlayerRankingInListPromise1 = []
        for (let i = 0; i < userInRankings.length; i++) {
            if (playerId && userInRankings[i].uid != playerId || tier && tier != i + 1) {
                continue
            }
            playerId = userInRankings[i].uid
            var user = cutoffEventTop.getUserByUid(playerId);
            drawPlayerRankingInListPromise1.push(drawPlayerRankingInList(user, 'white', mainServer,widthMax))
            /*
            var playerRankingImage = await drawPlayerRankingInList(user, 'white', mainServer);

            if (playerRankingImage != undefined) {
                list.push(resizeImage({ image: playerRankingImage, widthMax }));
            }
            */
        }
        var drawPlayerRankingInListResult1 = await Promise.all(drawPlayerRankingInListPromise1)
        for(var r of drawPlayerRankingInListResult1){
            if (r != undefined) {
              list.push(r);
            }
        }

        if (list.length > 0) {
            all.push(await drawDatablock({ list, maxWidth: 400+400+200+200+250 }))
        }
        else 
            return [`玩家当前不在${serverNameFullList[mainServer]}: 活动${eventId}前十名里`]
    }
    var list = [], imageList = []
    
    const drawCutoffEventTopChartPromise = drawCutoffEventTopChart(cutoffEventTop, false, mainServer,playerId,widthMax,900).catch(err => {
        logger('drawCutoffEventTopChart error:', err);
        return null;
    });
    //下面部分是ai生成的
// 分割线

const FullLine2: Canvas = drawDottedLine({
    width: widthMax,
    height: 30,
    startX: 15,
    startY: 15,
    endX: widthMax,
    endY: 15,
    radius: 2,
    gap: 10,
    color: "#a8a8a8"
})

list.push(drawListMergeMin([
    await drawList({ key: '开始时间', maxWidth: timeColumnWidth }),
    await drawList({ key: '结束时间', maxWidth: timeColumnWidth }),
    await drawList({ key: '变动次数', maxWidth: 200 }),
    await drawList({ key: '把均Pt', maxWidth: 200 }),
    await drawList({ key: '总变动Pt', maxWidth: 250 }),
]))
list.push(FullLine2)
// 数据行
var totalTimes = 0
for(let h = 0;h<allCount;h++){
    totalTimes +=(changeTimeEd[h] - changeTimeSt[h])
}
for (let j = allCount> 100? allCount -100 : 0; j < allCount; j++) {    // 人工注：只允许查后10

    // 把均Pt = 总变化Pt / 次数（避免除 0）
    const avgPt = changeTimeCounts[j] > 0 
        ? Math.floor(changeTimeTotalPts[j] / changeTimeCounts[j])
        : "0"
    imageList.push(drawListMergeMin([
        await drawList({ key: `${changeTimefomant(changeTimeSt[j], undefined, true)}`, maxWidth: timeColumnWidth }),
        await drawList({ key: `${changeTimefomant(changeTimeEd[j], undefined, true)}`, maxWidth: timeColumnWidth }),
        await drawList({ key: `${changeTimeCounts[j]}`, maxWidth: 200 }),
        await drawList({ key: `${avgPt}`, maxWidth: 200 }),
        await drawList({ key: `${changeTimeTotalPts[j]}`, maxWidth: 250 }),
    ]))

    imageList.push(FullLine2)
}
list.push(...imageList)
var eventNowTimestamp = Math.max(1, Date.now() - cutoffEventTop.startAt)
var avgPerDayTimesPresent = totalTimes / eventNowTimestamp

var avePerDayTimes = Math.floor(86400000 * avgPerDayTimesPresent)
//console.log(eventNowTimestamp,avgPerDayTimesPresent,avePerDayTimes)

list.push(await drawList({ key: `有效数据内总计：${changeTimePeriodFormat(Math.max(0, totalTimes), totalTimes < 60_000)} | 平均每天：${changeTimePeriodFormat(Math.max(0, avePerDayTimes), avePerDayTimes < 60_000)}`, maxWidth: 1250 }))
list.push(await drawCutoffEventTopChartPromise)
all.push(await drawDatablock({ list}))
    const changedEventInfo = await drawEventDatablockPromise;
    if (changedEventInfo) all.push(changedEventInfo);
    /*
    for(var j = 0;j<allCount;j++){
        console.log(`${changeTimeSt[j]} - ${changeTimeEd[j]}  ${changeTimeCounts[j]}  ${changeTimeTotalPts[j]}`)
    }
    */
    var buffer = await outputFinalBuffer({ imageList: all, useEasyBG: true, compress: compress, })
    return [buffer]
}

export function getRatingByPlayer(points: Array<{
    time:number,
    uid:number,
    value:number
}>, playerId: number) {
    const map = new Map<number, number>();
    for (const info of points) {
        if (!map.has(info.time)) {
            map.set(info.time, -1);
        }
        if (info.uid == playerId) {
            map.set(info.time, info.value);
        }
    }
    const timestamps = Array.from(map.keys()).sort((a, b) => b - a);
    return timestamps.map((t) => ({
        time: t,
        value: map.get(t)!,
    }));
}

export function getAverageTime(timestamps: Array<number>) {
    let res = 0
    for (let i = 0; i < timestamps.length >> 1; i += 1)
        res += timestamps[i]
    for (let i = timestamps.length + 1 >> 1; i < timestamps.length; i += 1)
        res -= timestamps[i]
    return res / (timestamps.length >> 1) / (timestamps.length + 1 >> 1)
}

function getPossibleRoom (data,uid){
    //return '无数据'
    if (!data) return '猜不透'
    try{
        for(let i = 0;i<data.length;i++){
            if (data[i].includes(uid)) return '房间' + String.fromCharCode(65 +i)
        }
        return '猜不透'
    }
    catch{
        return '猜不透'
    }

}

export function labelEventTopRooms(valueChangeData: number[][], uidSort: number[]): string[] {
    let rooms: number[][] = []
    try {
        const inferred = inferPossibleRoomsByScoreChange(valueChangeData, uidSort)
        if (Array.isArray(inferred)) rooms = inferred
    } catch (error) {
        logger('labelEventTopRooms error:', error)
    }
    return uidSort.map(uid => getPossibleRoom(rooms, uid))
}

export function compareSameDataArray(arr1,arr2){       // 判断两个数组是否包含相同的数据
    if (arr1.length != arr2.length) return false
    var tempArr = []
    for (let i = 0;i<arr1.length;i++){
        if (!tempArr.includes(arr1[i])){
            tempArr.push(arr1[i])
            var count1 = 0  // 判断相同元素
            var count2 = 0
            for(var i1 of arr1){
                if (i1 === arr1[i] || isNaN(i1))  count1 ++
            }
            for (var j1 of arr2){
                if (j1 === arr1[i] || isNaN(j1))  count2 ++
            }
            if (count1 != count2)
                return false
        }
    }
    return true
}
// 猜房间
// 首先取出要猜UID（参数UID）出现变动时，跟着一起变的用户
// 然后对于整个小时数据而言，出现总数量相同，且变动数量相同的用户，则可以百分百确认时同一个房间的
// 对于变动稍有出入的用户来说，允许设置一定的偏移去应对可能出现的掉线等情况从而无法记录。
const EVENT_TOP_ROOM_SIZE = 5;

function inferSureRoomsByScoreChange(valueChangeData: number[][],uid: number,dupUid: number[] = []){
    // 首先，将当前uid发生变动的提取出来
    var currentUidChange = []   // 这个array的length就是代表当前uid总变动次数
    for(let uidArray of valueChangeData){
        if (uidArray.includes(uid) && uidArray.length < 11) currentUidChange.push(uidArray)
    }
    var tempUidList = []    // 临时uidList，用于标记与当前查询uid分数一起变动的其他uid列表
    var tempUidListAppearCount = [] // 临时uidList中的uid在pointData中出现的总次数
    var tempUidListAppearCountInCurrentUidChange = [] // 临时uidList中的uid在currentUidChange中出现的总次数

    for(let uidArray of currentUidChange){  // 标记所有一同更改过的uid
        for(let uid2 of uidArray){
            if (!tempUidList.includes(uid2))tempUidList.push(uid2)
        }
    }
    for(let i =0;i<tempUidList.length;i++){ // 遍历tempUidList，将出现次数增加进入tempUidListAppearCount
        let appearCount = 0
        for(let uidArray of valueChangeData){
            if (uidArray.includes(tempUidList[i])) {
                appearCount++
            }
        }
        tempUidListAppearCount.push(appearCount)
    }
    for(let i =0;i<tempUidList.length;i++){ // 遍历currentUidChange，将出现次数增加进入tempUidListAppearCount
        let appearCount = 0
        for(let uidArray of currentUidChange){
            if (uidArray.includes(tempUidList[i])) {
                appearCount++
            }
        }
        tempUidListAppearCountInCurrentUidChange.push(appearCount)
    }
    var sureAtSameRoom = [] // 完全确认是在同一个房间的
    // 先把最有可能时同一个房间的uid加起来
    for(let i = 0;i<tempUidList.length;i++){    // 严格模式下。优先添加
        // 参数UID与待查UID占整个时段的变动次数，取大
        var largeCountInTotal = (tempUidListAppearCount[i] > currentUidChange.length)?tempUidListAppearCount[i]:currentUidChange.length
        // 参数UID与待查UID占整个时段的变动次数，取小
        var smallCountInTotal = (tempUidListAppearCount[i] > currentUidChange.length)?currentUidChange.length:tempUidListAppearCount[i]
        // 参数UID与待查UID占与 参数UID 一起变动 的变动次数，取大
        var largeCountInPart = (tempUidListAppearCountInCurrentUidChange[i] < currentUidChange.length)?currentUidChange.length:tempUidListAppearCountInCurrentUidChange[i]
        // 参数UID与待查UID占与 参数UID 一起变动 的变动次数，取小
        var smallCountInPart = (tempUidListAppearCountInCurrentUidChange[i] > currentUidChange.length)?currentUidChange.length:tempUidListAppearCountInCurrentUidChange[i]
        if (largeCountInTotal == smallCountInTotal && largeCountInPart == smallCountInPart && sureAtSameRoom.length < EVENT_TOP_ROOM_SIZE && !dupUid.includes(tempUidList[i])){
            sureAtSameRoom.push(tempUidList[i])     // 确认是在一个房间的
        }
    }
    return sureAtSameRoom
}

function inferPossibleRoomsByScoreChange(valueChangeData: number[][] = [],uidSort?: number[]){
    //console.log('test')
    //console.log(valueChangeData)
    var finalResultOut = []
    var uidTotalList: number[] = []
    var dupUid = []
    var totalChangeCount = 0    // 总变动次数，是否启用严格模式。处于严格模式下，只允许绝对确认
    
    const strictCount = 305
    const sameRoomRatioConfidence = 0.86  // 同房倍率
    const sameRoomRule2RatioConfidence = 0.87
    const sameRoomRatioToTotalConfidence = 0.76  // 同房 / 总出现次数 > 0.76
    const minTogetherCount = 10    // 最小同房数量
    for(let t of valueChangeData){
        if (!uidSort){
            for(let t1 of t){
                if (!uidTotalList.includes(t1)) uidTotalList.push(t1)
            }
        }
        totalChangeCount += t.length
    }
    //console.log(totalChangeCount)
    const strictMode = totalChangeCount>=strictCount ?true:false
    // 为了在后来的结算中排除这些已经高度绑定的结果
    var sureMap = new Map<number, number[]>()  // uid对应的其他绝对同房uid
    var sureAtSameRoomUidList: number[] = []
    var sureAtSameRoomUidListFirst: number[] = []
    var roomAnchorUids: number[] = []
    if (uidSort) uidTotalList = uidSort
    for(let uid of uidTotalList){
        if (sureAtSameRoomUidList.includes(uid)) continue   // 性能优化
        var sureSameUidList = inferSureRoomsByScoreChange(valueChangeData,uid)
        if (sureSameUidList.length > 0 && !roomAnchorUids.includes(uid)) {
            roomAnchorUids.push(uid)
        }
        if (sureSameUidList.length > 1){
            for(let sureSameUid of sureSameUidList){
                if (!sureAtSameRoomUidList.includes(sureSameUid)){
                    sureAtSameRoomUidList.push(sureSameUid)
                }
                sureMap.set(sureSameUid, sureSameUidList)
                if (!sureAtSameRoomUidListFirst.includes(uid))  sureAtSameRoomUidListFirst.push(uid)   // 吧同房的第一个uid push进去
            }
        }
    }
    const fuzzyAssigned = new Map<number, { room: number[]; members: number[]; ratio: number; miss: number }>()
    const canReclaim = (candidate: number, ratio: number, miss: number, roomLeft: number): boolean => {
        const prev = fuzzyAssigned.get(candidate)
        if (!prev) return false
        return prev.members.length <= roomLeft && ratio > prev.ratio && miss < prev.miss
    }
    for(let utl = 0;utl<uidTotalList.length;utl++){
        if (dupUid.includes(uidTotalList[utl])) continue  // 掩耳盗铃，但是确实可以避免一些问题
        var finalResultIn = []
        var uid = uidTotalList[utl]
        //if (uid == 0) uid = 1000522880
        // 首先，将当前uid发生变动的提取出来
        var currentUidChange = []   // 这个array的length就是代表当前uid总变动次数
        for(let uidArray of valueChangeData){
            if (uidArray.includes(uid) && uidArray.length < 11) currentUidChange.push(uidArray)
        }
        var tempUidList = []    // 临时uidList，用于标记与当前查询uid分数一起变动的其他uid列表
        var tempUidListAppearCount = [] // 临时uidList中的uid在pointData中出现的总次数
        var tempUidListAppearCountInCurrentUidChange = [] // 临时uidList中的uid在currentUidChange中出现的总次数

        for(let uidArray of currentUidChange){  // 标记所有一同更改过的uid
            for(let uid2 of uidArray){
                if (!tempUidList.includes(uid2))tempUidList.push(uid2)
            }
        }
        for(let i =0;i<tempUidList.length;i++){ // 遍历tempUidList，将出现次数增加进入tempUidListAppearCount
            let appearCount = 0
            for(let uidArray of valueChangeData){
                if (uidArray.includes(tempUidList[i])) {
                    appearCount++
                }
            }
            tempUidListAppearCount.push(appearCount)
        }
        for(let i =0;i<tempUidList.length;i++){ // 遍历currentUidChange，将出现次数增加进入tempUidListAppearCount
            let appearCount = 0
            for(let uidArray of currentUidChange){
                if (uidArray.includes(tempUidList[i])) {
                    appearCount++
                }
            }
            tempUidListAppearCountInCurrentUidChange.push(appearCount)
        }
        var sureAtSameRoom = inferSureRoomsByScoreChange(valueChangeData,uid,dupUid) // 完全确认是在同一个房间的
        console.log(utl,sureAtSameRoom)
        var possibleAtSameRoom = [] // 可能在同一个房间的Uid
        var possibleAtSameRoomRatio = [] // 可能在同一个房间的可能概率
        let possibleAtSameRoomTemp = []
        let possibleAtSameRoomRatioTemp = []
        const roomLeft = EVENT_TOP_ROOM_SIZE - sureAtSameRoom.length
        const qualifiedCandidates = new Map<number, { rule: 1 | 2; members: number[]; ratio: number; miss: number }>()
        const matchedInfo = new Map<number, { ratio: number; miss: number }>()
        const eligibleMembers = new Set<number>(sureAtSameRoom)
        if (!strictMode && roomLeft > 0) {
            for (let i = 0; i < tempUidList.length; i++) {
                const candidate = tempUidList[i]
                const candidateChanges = tempUidListAppearCount[i]
                const together = tempUidListAppearCountInCurrentUidChange[i]
                if (together < minTogetherCount || sureAtSameRoom.includes(candidate)) continue
                const large = Math.max(candidateChanges, currentUidChange.length)
                const ratio = together / large
                const miss = large - together
                if (dupUid.includes(candidate) && !canReclaim(candidate, ratio, miss, roomLeft)) continue

                let rule: 1 | 2
                if (ratio > sameRoomRatioConfidence) {
                    rule = 1
                } else if (candidateChanges < currentUidChange.length && together / candidateChanges > sameRoomRule2RatioConfidence) {
                    rule = 2
                } else {
                    continue
                }

                const prev = fuzzyAssigned.get(candidate)
                const rawMembers = sureMap.get(candidate) ?? (prev ? prev.members : [candidate])
                const members = rawMembers.filter(member => !dupUid.includes(member) || prev?.members.includes(member))
                if (members.length === 0 || members.length > roomLeft) continue
                qualifiedCandidates.set(candidate, { rule, members, ratio, miss })
                for (const member of members) eligibleMembers.add(member)
            }
        }
        // Only compare alternatives when the eligible players cannot all fit in this room.
        const hasOverflow = eligibleMembers.size > EVENT_TOP_ROOM_SIZE
        const hasBetterRoomForCandidate = (candidateUid: number, candidateMembers: number[], ratioValue: number, missCount: number): boolean => {
            for (let m = 0; m < roomAnchorUids.length; m++) {
                const otherAnchor = roomAnchorUids[m]
                if (otherAnchor == uid || otherAnchor == candidateUid || dupUid.includes(otherAnchor) || sureAtSameRoom.includes(otherAnchor)) continue
                const otherMembers = (sureMap.get(otherAnchor) ?? [otherAnchor]).filter(member => !dupUid.includes(member))
                if (otherMembers.length === 0 || otherMembers.includes(candidateUid) || otherMembers.length + candidateMembers.length > EVENT_TOP_ROOM_SIZE) continue
                if (qualifiedCandidates.has(otherAnchor) && sureAtSameRoom.length + candidateMembers.length + otherMembers.length <= EVENT_TOP_ROOM_SIZE) continue
                if (findIndexOfArray(uidTotalList, otherAnchor) <= utl && findIndexOfArray(uidTotalList, candidateUid) <= utl) continue
                let candidateChanges = 0
                let otherChanges = 0
                let togetherWithOther = 0
                for (const uidArray of valueChangeData) {
                    if (uidArray.length >= 11) continue
                    const hasCandidate = uidArray.includes(candidateUid)
                    const hasOther = uidArray.includes(otherAnchor)
                    if (hasCandidate) candidateChanges++
                    if (hasOther) otherChanges++
                    if (hasCandidate && hasOther) togetherWithOther++
                }
                if (togetherWithOther < minTogetherCount) continue
                const largeWithOther = Math.max(candidateChanges, otherChanges)
                const qualifiesWithOther = (togetherWithOther / largeWithOther) > sameRoomRatioConfidence ||
                    (candidateChanges !== otherChanges && (togetherWithOther / Math.min(candidateChanges, otherChanges)) > sameRoomRule2RatioConfidence)
                const ratioWithOther = togetherWithOther / largeWithOther
                const missWithOther = largeWithOther - togetherWithOther
                if (qualifiesWithOther && ratioWithOther > ratioValue && missWithOther < missCount) {
                    console.log(`候选更优同房跳过: 当前${uid} 候选${candidateUid} 存在更优锚点${otherAnchor} 比例：${ratioWithOther} > ${ratioValue} 漏拍：${missWithOther} < ${missCount}`)
                    return true
                }
            }
            return false
        }
        let skipCompare = false
        for(let i = 0;i<tempUidList.length;i++){
            // 26.9.23： 如果sureAtSameRoomUidList.includes，则表示主动跳过同房的列表，导致同房会单独另起一个房间
            //if (sureAtSameRoomUidList.includes(tempUidList[i]))continue

            if (sureAtSameRoom.includes(tempUidList[i]))continue
            //if (sureAtSameRoom.length>=5)break
            if (strictMode)break
            // 参数UID与待查UID占整个时段的变动次数，取大
            let largeCountInTotal = (tempUidListAppearCount[i] > currentUidChange.length)?tempUidListAppearCount[i]:currentUidChange.length
            // 参数UID与待查UID一起变动的次数
            let smallCountInPart = (tempUidListAppearCountInCurrentUidChange[i] > currentUidChange.length)?currentUidChange.length:tempUidListAppearCountInCurrentUidChange[i]
            // 2026-08-31: 从绝对同房中寻找是否有更好的同房列表。例如跟当前跟同房A 同房B都符合条件，但是同房B的条件更加符合，因此跳过。
            // 比例更高还不够：漏拍次数相同只是各漏了不同的一拍。只有锚点漏拍更少，才算另一间更紧的房。
            const candidate = qualifiedCandidates.get(tempUidList[i])
            if (smallCountInPart>= minTogetherCount && (candidate || !dupUid.includes(tempUidList[i]))){     // 最小同房次数且 UID 未分组（或可回退重分配）
                if (candidate?.rule === 1) {

                    let ratioValue = smallCountInPart /largeCountInTotal    // 记录当前的可能度
                    let findGreaterResult = false
                    for (let m = 0; hasOverflow && m < sureAtSameRoomUidListFirst.length; m++) {
                        let index = findIndexOfArray(tempUidList,sureAtSameRoomUidListFirst[m])
                        if (tempUidList[index] == uid ||tempUidList[index]==tempUidList[i] ) continue // 重复uid不判断
                        if (index == -1) continue
                        const otherMembers = (sureMap.get(tempUidList[index]) ?? [tempUidList[index]]).filter(member => !dupUid.includes(member))
                        if (otherMembers.length === 0 || sureAtSameRoom.length + candidate.members.length + otherMembers.length <= EVENT_TOP_ROOM_SIZE) continue
                        let largeCountInTotalNew = (tempUidListAppearCount[index] > currentUidChange.length)?tempUidListAppearCount[index]:currentUidChange.length
                        let smallCountInPartNew = (tempUidListAppearCountInCurrentUidChange[index] > currentUidChange.length)?currentUidChange.length:tempUidListAppearCountInCurrentUidChange[index]
                        let ratioValueOfSameRoomUid = smallCountInPartNew / largeCountInTotalNew
                        let missCount = largeCountInTotal - smallCountInPart
                        let missCountNew = largeCountInTotalNew - smallCountInPartNew
                        if (ratioValueOfSameRoomUid > ratioValue && missCountNew < missCount){
                            console.log(`G1: 判定同房 ${uid} 总出现次数：${currentUidChange.length}  ${tempUidList[i]} 总出现次数：${tempUidListAppearCount[i]} 同时变动次数：${tempUidListAppearCountInCurrentUidChange[i]} 最小同房/最大变动次数：${smallCountInPart /largeCountInTotal} > ${sameRoomRatioConfidence} 漏拍：${missCount}`)
                            console.log(`G1: 更好的结果 - 判定同房 ${uid} 总出现次数：${currentUidChange.length}  ${tempUidList[index]} 总出现次数：${tempUidListAppearCount[index]} 同时变动次数：${tempUidListAppearCountInCurrentUidChange[index]} 最小同房/最大变动次数：${smallCountInPartNew / largeCountInTotalNew} > ${sameRoomRatioConfidence} 漏拍：${missCountNew}`)
                            findGreaterResult = true
                            break
                        }
                    }
                    if (!findGreaterResult) {
                        findGreaterResult = hasBetterRoomForCandidate(tempUidList[i], candidate.members, ratioValue, largeCountInTotal - smallCountInPart)
                    }
                    if (!findGreaterResult){
                        const matchedRatio = smallCountInPart / largeCountInTotal
                        for (const sml of candidate.members){
                            if (possibleAtSameRoomTemp.includes(sml) || sureAtSameRoom.includes(sml)) continue
                            possibleAtSameRoomTemp.push(sml)
                            possibleAtSameRoomRatioTemp.push(matchedRatio)
                            matchedInfo.set(sml, { ratio: candidate.ratio, miss: candidate.miss })
                        }

                        console.log(`G1: 判定同房 ${uid} 总出现次数：${currentUidChange.length}  ${tempUidList[i]} 总出现次数：${tempUidListAppearCount[i]} 同时变动次数：${tempUidListAppearCountInCurrentUidChange[i]} 最小同房/最大变动次数：${smallCountInPart /largeCountInTotal} > ${sameRoomRatioConfidence} / 规则1`)
                    }
                    if (findGreaterResult) continue
                }
                else if (candidate?.rule === 2) {
                    // 用候选玩家的变动次数作分母，容许中途加入房间等情况。
                    let ratioValue = smallCountInPart /largeCountInTotal    // 记录当前的可能度
                    let findGreaterResult = false // 是否找到更好的结果
                    for (let m = 0; hasOverflow && m < sureAtSameRoomUidListFirst.length; m++) {
                        let index = findIndexOfArray(tempUidList,sureAtSameRoomUidListFirst[m])
                        if (index == -1) continue
                        if (tempUidList[index] == uid ||tempUidList[index]==tempUidList[i]) continue // 重复uid不判断
                        const otherMembers = (sureMap.get(tempUidList[index]) ?? [tempUidList[index]]).filter(member => !dupUid.includes(member))
                        if (otherMembers.length === 0 || sureAtSameRoom.length + candidate.members.length + otherMembers.length <= EVENT_TOP_ROOM_SIZE) continue
                        if (tempUidListAppearCount[index] < currentUidChange.length && currentUidChange.length >= tempUidListAppearCountInCurrentUidChange[index]){
                            let largeCountInTotalNew = (tempUidListAppearCount[index] > currentUidChange.length)?tempUidListAppearCount[index]:currentUidChange.length
                            let smallCountInPartNew = (tempUidListAppearCountInCurrentUidChange[index] > currentUidChange.length)?currentUidChange.length:tempUidListAppearCountInCurrentUidChange[index]
                            let missCount = largeCountInTotal - smallCountInPart
                            let missCountNew = largeCountInTotalNew - smallCountInPartNew
                            if ((smallCountInPartNew / largeCountInTotalNew) > ratioValue && missCountNew < missCount){
                                findGreaterResult = true
                                console.log(`G2: 判定同房 ${uid} 总出现次数：${currentUidChange.length}  ${tempUidList[i]} 总出现次数：${tempUidListAppearCount[i]} 同时变动次数：${tempUidListAppearCountInCurrentUidChange[i]} 待查UID同时变动 / 待查UID总变动：${tempUidListAppearCountInCurrentUidChange[i] / tempUidListAppearCount[i]} > ${sameRoomRule2RatioConfidence} 漏拍：${missCount}`)
                                console.log(`G2: 更好的结果 - 判定同房 ${uid} 总出现次数：${currentUidChange.length}  ${tempUidList[index]} 总出现次数：${tempUidListAppearCount[index]} 同时变动次数：${smallCountInPartNew} 同时变动 / 最大变动次数：${smallCountInPartNew / largeCountInTotalNew} 漏拍：${missCountNew}`)
                                break
                            }
                        }
                    }
                    if (!findGreaterResult) {
                        findGreaterResult = hasBetterRoomForCandidate(tempUidList[i], candidate.members, ratioValue, largeCountInTotal - smallCountInPart)
                    }
                    if (!findGreaterResult){
                        const matchedRatio = smallCountInPart / largeCountInTotal
                        for (const sml of candidate.members){
                            if (possibleAtSameRoomTemp.includes(sml) || sureAtSameRoom.includes(sml)) continue
                            possibleAtSameRoomTemp.push(sml)
                            possibleAtSameRoomRatioTemp.push(matchedRatio)
                            matchedInfo.set(sml, { ratio: candidate.ratio, miss: candidate.miss })
                        }
                        console.log(`G2: 判定同房 ${uid} 总出现次数：${currentUidChange.length}  ${tempUidList[i]} 总出现次数：${tempUidListAppearCount[i]} 同时变动次数：${tempUidListAppearCountInCurrentUidChange[i]} 待查UID同时变动 / 待查UID总变动：${tempUidListAppearCountInCurrentUidChange[i] / tempUidListAppearCount[i]} > ${sameRoomRule2RatioConfidence} / 规则2`)
                    }
                    if (findGreaterResult) continue
                }
                // 如果当前查询UID变动小于待查UID变动呢？
                else if(!dupUid.includes(tempUidList[i]) && roomLeft > possibleAtSameRoomTemp.length && currentUidChange.length >= tempUidListAppearCountInCurrentUidChange[i] && (tempUidListAppearCountInCurrentUidChange[i] /currentUidChange.length) > sameRoomRatioToTotalConfidence && tempUidListAppearCount[i] > currentUidChange.length){           // 如果最小同房次数 / 最大房间数量 > sameRoomRatioConfidence比例
                    // 房间已满 5 人就不再记规则3。满员后没有空位，也不能把当前房间整间推迟。
                    // 如果 当前查询UID的变动 大于等于 待查UID同时变动 且 （待查UID同时变动 / 当前查询总变动） >  sameRoomRatioToTotalConfidence(0.76)(10/13)
                    if(!skipCompare)skipCompare = true  // 让后面的流程来匹配
                    console.log(`数值偏少但可能同房 ${uid} 总出现次数：${currentUidChange.length}  ${tempUidList[i]} 总出现次数：${tempUidListAppearCount[i]} 同时变动次数：${tempUidListAppearCountInCurrentUidChange[i]} 待查UID同时变动 / 当前查询总变动：${tempUidListAppearCountInCurrentUidChange[i] /currentUidChange.length} > ${sameRoomRatioToTotalConfidence} / 规则3`)
                }else{
                    //console.log(`${uid}判定与${tempUidList[i]}不同房: ${uid} 总出现次数：${currentUidChange.length}  ${tempUidList[i]} 总出现次数：${tempUidListAppearCount[i]} 同时变动次数：${tempUidListAppearCountInCurrentUidChange[i]} 待查UID同时变动 / 当前查询总变动：${tempUidListAppearCountInCurrentUidChange[i] /currentUidChange.length} > ${sameRoomRatioToTotalConfidence}`)
                }
            }else{
                //console.log(`${uid}判定与${tempUidList[i]}不同房: ${uid} 总出现次数：${currentUidChange.length}  ${tempUidList[i]} 总出现次数：${tempUidListAppearCount[i]} 同时变动次数：${tempUidListAppearCountInCurrentUidChange[i]} 待查UID同时变动 / 当前查询总变动：${tempUidListAppearCountInCurrentUidChange[i] /currentUidChange.length} > ${sameRoomRatioToTotalConfidence}`)
            }
        }
        if (skipCompare == true && possibleAtSameRoomTemp.length <1) continue
        if (roomLeft > 0 && possibleAtSameRoomTemp.length >roomLeft){
            // 交换函数
            const swap = function (arr: number[],lNumber:number,rNumber:number){
                if(lNumber == rNumber) return
                let old = arr[lNumber]
                arr[lNumber] = arr[rNumber]
                arr[rNumber] = old
            }
            const qs = function(arr: number[], left, right){
            left = typeof left != 'number' ? 0 : left,
                right = typeof right != 'number' ? arr.length - 1 : right;
                if (left>=right) return 
                let pivot  = left
                let index = pivot+1
                for(let l = index ;l<=right;l++){
                    if (arr[l] > arr[pivot]) {
                        swap(arr, l, index);
                        swap(possibleAtSameRoomTemp,l,index)
                        index++;
                    }   
                }
                    // 此时index是所有小于pivot的值的总和+1
                    // pivot此时还在第一位，至于两数组中间
                    // 3214567 此时index是3（对应数组1）
                    //    1      2        3       4       5
                    // 3214567 3214567 3412567 3452167 3456127      …   3456721
                    //    1       1        2      3        4       
                    // 3跟1交换，即1234567
                swap(arr, pivot, index - 1)
                swap(possibleAtSameRoomTemp, pivot, index - 1)     
                qs(arr,left,index-2) // 12排序
                qs(arr,index,right)// 4567排序
            }
            qs(possibleAtSameRoomRatioTemp,0,possibleAtSameRoomRatioTemp.length-1)
            console.log('---------候选前----------')
            console.log(possibleAtSameRoomTemp)
            console.log(possibleAtSameRoomRatioTemp)
                //此时排序好了
            let gaps = (1-sameRoomRatioConfidence)/2.5
            possibleAtSameRoom.push(possibleAtSameRoomTemp[0])
            for(let i =0;i<possibleAtSameRoomTemp.length-1;i++){

                if (possibleAtSameRoom.length>=roomLeft) break
                let o =possibleAtSameRoomRatioTemp[i]
                let n =possibleAtSameRoomRatioTemp[i+1]
                if (o-n <gaps && i<=roomLeft){
                    possibleAtSameRoom.push(possibleAtSameRoomTemp[i+1])
                } //尝试从大于5个房间中再细分两到三个房间
                else{
                    break
                }
            }
            console.log('---------候选后----------')
            console.log(possibleAtSameRoom)
            console.log(possibleAtSameRoomRatioTemp)
            console.log('--------候选结束---------')
        }
        else if (roomLeft > 0){
            for(let d of possibleAtSameRoomTemp){
                possibleAtSameRoom.push(d)
            }
        }
        
        for(let f of sureAtSameRoom){
            if (finalResultIn.length < EVENT_TOP_ROOM_SIZE){
                finalResultIn.push(f)
                dupUid.push(f)
            }
        }
        for(let f of possibleAtSameRoom){
            if (finalResultIn.includes(f)) continue
            const prev = fuzzyAssigned.get(f)
            const group = sureMap.get(f) ?? (prev ? prev.members : [f])
            const activeGroup = group.filter(member => !dupUid.includes(member) || prev?.members.includes(member))
            if (activeGroup.length === 0 || finalResultIn.length + activeGroup.length > EVENT_TOP_ROOM_SIZE) continue
            const info = matchedInfo.get(f) ?? { ratio: 0, miss: Infinity }
            const entry = {
                room: finalResultIn,
                members: activeGroup,
                ratio: info.ratio,
                miss: info.miss,
            }
            for (const member of activeGroup) {
                const memberPrev = fuzzyAssigned.get(member)
                if (memberPrev) {
                    const prevIdx = memberPrev.room.indexOf(member)
                    if (prevIdx !== -1) memberPrev.room.splice(prevIdx, 1)
                } else if (!dupUid.includes(member)) {
                    dupUid.push(member)
                }
                finalResultIn.push(member)
                fuzzyAssigned.set(member, entry)
            }
        }
        if (finalResultIn.length != 0)finalResultOut.push(finalResultIn)
    }
    //console.log(finalResultOut)
    return finalResultOut.filter(room => room.length > 0)
}

function getPlayerRatingChanges(playerRating: Array<{
    time: number,
    value: number
}>, begin?: number, end?: number, limit?: TopRateLimit, maxSampleGap?: number): PlayerRatingChange[] {
    const result: PlayerRatingChange[] = []
    for (let i = 0; i + 1 < playerRating.length; i += 1) {
        if (playerRating[i].value == -1 || playerRating[i + 1].value == -1) {
            continue
        }
        if (playerRating[i].value == playerRating[i + 1].value) {
            continue
        }
        if (maxSampleGap !== undefined) {
            const sampleGap = playerRating[i].time - playerRating[i + 1].time;
            if (sampleGap <= 0 || sampleGap > maxSampleGap) continue;
        }
        const score = playerRating[i].value - playerRating[i + 1].value
        if (limit?.min != undefined && (limit.minInclusive ? score < limit.min : score <= limit.min)) {
            continue
        }
        if (limit?.max != undefined && (limit.maxInclusive ? score > limit.max : score >= limit.max)) {
            continue
        }
        const time = (playerRating[i + 1].time + playerRating[i].time) / 2
        if (begin != undefined && time < begin) {
            continue
        }
        if (end != undefined && time >= end) {
            continue
        }
        result.push({ time, score })
    }
    return result
}

function getEventDayRange(startAt: number, server: Server, day: number): { begin: number, end: number } {
    const offsetMs = getServerUtcOffset(server) * 60 * 60 * 1000
    const eventStartAtTime = normalizeTimestamp(startAt)
    const serverStartTime = eventStartAtTime + offsetMs
    const startDate = new Date(serverStartTime)

    const firstDayEndServerTime =
        serverStartTime +
        ((86400000 + 4 * 60 * 60 * 1000)
            - startDate.getUTCHours() * 60 * 60 * 1000
            - startDate.getUTCMinutes() * 60 * 1000
            - startDate.getUTCSeconds() * 1000
            - startDate.getUTCMilliseconds())

    const firstDayEndTime = firstDayEndServerTime - offsetMs
    if (day <= 1) {
        return {
            begin: eventStartAtTime,
            end: firstDayEndTime,
        }
    }
    return {
        begin: firstDayEndTime + (day - 2) * 86400000,
        end: firstDayEndTime + (day - 1) * 86400000,
    }
}
function findIndexOfArray(arr:any[],value):number{
    for(let e = 0;e<arr.length;e++){
        if (arr[e]== value){
            return e
        }
    }
    return -1
}
