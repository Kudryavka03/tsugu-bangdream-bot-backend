import { Server, getServerByServerId } from '@/types/Server';
import { listToBase64 } from '@/routers/utils';
import { isServer } from '@/types/Server';
import { body } from 'express-validator';
import express from 'express';
import { middleware } from '@/routers/middleware';
import { Request, Response } from 'express';
import { drawMonthlyRankingTopRateDetail } from "@/monthlyRanking/view/monthlyRankingCutoffEventTop";
import { getPresentMonthlyRanking } from "@/types/MonthlyRanking";
import { isMonthlyRankingIdInput, resolveMonthlyRankingIdInput } from '@/monthlyRanking/monthlyRankingPeriod';

const router = express.Router();

router.post(
    '/',
    [
        body('mainServer').custom(isServer),
        body('monthlyRankingId').optional().custom(isMonthlyRankingIdInput),
        body('playerId').optional().isInt(),
        body('tier').optional().isInt(),
        body('day').optional().isInt(),
        body('limit').optional().isString(),
        body('count').optional().isInt(),
        body('compress').optional().isBoolean(),
    ],
    middleware,
    async (req: Request, res: Response) => {

        const { mainServer, monthlyRankingId, playerId, tier, day, limit, count, compress } = req.body;

        try {
            const result = await commandMonthlyRankingTopRateDetail(getServerByServerId(mainServer), monthlyRankingId, playerId, tier, compress, day, limit, count);
            res.send(listToBase64(result));
        } catch (e) {
            console.log(e);
            res.status(500).send({ status: 'failed', data: '内部错误' });
        }
    }
);

export async function commandMonthlyRankingTopRateDetail(mainServer: Server, monthlyRankingId: number | string | undefined, playerId: number, tier: number, compress: boolean, day: number, limit: string, maxCount?: number): Promise<Array<Buffer | string>> {
    if (!playerId && !tier) {
        return ['请输入玩家id或排名']
    }
    const resolved = resolveMonthlyRankingIdInput(monthlyRankingId, mainServer);
    if (resolved.ok === false) {
        return [resolved.error];
    }
    let resolvedId = resolved.monthlyRankingId;
    if (resolvedId == undefined) {
        const presentMonthlyRanking = getPresentMonthlyRanking(mainServer);
        if (!presentMonthlyRanking) {
            return [`错误: ${mainServer} 当前没有可用月榜`];
        }
        resolvedId = presentMonthlyRanking.monthlyRankingId;
    }
    return await drawMonthlyRankingTopRateDetail(resolvedId, playerId, tier, day, limit, maxCount, mainServer, compress)
}

export { router as monthlyRankingTopRateDetailRouter }
