import express, { Request, Response } from 'express';
import { body } from 'express-validator';
import { serverNameFullList } from '@/config';
import { middleware } from '@/routers/middleware';
import { createCutoffReply } from '@/routers/cutoffReply';
import {
    isMonthlyRankingIdInput,
    isMonthlyRankingServer,
    resolveMonthlyRankingIdInput,
} from '@/types/monthlyRankingPeriod';
import { getPresentMonthlyRanking } from '@/types/MonthlyRanking';
import { getServerByServerId, isServer, Server } from '@/types/Server';
import { drawMonthlyRankingCutoffAll } from '@/view/monthlyRankingCutoffAll';

const router = express.Router();

router.post(
    '/',
    [
        body('mainServer').custom(isServer),
        body('monthlyRankingId').optional().custom(isMonthlyRankingIdInput),
        body('compress').optional().isBoolean(),
    ],
    middleware,
    async (req: Request, res: Response) => {
        const { mainServer, monthlyRankingId, compress } = req.body;
        try {
            const result = await commandMonthlyRankingCutoffAll(getServerByServerId(mainServer), compress, monthlyRankingId);
            createCutoffReply(req, res).sendMonthly(result);
        } catch (e) {
            console.log(e);
            res.status(500).send({ status: 'failed', data: '内部错误' });
        }
    },
);

export async function commandMonthlyRankingCutoffAll(
    mainServer: Server,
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
    return drawMonthlyRankingCutoffAll(resolvedId, mainServer, compress);
}

export { router as monthlyRankingCutoffAllRouter };
