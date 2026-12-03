import express, { Request, Response } from 'express';
import { body } from 'express-validator';
import { globalDefaultServer } from '@/config';
import { middleware } from '@/routers/middleware';
import { listToBase64 } from '@/routers/utils';
import { parseCalendarMonthInput } from '@/types/EventCalendar';
import { isServer, isServerList, Server } from '@/types/Server';
import { drawEventCalendar } from '@/view/eventCalendar';
import { runForegroundQuery } from '@/view/queryListPriority';

const router = express.Router();

router.post(
    '/',
    [
        body('mainServer').optional().custom(isServer),
        body('displayedServerList').optional().custom(isServerList),
        body('year').optional().isInt({ min: 2015, max: 2100 }),
        body('month').optional().custom((value) => typeof value === 'string' || Number.isInteger(value)),
        body('useEasyBG').optional().isBoolean(),
        body('compress').optional().isBoolean(),
    ],
    middleware,
    async (req: Request, res: Response) => {
        const {
            mainServer,
            displayedServerList,
            year,
            month,
            useEasyBG = true,
            compress = true,
        } = req.body;

        const targetServer: Server = mainServer ?? displayedServerList?.[0] ?? globalDefaultServer[0];
        const parsedYear = year != null ? Number(year) : undefined;
        const parsedMonth = parseCalendarMonthInput(month, parsedYear, targetServer);

        if (parsedMonth.ok === false) {
            return res.send(listToBase64([parsedMonth.error]));
        }

        try {
            const result = await runForegroundQuery(() =>
                drawEventCalendar(targetServer, parsedMonth.year, parsedMonth.month, useEasyBG, compress),
            );
            return res.send(listToBase64(result));
        } catch (err) {
            console.log(err);
            return res.status(500).json({ status: 'failed', data: '内部错误' });
        }
    },
);

export { router as eventCalendarRouter };
