import { drawCutoffListOfRecentEvent } from '@/view/cutoffListOfRecentEvent';
import { Server, getServerByServerId, isServer } from '@/types/Server';
import { getDefaultCutoffEventId, getResolvedEventTimeWindow } from '@/types/Event';
import { checkCutoffEventIfNeedFallbackToUpperServer } from '@/types/Cutoff';
import { serverNameFullList, tierListOfServer } from '@/config';
import { createCutoffReply, type SuggestTier } from '@/routers/cutoffReply';
import express from 'express';
import { body } from 'express-validator';
import { middleware } from '@/routers/middleware';
import { Request, Response } from 'express';


const router = express.Router();

router.post(
    '/',
    [
        body('mainServer').custom((value) => isServer(value)), // Custom validation using isServerList
        body('tier').isInt(), // tier must be an integer
        body('eventId').optional().isInt(), // eventId is optional and must be an integer if provided
        body('compress').optional().isBoolean(),
    ],
    middleware,
    async (req: Request, res: Response) => {

        const { mainServer, tier, eventId, compress } = req.body;

        try {
            const reply = createCutoffReply(req, res);
            const result = await commandcCutoffListOfRecentEvent(
                getServerByServerId(mainServer), tier, compress, eventId, reply.actions ? reply.suggest : undefined,
            );
            reply.send(result);
        } catch (e) {
            console.log(e);
            res.status(500).send({ status: 'failed', data: '内部错误' });
        }
    }
);

export async function commandcCutoffListOfRecentEvent(
    mainServer: Server, tier: number, compress: boolean, eventId?: number, suggest?: SuggestTier,
): Promise<Array<Buffer | string>> {

    if (!eventId) {
        eventId = getDefaultCutoffEventId(mainServer)
        if (!eventId) return ['错误：没有可查询的活动']
    }
    if (suggest) {
        eventId = Number(eventId);
        tier = Number(tier);
        const server = checkCutoffEventIfNeedFallbackToUpperServer(eventId, mainServer);
        // History uses ordinary cutoff tiers only. T10 has a separate detail view.
        const tiers = tierListOfServer[Server[server]];
        if (!tiers.includes(tier) && getResolvedEventTimeWindow(eventId, server)) {
            return suggest(tier, tiers, `${serverNameFullList[server]}历史活动`);
        }
    }
    return drawCutoffListOfRecentEvent(eventId, tier, mainServer, compress)

}

export { router as cutoffListOfRecentEventRouter }
