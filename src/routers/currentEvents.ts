import express, { Request, Response } from 'express';
import mainAPI from '@/types/_Main';
import { serverNameFullList } from '@/config';

interface EventTimes {
    startAt?: (string | number | null)[];
    endAt?: (string | number | null)[];
}

interface EventWindow {
    eventId: number;
    startAt: number;
    endAt: number;
}

// 休活期返回空值。下一期的时间让前端在两次同步之间也能准时切换。
export function getCurrentEvents(events: Record<string, EventTimes>, now = Date.now()) {
    const entries = Object.entries(events);
    return serverNameFullList.map((_, server) => {
        let current: EventWindow | null = null;
        let next: EventWindow | null = null;
        for (const [id, event] of entries) {
            const eventId = Number(id);
            const startAt = Number(event?.startAt?.[server]);
            const endAt = Number(event?.endAt?.[server]);
            if (![eventId, startAt, endAt].every(value => Number.isSafeInteger(value) && value > 0)
                || endAt <= startAt || endAt <= now) continue;
            if (startAt > now) {
                if (!next || startAt < next.startAt) next = { eventId, startAt, endAt };
            } else if (!current || startAt > current.startAt) {
                current = { eventId, startAt, endAt };
            }
        }
        return { server, current, next };
    });
}

function handleCurrentEvents(req: Request, res: Response) {
    res.set('Cache-Control', 'no-store');
    if (req.method === 'HEAD') {
        res.status(204).end();
        return;
    }
    const events = mainAPI['events'];
    if (!events || !Object.keys(events).length) {
        res.status(503).json({ status: 'failed', data: '活动数据暂未就绪' });
        return;
    }
    res.json({ status: 'success', data: getCurrentEvents(events) });
}

export const currentEventsRouter = express.Router();
currentEventsRouter.route('/').get(handleCurrentEvents).post(handleCurrentEvents);
