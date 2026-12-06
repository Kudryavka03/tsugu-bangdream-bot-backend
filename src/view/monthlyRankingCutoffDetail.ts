import { Canvas, Image } from 'skia-canvas';
import { loadMonthlyCutoffsBatch } from '@/api/monthlyCutoffData';
import { drawCutoffChart } from '@/components/chart/cutoffChart';
import { drawDatablock } from '@/components/dataBlock';
import { drawMonthlyRankingDatablock } from '@/components/dataBlock/monthlyRanking';
import { drawDailyIncrementList, drawList, drawListMerge, line } from '@/components/list';
import { changeTimefomant, changeTimePeriodFormat } from '@/components/list/time';
import { drawTitle } from '@/components/title';
import { serverNameFullList, statusName } from '@/config';
import { outputFinalBuffer } from '@/image/output';
import { logger } from '@/logger';
import { isMonthlyRankingServer, isMonthlyRankingTier } from '@/types/monthlyRankingPeriod';
import { MonthlyRanking } from '@/types/MonthlyRanking';
import { Server } from '@/types/Server';
import { getPrevDifference } from '@/view/cutoffDetail';

export async function drawMonthlyRankingCutoffDetail(
    monthlyRankingId: number,
    tier: number,
    mainServer: Server,
    compress: boolean,
): Promise<Array<Buffer | string>> {
    if (!isMonthlyRankingServer(mainServer)) {
        return [`错误: ${serverNameFullList[mainServer]} 暂不支持月榜档线查询`];
    }
    if (!tier) {
        return ['请输入排名'];
    }
    if (!isMonthlyRankingTier(tier)) {
        return [`错误: ${serverNameFullList[mainServer]} 月榜不支持 ${tier} 档线`];
    }

    const monthlyRanking = new MonthlyRanking(monthlyRankingId);
    if (!monthlyRanking.isExist || monthlyRanking.startAt[mainServer] == null) {
        return [`错误: ${serverNameFullList[mainServer]} 月榜不存在`];
    }

    const [[cutoff], monthlyRankingBlock] = await Promise.all([
        loadMonthlyCutoffsBatch([{ monthlyRankingId, server: mainServer, tier }]),
        drawMonthlyRankingDatablock(monthlyRanking, [mainServer]).catch((err) => {
            logger('drawMonthlyRankingDatablock error:', err);
            return null;
        }),
    ]);

    if (!cutoff || cutoff.isExist === false || !cutoff.latestCutoff) {
        return [`错误: ${serverNameFullList[mainServer]} 月榜或档线不存在`];
    }

    const all: Array<Canvas | Image> = [];
    all.push(await drawTitle('预测线', `${serverNameFullList[mainServer]} 月榜 ${cutoff.tier}档线`));
    if (monthlyRankingBlock) {
        all.push(monthlyRankingBlock);
    }

    const list: Array<Image | Canvas> = [];
    const time = Date.now();

    if (cutoff.status === 'in_progress') {
        cutoff.predict();
        const predictText = cutoff.predictEP == null || cutoff.predictEP === 0 ? '?' : cutoff.predictEP.toString();
        const cutoffs = cutoff.cutoffs;
        const speed = cutoff.getAnyCutoffSpeedByTime();
        const speed15min = cutoff.getAnyCutoffSpeedByTime(0, 15 * 60 * 1000);
        const sameSpeed = speed === speed15min || !Number.isFinite(speed) || !Number.isFinite(speed15min);
        const lastPoint = cutoffs[cutoffs.length - 1];
        const linearExtrapolate =
            lastPoint && Number.isFinite(speed)
                ? Math.round(speed * ((cutoff.endAt - lastPoint.time) / 3600000) + lastPoint.ep).toString()
                : '无数据';

        list.push(drawListMerge([
            drawList({ key: '预测线', text: predictText }),
            drawList({ key: '线性外推', text: linearExtrapolate }),
            drawList({ key: '与上一点变化', text: `+${getPrevDifference(cutoff)}` }),
        ]));
        list.push(line);

        list.push(drawListMerge([
            drawList({ key: '最新分数线', text: cutoff.latestCutoff.ep.toString() }),
            drawList({
                key: sameSpeed ? '当前时速' : '近15分/1小时 时速',
                text: sameSpeed ? `${speed} pt/h` : `${speed15min}/${speed} pt/h`,
            }),
        ]));
        list.push(line);

        list.push(drawListMerge([
            drawList({ key: '月榜剩余时间', text: `${changeTimePeriodFormat(cutoff.endAt - time, false)}` }),
            drawList({ key: '更新时间', text: `${changeTimePeriodFormat(time - cutoff.latestCutoff.time, false)}前` }),
        ]));
        list.push(line);

        const avgDailyIncrement = cutoff.getAvgDailyIncrement(1);
        list.push(drawList({ key: '日均增', text: `${avgDailyIncrement} pt` }));
        list.push(line);

        const completion = Math.round(((cutoff.latestCutoff.time - cutoff.startAt) / (cutoff.endAt - cutoff.startAt)) * 100);
        list.push(drawDailyIncrementList({
            key: `日增速 / ${changeTimefomant(cutoff.latestCutoff.time, cutoff.server)}  Day${cutoff.getDaysOfEvent(cutoff.latestCutoff.time) + 1}  完成率${completion}%`,
            text: `${cutoff.dailyIncrement.length === 0 ? 0 : cutoff.dailyIncrement.join('/')}`,
        }));

        const yesterdayIncrementRate = cutoff.getYesterdayIncrementRate(undefined, 1);
        const highestIncrementRate = cutoff.getYesterdayIncrementRate(-1, 1);
        if (yesterdayIncrementRate) {
            list.push(drawList({
                key: `${yesterdayIncrementRate}`,
                RoundedRectColor: yesterdayIncrementRate.includes('↑') ? '#dc3545' : '#59B748',
            }));
        }
        if (highestIncrementRate && yesterdayIncrementRate !== highestIncrementRate) {
            list.push(drawList({
                key: `${highestIncrementRate}`,
                RoundedRectColor: highestIncrementRate.includes('↑') ? '#dc3545' : '#59B748',
            }));
        }
        list.push(line);
    } else if (cutoff.status === 'ended') {
        list.push(drawListMerge([
            drawList({ key: '状态', text: statusName[cutoff.status] }),
            drawList({ key: '最终分数线', text: cutoff.latestCutoff.ep.toString() }),
            drawList({ key: '日均增', text: `${cutoff.getAvgDailyIncrement(1)} pt` }),
        ]));
        list.push(line);
        list.push(drawDailyIncrementList({
            key: '日增速',
            text: `${cutoff.dailyIncrement.length === 0 ? 0 : cutoff.dailyIncrement.join('/')}`,
        }));
        list.push(line);
    } else {
        list.push(drawList({ key: '状态', text: statusName[cutoff.status] }));
        list.push(line);
        list.push(drawList({ key: '当前分数线', text: cutoff.latestCutoff.ep.toString() }));
        list.push(line);
    }

    if (list.length > 0) list.pop();
    list.push(new Canvas(800, 50));
    list.push(await drawCutoffChart([cutoff], false, mainServer, false, 'current'));

    all.push(await drawDatablock({ list }));
    const buffer = await outputFinalBuffer({ imageList: all, useEasyBG: true, compress });
    return [buffer];
}
