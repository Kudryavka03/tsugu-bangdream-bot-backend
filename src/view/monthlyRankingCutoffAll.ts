import { Canvas, Image } from 'skia-canvas';
import { loadMonthlyCutoffsBatch } from '@/api/monthlyCutoffData';
import { drawCutoffChart } from '@/components/chart/cutoffChart';
import { drawDatablock } from '@/components/dataBlock';
import { drawMonthlyRankingDatablock } from '@/components/dataBlock/monthlyRanking';
import { drawDailyIncrementList, drawList, line } from '@/components/list';
import { changeTimefomant } from '@/components/list/time';
import { drawTitle } from '@/components/title';
import { monthlyTierListOfServer, serverNameFullList, statusName } from '@/config';
import { outputFinalBuffer } from '@/image/output';
import { logger } from '@/logger';
import { Cutoff } from '@/types/Cutoff';
import { isMonthlyRankingServer } from '@/types/monthlyRankingPeriod';
import { MonthlyRanking } from '@/types/MonthlyRanking';
import { Server } from '@/types/Server';

export async function drawMonthlyRankingCutoffAll(
    monthlyRankingId: number,
    mainServer: Server,
    compress: boolean,
): Promise<Array<Buffer | string>> {
    if (!isMonthlyRankingServer(mainServer)) {
        return [`错误: ${serverNameFullList[mainServer]} 暂不支持月榜档线查询`];
    }

    const monthlyRanking = new MonthlyRanking(monthlyRankingId);
    if (!monthlyRanking.isExist) {
        return ['活动不存在'];
    }
    if (monthlyRanking.startAt[mainServer] == null) {
        return ['活动在该服务器不存在'];
    }

    const tierList = monthlyTierListOfServer[Server[mainServer]] ?? [];
    if (tierList.length === 0) {
        return [`错误: ${serverNameFullList[mainServer]} 没有可用的月榜档线配置`];
    }

    const [bannerImageBox, loadedCutoffs] = await Promise.all([
        drawMonthlyRankingDatablock(monthlyRanking, [mainServer]).catch((err) => {
            logger('drawMonthlyRankingDatablock error:', err);
            return null;
        }),
        loadMonthlyCutoffsBatch(
            tierList.map((tier) => ({ monthlyRankingId, server: mainServer, tier })),
        ),
    ]);

    const cutoffList = loadedCutoffs.filter(
        (cutoff): cutoff is Cutoff => cutoff != null && cutoff.isExist && cutoff.latestCutoff != null,
    );
    if (cutoffList.length === 0) {
        return [`错误: ${serverNameFullList[mainServer]} 月榜暂无档线数据`];
    }

    const list: Array<Image | Canvas> = [];
    list.push(drawList({
        key: '状态',
        text: statusName[cutoffList[0].status],
    }));
    list.push(line);

    for (const cutoff of cutoffList) {
        const cutoffContent: string[] = [];
        if (cutoff.status === 'in_progress') {
            const predictText = cutoff.predictEP == null || cutoff.predictEP === 0 ? '?' : cutoff.predictEP.toString();
            cutoffContent.push(`当前预测线: ${predictText}\n`);
            cutoffContent.push(`最新分数线: ${cutoff.latestCutoff.ep.toString()}\n`);
            cutoffContent.push(`更新时间: ${changeTimefomant(cutoff.latestCutoff.time, cutoff.server)}\n`);
            cutoffContent.push(`日增: ${cutoff.dailyIncrement.length === 0 ? 0 : cutoff.dailyIncrement.join('/')}`);
        } else if (cutoff.status === 'ended') {
            cutoffContent.push(`最终分数线: ${cutoff.latestCutoff.ep.toString()}\n`);
            cutoffContent.push(`日增: ${cutoff.dailyIncrement.length === 0 ? 0 : cutoff.dailyIncrement.join('/')}`);
        } else {
            cutoffContent.push(`当前分数线: ${cutoff.latestCutoff.ep.toString()}`);
        }

        list.push(drawDailyIncrementList({
            key: `T${cutoff.tier}`,
            text: cutoffContent.join(''),
        }));
        list.push(line);
    }

    list.pop();
    list.push(new Canvas(800, 50));
    list.push(await drawCutoffChart(cutoffList, false, mainServer, false, false));

    const all: Array<Canvas | Image> = [];
    all.push(await drawTitle('档线列表', `${serverNameFullList[mainServer]} 月榜`));
    if (bannerImageBox) {
        all.push(bannerImageBox);
    }
    all.push(await drawDatablock({ list }));

    const buffer = await outputFinalBuffer({
        imageList: all,
        useEasyBG: true,
        compress,
    });
    return [buffer];
}
