import { drawCutoffDetail, drawCutoffDetailWithCompare } from '@/view/cutoffDetail';
import { Server, getServerByServerId } from '@/types/Server';
import { getCurrentOrLatestEndedEventId, getPresentEvent } from '@/types/Event';
import { listToBase64 } from '@/routers/utils';
import { isServer } from '@/types/Server';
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
            const result = await commandCutoffDetail(getServerByServerId(mainServer), tier, compress, eventId, compare, {
                memorial,
                latestPlayerData,
            });
            res.send(listToBase64(result));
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
): Promise<Array<Buffer | string>> {
    if (!tier) {
        return ['请输入排名']
    }
    if (Number(tier) !== 10 && (options.memorial || options.latestPlayerData)) {
        return ['错误：纪念模式和最新玩家资料仅支持 ycx 10'];
    }
    if (options.latestPlayerData) {
        const currentEventId = getCurrentOrLatestEndedEventId(mainServer);
        if (currentEventId === undefined || (eventId && Number(eventId) !== currentEventId)) {
            return ['错误：最新玩家资料仅支持本期 ycx 10'];
        }
        eventId = currentEventId;
    }
    if (!eventId) {
        eventId = getPresentEvent(mainServer)?.eventId;
        if (!eventId) return ['错误：没有可查询的活动'];
    }
    if (tier == 10) {
        return drawCutoffEventTop(Number(eventId), mainServer, compress, options);
    }
    if (compare){
        return await drawCutoffDetailWithCompare(eventId, tier, mainServer, compress,compare)
    }
    return await drawCutoffDetail(eventId, tier, mainServer, compress)

}

export { router as cutoffDetailRouter }
