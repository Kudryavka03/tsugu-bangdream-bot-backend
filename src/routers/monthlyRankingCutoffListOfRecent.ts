import express, { Request, Response } from 'express';
import { body } from 'express-validator';
import { serverNameFullList } from '@/config';
import { middleware } from '@/routers/middleware';
import { createCutoffReply, type SuggestTier } from '@/routers/cutoffReply';
import {
    getMonthlyRankingTimeRange,
    isMonthlyRankingIdInput,
    isMonthlyRankingServer,
    isMonthlyRankingTier,
    MONTHLY_TIER_LIST,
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
            const reply = createCutoffReply(req, res);
            const result = await commandMonthlyRankingCutoffListOfRecentEvent(
                getServerByServerId(mainServer), tier, compress, monthlyRankingId, reply.actions ? reply.suggest : undefined,
            );
            reply.sendMonthly(result);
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
    suggest?: SuggestTier,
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
    if (suggest && !isMonthlyRankingTier(Number(tier)) && getMonthlyRankingTimeRange(mainServer, resolvedId)) {
        return suggest(Number(tier), MONTHLY_TIER_LIST, `${serverNameFullList[mainServer]}历史月榜`);
    }
    return drawMonthlyRankingCutoffListOfRecentEvent(resolvedId, Number(tier), mainServer, compress);
}

export { router as monthlyRankingCutoffListOfRecentRouter };
