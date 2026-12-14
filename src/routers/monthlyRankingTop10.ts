import express from 'express';
import { body } from 'express-validator';
import { Request, Response } from 'express';
import { middleware } from '@/routers/middleware';
import { createCutoffReply } from '@/routers/cutoffReply';
import { isServer, Server, getServerByServerId } from '@/types/Server';
import { getPresentMonthlyRanking } from '@/types/MonthlyRanking';
import { drawMonthlyRankingTop10 } from '@/view/monthlyRankingTop10';
import { isMonthlyRankingIdInput, resolveMonthlyRankingIdInput } from '@/monthlyRanking/monthlyRankingPeriod';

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
            const result = await commandMonthlyRankingTop10(
                getServerByServerId(mainServer),
                monthlyRankingId,
                compress,
            );
            createCutoffReply(req, res).sendMonthly(result);
        }
        catch (e) {
            console.log(e);
            res.status(500).send({ status: 'failed', data: '内部错误' });
        }
    },
);

export async function commandMonthlyRankingTop10(
    mainServer: Server,
    monthlyRankingId?: number | string,
    compress: boolean = false,
): Promise<Array<Buffer | string>> {
    const resolved = resolveMonthlyRankingIdInput(monthlyRankingId, mainServer);
    if (resolved.ok === false) {
        return [resolved.error];
    }
    const isExplicit = resolved.monthlyRankingId != undefined;
    let resolvedId = resolved.monthlyRankingId;
    if (resolvedId == undefined) {
        const presentMonthlyRanking = getPresentMonthlyRanking(mainServer);
        if (!presentMonthlyRanking) return [`错误: ${ mainServer } 当前没有可用月榜`];
        resolvedId = presentMonthlyRanking.monthlyRankingId;
    }
    return await drawMonthlyRankingTop10(resolvedId, mainServer, compress, !isExplicit);
}

export { router as monthlyRankingTop10Router };
