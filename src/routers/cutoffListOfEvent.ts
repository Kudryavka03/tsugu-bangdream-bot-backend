import { drawCutoffListOfRecentEvent } from '@/view/cutoffListOfRecentEvent';
import { Server, getServerByServerId, isServer } from '@/types/Server';
import { Event, getDefaultCutoffEventId, getResolvedEventTimeWindow } from '@/types/Event';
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

function isPositiveInt(value: number): boolean {
    return Number.isSafeInteger(value) && value > 0;
}

function hasImageResult(result: Array<Buffer | string>): boolean {
    return Array.isArray(result) && result.some(item => Buffer.isBuffer(item));
}

function canRenderHistory(mainServer: Server, candEventId: number, candTier: number): boolean {
    if (!isPositiveInt(candEventId) || !isPositiveInt(candTier)) return false;
    if (!new Event(candEventId).isExist) return false;
    const server = checkCutoffEventIfNeedFallbackToUpperServer(candEventId, mainServer);
    if (!getResolvedEventTimeWindow(candEventId, server)) return false;
    return Boolean(tierListOfServer[Server[server]]?.includes(candTier));
}

export async function commandcCutoffListOfRecentEvent(
    mainServer: Server, tier: number, compress: boolean, eventId?: number, suggest?: SuggestTier,
): Promise<Array<Buffer | string>> {
    const rawTier = Number(tier);
    const explicitEventId = eventId !== undefined && eventId !== null && Number(eventId) !== 0
        ? Number(eventId)
        : undefined;
    const resolvedEventId = explicitEventId ?? getDefaultCutoffEventId(mainServer);
    if (!resolvedEventId) return ['错误：没有可查询的活动'];

    if (!canRenderHistory(mainServer, resolvedEventId, rawTier)) {
        if (
            explicitEventId !== undefined
            && rawTier !== explicitEventId
            && canRenderHistory(mainServer, rawTier, explicitEventId)
        ) {
            try {
                const swapped = await drawCutoffListOfRecentEvent(rawTier, explicitEventId, mainServer, compress);
                if (hasImageResult(swapped)) return swapped;
            } catch {
                // Fall back to the original error/suggestion handling.
            }
        }
        if (suggest) {
            const server = checkCutoffEventIfNeedFallbackToUpperServer(resolvedEventId, mainServer);
            // History uses ordinary cutoff tiers only. T10 has a separate detail view.
            const tiers = tierListOfServer[Server[server]];
            if (!tiers.includes(rawTier) && getResolvedEventTimeWindow(resolvedEventId, server)) {
                return suggest(rawTier, tiers, `${serverNameFullList[server]}历史活动`);
            }
        }
    }
    return drawCutoffListOfRecentEvent(resolvedEventId, rawTier, mainServer, compress)

}

export { router as cutoffListOfRecentEventRouter }
