import express, { Request, Response } from 'express';
import { body } from 'express-validator';
import { globalDefaultServer } from '@/config';
import { middleware } from '@/routers/middleware';
import { listToBase64 } from '@/routers/utils';
import {
    parseCalendarMonthInput,
    resolveCalendarMonthByEventId,
    resolveCalendarMonthByEventQuery,
} from '@/types/EventCalendar';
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
        body('eventId').optional().isInt(),
        body('eventQuery').optional().isString(),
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
            eventId,
            eventQuery,
            useEasyBG = true,
            compress = true,
        } = req.body;

        const targetServer: Server = mainServer ?? displayedServerList?.[0] ?? globalDefaultServer[0];
        const parsedYear = year != null ? Number(year) : undefined;
        const trimmedEventQuery = typeof eventQuery === 'string' ? eventQuery.trim() : undefined;
        const hasMonthParam = year != null || (month != null && String(month).trim() !== '');
        const hasEventParam = eventId != null || Boolean(trimmedEventQuery);

        if (hasMonthParam && hasEventParam) {
            return res.send(listToBase64(['错误: 月份参数与活动参数不能同时指定']));
        }

        const resolved =
            eventId != null
                ? resolveCalendarMonthByEventId(Number(eventId), targetServer)
                : trimmedEventQuery
                  ? resolveCalendarMonthByEventQuery(trimmedEventQuery, targetServer)
                  : parseCalendarMonthInput(month, parsedYear, targetServer);

        if (resolved.ok === false) {
            return res.send(listToBase64([resolved.error]));
        }

        try {
            const result = await runForegroundQuery(() =>
                drawEventCalendar(targetServer, resolved.year, resolved.month, useEasyBG, compress),
            );
            return res.send(listToBase64(result));
        } catch (err) {
            console.log(err);
            return res.status(500).json({ status: 'failed', data: '内部错误' });
        }
    },
);

export { router as eventCalendarRouter };
