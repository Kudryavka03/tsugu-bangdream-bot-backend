import express, { Request, Response } from 'express';
import { body } from 'express-validator';
import { middleware } from '@/routers/middleware';
import { listToBase64 } from '@/routers/utils';
import { getServerByServerId, isServer, Server } from '@/types/Server';
import { drawCutoffBorderPlayers, type CutoffBorderQueryType } from '@/view/cutoffBorderPlayers';

const router = express.Router();

function isValidBorderType(v: unknown): boolean {
    if (v === undefined || v === null || v === '') return true;
    return v === 'event' || v === 'song' || v === 'monthly' || v === 'all';
}

router.post(
    '/',
    [
        body('mainServer').custom(isServer),
        body('type').optional().custom(isValidBorderType),
        body('eventId').optional({ nullable: true }).isInt({ min: 1 }),
        body('songId').optional({ nullable: true }).isInt({ min: 0 }),
        body('songIndex').optional({ nullable: true }).isInt({ min: 1 }),
        body('tier').optional({ nullable: true }).isInt({ min: 1 }),
        body('includeTop10').optional().isBoolean(),
        body('compress').optional().isBoolean(),
    ],
    middleware,
    async (req: Request, res: Response) => {
        const { mainServer, type, eventId, songId, songIndex, tier, includeTop10, compress } = req.body;
        try {
            const result = await commandCutoffBorder(
                getServerByServerId(mainServer),
                (type || 'event') as CutoffBorderQueryType,
                {
                    eventId: eventId == null ? undefined : Number(eventId),
                    songId: songId == null ? undefined : Number(songId),
                    songIndex: songIndex == null ? undefined : Number(songIndex),
                    tier: tier == null ? undefined : Number(tier),
                    includeTop10: Boolean(includeTop10),
                    compress: compress === undefined ? true : Boolean(compress),
                },
            );
            res.send(listToBase64(result));
        } catch (e) {
            console.log(e);
            res.status(500).send({ status: 'failed', data: '内部错误' });
        }
    },
);

export async function commandCutoffBorder(
    mainServer: Server,
    type: CutoffBorderQueryType = 'event',
    options: {
        eventId?: number;
        songId?: number;
        songIndex?: number;
        tier?: number;
        includeTop10?: boolean;
        compress?: boolean;
    } = {},
): Promise<Array<Buffer | string>> {
    return drawCutoffBorderPlayers({
        server: mainServer,
        type,
        eventId: options.eventId,
        songId: options.songId,
        songIndex: options.songIndex,
        tier: options.tier,
        includeTop10: options.includeTop10,
        compress: options.compress,
    });
}

export { router as cutoffBorderRouter };
