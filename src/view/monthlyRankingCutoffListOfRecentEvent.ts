import { Canvas, Image } from 'skia-canvas';
import { createMonthlyCutoff, loadMonthlyCutoffsBatch } from '@/api/monthlyCutoffData';
import { drawCutoffChart } from '@/components/chart/cutoffChart';
import { drawDatablock } from '@/components/dataBlock';
import { drawMonthlyRankingDatablock } from '@/components/dataBlock/monthlyRanking';
import { drawDailyIncrementList, drawList, line } from '@/components/list';
import { changeTimefomant } from '@/components/list/time';
import { drawTitle } from '@/components/title';
import { serverNameFullList } from '@/config';
import { outputFinalBuffer } from '@/image/output';
import { logger } from '@/logger';
import { Cutoff } from '@/types/Cutoff';
import { getMonthlyRankingDisplayName, isMonthlyRankingServer } from '@/types/monthlyRankingPeriod';
import { getRecentMonthlyRankingListByMonthlyRankingAndServer, MonthlyRanking } from '@/types/MonthlyRanking';
import { Server } from '@/types/Server';

export async function drawMonthlyRankingCutoffListOfRecentEvent(
    monthlyRankingId: number,
    tier: number,
    mainServer: Server,
    compress: boolean,
): Promise<Array<Buffer | string>> {
    if (!isMonthlyRankingServer(mainServer)) {
        return [`错误: ${serverNameFullList[mainServer]} 暂不支持月榜档线查询`];
    }

    const monthlyRanking = new MonthlyRanking(monthlyRankingId);
    if (!monthlyRanking.isExist) {
        return ['月榜不存在'];
    }
    if (monthlyRanking.startAt[mainServer] == null) {
        return ['月榜在该服务器不存在'];
    }

    const tempCutoff = createMonthlyCutoff(monthlyRankingId, mainServer, tier);
    if (!tempCutoff || tempCutoff.isExist === false) {
        return [`错误: ${serverNameFullList[mainServer]} 月榜或档线不存在`];
    }

    const monthlyRankingList = getRecentMonthlyRankingListByMonthlyRankingAndServer(monthlyRanking, mainServer, 5);
    const [titleImage, bannerImageBox, loadedCutoffs] = await Promise.all([
        drawTitle('历史的档线对比', `${serverNameFullList[mainServer]} 月榜 ${tier}档线`),
        drawMonthlyRankingDatablock(monthlyRanking, [mainServer]).catch((err) => {
            logger('drawMonthlyRankingDatablock error:', err);
            return null;
        }),
        loadMonthlyCutoffsBatch(
            monthlyRankingList.map((mr) => ({
                monthlyRankingId: mr.monthlyRankingId,
                server: mainServer,
                tier,
            })),
        ),
    ]);

    const cutoffList = loadedCutoffs
        .filter((cutoff): cutoff is Cutoff => cutoff != null && cutoff.isExist && cutoff.latestCutoff != null)
        .reverse();

    if (cutoffList.length === 0) {
        return [`错误: ${serverNameFullList[mainServer]} 月榜暂无历史档线数据`];
    }

    const list: Array<Image | Canvas> = [];
    for (const cutoff of cutoffList) {
        list.push(drawList({
            key: `ID: ${cutoff.eventId} / ${getMonthlyRankingDisplayName(mainServer, cutoff.eventId)}`,
        }));

        const cutoffContent: string[] = [];
        if (cutoff.status === 'in_progress') {
            cutoff.predict();
            const predictText = cutoff.predictEP == null || cutoff.predictEP === 0 ? '?' : cutoff.predictEP.toString();
            cutoffContent.push(`当前预测线: ${predictText}\n`);
            cutoffContent.push(`最新分数线: ${cutoff.latestCutoff.ep.toString()}\n`);
            cutoffContent.push(`更新时间: ${changeTimefomant(cutoff.latestCutoff.time, cutoff.server)}\n`);
            cutoffContent.push(`日增: ${cutoff.dailyIncrement.length === 0 ? 0 : cutoff.dailyIncrement.join('/')}\n`);
        } else if (cutoff.status === 'ended') {
            cutoffContent.push(`最终分数线: ${cutoff.latestCutoff.ep.toString()}\n`);
            cutoffContent.push(`日增: ${cutoff.dailyIncrement.length === 0 ? 0 : cutoff.dailyIncrement.join('/')}\n`);
        } else {
            cutoffContent.push(`状态: 待开始\n`);
            cutoffContent.push(`当前分数线: ${cutoff.latestCutoff.ep.toString()}\n`);
        }

        list.push(drawDailyIncrementList({ text: cutoffContent.join('') }));
        list.push(line);
    }

    if (list.length > 0) {
        list.pop();
    }
    list.push(new Canvas(800, 50));
    list.push(await drawCutoffChart(cutoffList, true, mainServer, false, 'current'));

    const all: Array<Canvas | Image> = [titleImage];
    if (bannerImageBox) {
        all.push(bannerImageBox);
    }
    all.push(await drawDatablock({ list }));

    const buffer = await outputFinalBuffer({ imageList: all, useEasyBG: true, compress });
    return [buffer];
}
