import express, { Request, Response } from 'express';
import { body } from 'express-validator';
import { serverNameFullList } from '@/config';
import { middleware } from '@/routers/middleware';
import { createCutoffReply, type SuggestTier } from '@/routers/cutoffReply';
import {
    isMonthlyRankingIdInput,
    isMonthlyRankingEventId,
    isMonthlyRankingServer,
    isMonthlyRankingTier,
    MONTHLY_TIER_LIST,
    resolveMonthlyRankingIdInput,
} from '@/types/monthlyRankingPeriod';
import { getPresentMonthlyRanking } from '@/types/MonthlyRanking';
import { getServerByServerId, isServer, Server } from '@/types/Server';
import { drawMonthlyRankingCutoffDetail } from '@/view/monthlyRankingCutoffDetail';
import { drawMonthlyRankingTop10 } from '@/view/monthlyRankingTop10';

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
            const result = await commandMonthlyRankingCutoffDetail(getServerByServerId(mainServer), tier, compress, monthlyRankingId, reply.suggest);
            reply.sendMonthly(result);
        } catch (e) {
            console.log(e);
            res.status(500).send({ status: 'failed', data: '内部错误' });
        }
    },
);

export async function commandMonthlyRankingCutoffDetail(
    mainServer: Server,
    tier: number,
    compress: boolean,
    monthlyRankingId?: number | string,
    suggest?: SuggestTier,
): Promise<Array<Buffer | string>> {
    if (!isMonthlyRankingServer(mainServer)) {
        return [`错误: ${serverNameFullList[mainServer]} 暂不支持月榜档线查询`];
    }
    if (!tier && !suggest) {
        return ['请输入排名'];
    }
    const resolved = resolveMonthlyRankingIdInput(monthlyRankingId, mainServer);
    if (resolved.ok === false) {
        return [resolved.error];
    }
    const isExplicit = resolved.monthlyRankingId != undefined;
    let resolvedId = resolved.monthlyRankingId;
    if (resolvedId == undefined) {
        const presentMonthlyRanking = getPresentMonthlyRanking(mainServer);
        if (!presentMonthlyRanking) {
            return [`错误: ${serverNameFullList[mainServer]} 当前没有可用月榜`];
        }
        resolvedId = presentMonthlyRanking.monthlyRankingId;
    }
    if (suggest && !isMonthlyRankingTier(Number(tier))) {
        if (!isMonthlyRankingEventId(resolvedId)) return [`错误: ${serverNameFullList[mainServer]} 月榜不存在`];
        return suggest(Number(tier), MONTHLY_TIER_LIST, `${serverNameFullList[mainServer]}月榜`);
    }
    if (Number(tier) === 10) {
        return await drawMonthlyRankingTop10(resolvedId, mainServer, compress ?? false, !isExplicit);
    }
    return await drawMonthlyRankingCutoffDetail(resolvedId, Number(tier), mainServer, compress);
}

export { router as monthlyRankingCutoffDetailRouter };
