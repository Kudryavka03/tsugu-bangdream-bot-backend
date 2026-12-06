import { Canvas } from 'skia-canvas';
import { MonthlyRanking } from '@/types/MonthlyRanking';
import { drawBannerImageCanvas } from '@/components/dataBlock/utils';
import { drawDatablock } from '@/components/dataBlock';
import { drawList, drawListWithLine, line } from '@/components/list';
import { changeTimefomant, drawTimeInList } from '@/components/list/time';
import { Server } from '@/types/Server';
import { globalDefaultServer } from '@/config';
import { getMonthlyRankingDisplayName } from '@/types/monthlyRankingPeriod';

export async function drawMonthlyRankingDatablock(
    monthlyRanking: MonthlyRanking,
    displayedServerList: Server[] = globalDefaultServer,
    topLeftText?: string,
) {
    if (!monthlyRanking.isInitFull) {
        await monthlyRanking.initFull();
    }

    const list: Array<Canvas> = [];
    try {
        const bannerImage = await monthlyRanking.getBannerImage(displayedServerList);
        list.push(drawBannerImageCanvas(bannerImage));
        list.push(new Canvas(800, 30));
    } catch {
        // Banner asset is optional; render info block cleanly if unavailable.
    }

    const primaryServer = displayedServerList[0] ?? Server.cn;
    const displayName =
        monthlyRanking.monthlyRankingName[primaryServer] ??
        getMonthlyRankingDisplayName(primaryServer, monthlyRanking.monthlyRankingId);

    const textImageList: Array<Canvas> = [
        drawList({
            text: `ID: ${monthlyRanking.monthlyRankingId} / ${displayName}`,
        }),
    ];

    if (displayedServerList.length <= 1) {
        textImageList.push(
            drawList({
                text: `开始时间：${changeTimefomant(monthlyRanking.startAt[primaryServer], primaryServer)}`,
            }),
            drawList({
                text: `结束时间：${changeTimefomant(monthlyRanking.endAt[primaryServer], primaryServer)}`,
            }),
        );
    } else {
        textImageList.push(
            await drawTimeInList(
                {
                    content: monthlyRanking.startAt,
                    eventId: monthlyRanking.monthlyRankingId,
                },
                displayedServerList,
            ),
            await drawTimeInList(
                {
                    content: monthlyRanking.endAt,
                    eventId: monthlyRanking.monthlyRankingId,
                },
                displayedServerList,
            ),
        );
    }

    list.push(drawListWithLine(textImageList));
    list.push(line);

    if (list.length > 0) {
        list.pop();
    }

    return drawDatablock({ list, topLeftText });
}
