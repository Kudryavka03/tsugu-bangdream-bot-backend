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

function isPositiveInt(value: number): boolean {
    return Number.isSafeInteger(value) && value > 0;
}

function hasImageResult(result: Array<Buffer | string>): boolean {
    return Array.isArray(result) && result.some(item => Buffer.isBuffer(item));
}

function canRenderCutoffDetail(
    mainServer: Server,
    candEventId: number,
    candTier: number,
    compare?: string,
    options: CutoffEventTopOptions = {},
    allowCompareT10 = false,
): boolean {
    if (!isPositiveInt(candEventId) || !isPositiveInt(candTier)) return false;
    if (!new Event(candEventId).isExist) return false;
    if (options.memorial || options.latestPlayerData) {
        if (candTier !== 10) return false;
        if (options.latestPlayerData) {
            const currentEventId = getDefaultCutoffEventId(mainServer);
            if (currentEventId === undefined || candEventId !== currentEventId) return false;
        }
        return true;
    }
    if (candTier === 10) {
        return allowCompareT10 || !compare;
    }
    const server = compare ? mainServer : checkCutoffEventIfNeedFallbackToUpperServer(candEventId, mainServer);
    const tiers = tierListOfServer[Server[server]];
    return Boolean(tiers?.includes(candTier));
}

async function renderCutoffDetail(
    mainServer: Server,
    candEventId: number,
    candTier: number,
    compress: boolean,
    compare?: string,
    options: CutoffEventTopOptions = {},
): Promise<Array<Buffer | string>> {
    if (candTier === 10) {
        return drawCutoffEventTop(candEventId, mainServer, compress, options);
    }
    if (compare) {
        return await drawCutoffDetailWithCompare(candEventId, candTier, mainServer, compress, compare);
    }
    return await drawCutoffDetail(candEventId, candTier, mainServer, compress);
}

async function trySwappedCutoffDetail(
    mainServer: Server,
    rawTier: number,
    explicitEventId: number | undefined,
    compress: boolean,
    compare?: string,
    options: CutoffEventTopOptions = {},
): Promise<Array<Buffer | string> | null> {
    if (
        explicitEventId === undefined
        || !isPositiveInt(explicitEventId)
        || !isPositiveInt(rawTier)
        || rawTier === explicitEventId
    ) {
        return null;
    }
    if (!canRenderCutoffDetail(mainServer, rawTier, explicitEventId, compare, options, false)) {
        return null;
    }
    try {
        const result = await renderCutoffDetail(mainServer, rawTier, explicitEventId, compress, compare, options);
        return hasImageResult(result) ? result : null;
    } catch {
        return null;
    }
}

export async function commandCutoffDetail(
    mainServer: Server,
    tier: number,
    compress: boolean,
    eventId?: number,
    compare?: string,
    options: CutoffEventTopOptions = {},
    suggest?: SuggestTier,
): Promise<Array<Buffer | string>> {
    const rawTier = Number(tier);
    const explicitEventId = eventId !== undefined && eventId !== null && Number(eventId) !== 0
        ? Number(eventId)
        : undefined;

    if (!rawTier && !suggest) {
        return ['请输入排名']
    }
    if (rawTier !== 10 && (options.memorial || options.latestPlayerData)) {
        const swapped = await trySwappedCutoffDetail(mainServer, rawTier, explicitEventId, compress, compare, options);
        if (swapped) return swapped;
        return ['错误：纪念模式和最新玩家资料仅支持 ycx 10'];
    }
    let resolvedEventId: number | undefined;
    if (options.latestPlayerData) {
        const currentEventId = getDefaultCutoffEventId(mainServer);
        if (currentEventId === undefined || (explicitEventId && explicitEventId !== currentEventId)) {
            return ['错误：最新玩家资料仅支持本期 ycx 10'];
        }
        resolvedEventId = currentEventId;
    } else {
        resolvedEventId = explicitEventId ?? getDefaultCutoffEventId(mainServer);
        if (!resolvedEventId) return ['错误：没有可查询的活动'];
    }

    const origCanRender = canRenderCutoffDetail(mainServer, resolvedEventId, rawTier, compare, options, true);
    if (!origCanRender) {
        const swapped = await trySwappedCutoffDetail(mainServer, rawTier, explicitEventId, compress, compare, options);
        if (swapped) return swapped;
        if (rawTier === 10) {
            return drawCutoffEventTop(resolvedEventId, mainServer, compress, options);
        }
        if (suggest) {
            // Comparisons use the requested server and cannot use the separate T10 view.
            const server = compare ? mainServer : checkCutoffEventIfNeedFallbackToUpperServer(resolvedEventId, mainServer);
            const tiers = tierListOfServer[Server[server]];
            if (!tiers.includes(rawTier)) {
                if (!new Event(resolvedEventId).isExist) return ['错误: 活动不存在'];
                return suggest(rawTier, compare ? tiers : [10, ...tiers], `${serverNameFullList[server]}活动`);
            }
        }
    }
    return await renderCutoffDetail(mainServer, resolvedEventId, rawTier, compress, compare, options);
}

export { router as cutoffDetailRouter }
