import express, { Request, Response } from 'express';
import { body } from 'express-validator';
import { serverNameFullList } from '@/config';
import { middleware } from '@/routers/middleware';
import { listToBase64 } from '@/routers/utils';
import {
    isMonthlyRankingIdInput,
    isMonthlyRankingServer,
    resolveMonthlyRankingIdInput,
} from '@/types/monthlyRankingPeriod';
import { getPresentMonthlyRanking } from '@/types/MonthlyRanking';
import { getServerByServerId, isServer, Server } from '@/types/Server';
import { drawMonthlyRankingCutoffListOfRecentEvent } from '@/view/monthlyRankingCutoffListOfRecentEvent';

const router = express.Router();

router.post(
    '/',
    [
        body('mainServer').custom(isServer),
        body('tier').isInt(),
        body('monthlyRankingId').optional().custom(isMonthlyRankingIdInput),
        body('compress').optional().isBoolean(),
    ],
    middleware,
    async (req: Request, res: Response) => {
        const { mainServer, tier, monthlyRankingId, compress } = req.body;
        try {
            const result = await commandMonthlyRankingCutoffListOfRecentEvent(getServerByServerId(mainServer), tier, compress, monthlyRankingId);
            res.send(listToBase64(result));
        } catch (e) {
            console.log(e);
            res.status(500).send({ status: 'failed', data: '内部错误' });
        }
    },
);

export async function commandMonthlyRankingCutoffListOfRecentEvent(
    mainServer: Server,
    tier: number,
    compress: boolean,
    monthlyRankingId?: number | string,
): Promise<Array<Buffer | string>> {
    if (!isMonthlyRankingServer(mainServer)) {
        return [`错误: ${serverNameFullList[mainServer]} 暂不支持月榜档线查询`];
    }
    const resolved = resolveMonthlyRankingIdInput(monthlyRankingId, mainServer);
    if (resolved.ok === false) {
        return [resolved.error];
    }
    let resolvedId = resolved.monthlyRankingId;
    if (resolvedId == undefined) {
        const presentMonthlyRanking = getPresentMonthlyRanking(mainServer);
        if (!presentMonthlyRanking) {
            return [`错误: ${serverNameFullList[mainServer]} 当前没有可用月榜`];
        }
        resolvedId = presentMonthlyRanking.monthlyRankingId;
    }
    return drawMonthlyRankingCutoffListOfRecentEvent(resolvedId, Number(tier), mainServer, compress);
}

export { router as monthlyRankingCutoffListOfRecentRouter };
