import { drawCutoffDetail, drawCutoffDetailWithCompare } from '@/view/cutoffDetail';
import { Server, getServerByServerId, isServer } from '@/types/Server';
import { Event, getDefaultCutoffEventId } from '@/types/Event';
import { checkCutoffEventIfNeedFallbackToUpperServer } from '@/types/Cutoff';
import { serverNameFullList, tierListOfServer } from '@/config';
import { createCutoffReply, type SuggestTier } from '@/routers/cutoffReply';
import { body } from 'express-validator';
import express from 'express';
import { drawCutoffEventTop, type CutoffEventTopOptions } from '@/view/cutoffEventTop';
import { middleware } from '@/routers/middleware';
import { Request, Response } from 'express';

const router = express.Router();

router.post(
    '/',
    [
        body('mainServer').custom(isServer),
        body('tier').isInt(),
        body('eventId').optional().isInt(),
        body('compress').optional().isBoolean(),
        body('compare').optional().isString(),
        body('memorial').optional().isBoolean().toBoolean(),
        body('latestPlayerData').optional().isBoolean().toBoolean(),
    ],
    middleware,
    async (req: Request, res: Response) => {

        const { mainServer, tier, eventId, compress, compare, memorial, latestPlayerData } = req.body;

        try {
            const reply = createCutoffReply(req, res);
            const result = await commandCutoffDetail(getServerByServerId(mainServer), tier, compress, eventId, compare, {
                memorial,
                latestPlayerData,
            }, reply.suggest);
            reply.send(result);
        } catch (e) {
            console.log(e);
            res.status(500).send({ status: 'failed', data: '内部错误' });
        }
    }
);

export async function commandCutoffDetail(
    mainServer: Server,
    tier: number,
    compress: boolean,
    eventId?: number,
    compare?: string,
    options: CutoffEventTopOptions = {},
    suggest?: SuggestTier,
): Promise<Array<Buffer | string>> {
    if (!tier && !suggest) {
        return ['请输入排名']
    }
    if (Number(tier) !== 10 && (options.memorial || options.latestPlayerData)) {
        return ['错误：纪念模式和最新玩家资料仅支持 ycx 10'];
    }
    if (options.latestPlayerData) {
        const currentEventId = getDefaultCutoffEventId(mainServer);
        if (currentEventId === undefined || (eventId && Number(eventId) !== currentEventId)) {
            return ['错误：最新玩家资料仅支持本期 ycx 10'];
        }
        eventId = currentEventId;
    }
    if (!eventId) {
        eventId = getDefaultCutoffEventId(mainServer);
        if (!eventId) return ['错误：没有可查询的活动'];
    }
    if (tier == 10) {
        return drawCutoffEventTop(Number(eventId), mainServer, compress, options);
    }
    if (suggest) {
        // Comparisons use the requested server and cannot use the separate T10 view.
        tier = Number(tier);
        const server = compare ? mainServer : checkCutoffEventIfNeedFallbackToUpperServer(eventId, mainServer);
        const tiers = tierListOfServer[Server[server]];
        if (!tiers.includes(tier)) {
            if (!new Event(eventId).isExist) return ['错误: 活动不存在'];
            return suggest(tier, compare ? tiers : [10, ...tiers], `${serverNameFullList[server]}活动`);
        }
    }
    if (compare){
        return await drawCutoffDetailWithCompare(eventId, tier, mainServer, compress,compare)
    }
    return await drawCutoffDetail(eventId, tier, mainServer, compress)

}

export { router as cutoffDetailRouter }
