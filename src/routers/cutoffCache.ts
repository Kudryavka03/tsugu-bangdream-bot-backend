import express, { Request, Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { body } from 'express-validator';
import { middleware } from '@/routers/middleware';
import { listToBase64 } from '@/routers/utils';
import { serverNameFullList, tierListOfServer } from '@/config';
import { getServerByServerId, isServer, Server, serverList } from '@/types/Server';
import { Event, getDefaultCutoffEventId } from '@/types/Event';
import { getCurrentEvents } from './currentEvents';
import mainAPI from '@/types/_Main';
import { appendCutoffPoint, latestCutoffPoint } from '@/types/CutoffPoints';
import { runCnCacheForceRefresh } from '@/api/cnDailyCacheRefresh';
import {
    addSubscriptCache,
    delSubscriptCache,
    makeSubscriptCacheKey,
    readSubscriptCacheStatusTotal,
    subscriptCacheTtlSeconds,
} from '@/types/CutoffCacheSystem';

const router = express.Router();
const tierPattern = /^[tT]?(\d+)$/;
const cacheIdPattern = /^S(\d+)E(\d+)T(\d+)D(\d+)$/;

function allowCutoffWrite(req: Request): boolean {
    const token = process.env.CUTOFF_WRITE_TOKEN?.trim();
    if (token) {
        const expected = Buffer.from(`Bearer ${token}`);
        const actual = Buffer.from(req.get('Authorization') ?? '');
        return actual.length === expected.length && timingSafeEqual(actual, expected);
    }

    // 不信任代理提供的客户端 IP。经过本机反代时也需要显式配置令牌。
    const loopback = ['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
    const localHost = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.get('host') ?? '');
    const proxied = req.app.get('trust proxy') || Object.keys(req.headers).some(
        name => /^(forwarded|via|x-forwarded-.+|x-real-ip|cf-connecting-ip|true-client-ip)$/.test(name),
    );
    return loopback && localHost && !proxied;
}

function positiveInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function resolveCutoffKey(body: Request['body']) {
    const { mainServer: server, eventId, tier } = body ?? {};
    if (!serverList.includes(server) || !positiveInteger(eventId) || !positiveInteger(tier)
        || !tierListOfServer[Server[server]].includes(tier)) return null;
    const event = mainAPI['events']?.[eventId];
    const startAt = Number(event?.startAt?.[server]);
    const endAt = Number(event?.endAt?.[server]);
    if (!positiveInteger(startAt) || !positiveInteger(endAt) || endAt <= startAt) return null;
    return { server, eventId, tier, startAt, endAt };
}

router.post('/append', middleware, async (req, res, next) => {
    res.locals.skipErrorPage = true;
    if (!allowCutoffWrite(req)) {
        return res.status(401).json({ status: 'failed', data: '档线写入认证失败' });
    }
    const key = resolveCutoffKey(req.body);
    const { pt, time } = req.body ?? {};
    const now = Date.now();
    const schedule = key?.server === Server.cn ? getCurrentEvents(mainAPI['events'], now)[Server.cn] : undefined;
    if (!key || !positiveInteger(pt) || !positiveInteger(time)
        || time < key.startAt || time > now || now >= key.endAt
        || (schedule && schedule.current?.eventId !== key.eventId)) {
        return res.status(400).json({ status: 'failed', data: '活动、档线、PT 或时间无效' });
    }
    try {
        const appended = await appendCutoffPoint({ ...key, nextStartAt: schedule?.next?.startAt }, { time, ep: pt });
        if (appended === null) {
            const data = key.server === Server.cn
                ? '时间和 PT 不能倒退，重复时间的 PT 必须一致'
                : '时间和 PT 必须同时递增，重复时间的 PT 必须一致';
            return res.status(409).json({ status: 'failed', data });
        }
        return res.json({ status: 'success', data: { appended } });
    } catch (error) {
        next(error);
    }
});

router.post('/latest', middleware, async (req, res, next) => {
    res.locals.skipErrorPage = true;
    const key = resolveCutoffKey(req.body);
    if (!key) return res.status(400).json({ status: 'failed', data: '活动或档线无效' });
    try {
        const point = Date.now() < key.startAt ? null : await latestCutoffPoint(key);
        return res.json({ status: 'success', data: point ? { time: point.time, pt: point.ep } : null });
    } catch (error) {
        next(error);
    }
});

function isTierInput(value: any): boolean {
    if (typeof value === 'number') {
        return Number.isInteger(value);
    }
    return typeof value === 'string' && tierPattern.test(value.trim());
}

router.post(
    '/add',
    [
        body('mainServer').custom(isServer),
        body('tier').custom(isTierInput),
        body('eventId').optional({ nullable: true }).isInt({ min: 1 }),
    ],
    middleware,
    async (req: Request, res: Response) => {
        const { mainServer, tier, eventId } = req.body;

        try {
            const result = await commandAddCutoffCache(
                getServerByServerId(mainServer),
                tier,
                eventId == null ? undefined : Number(eventId),
            );
            res.send(listToBase64(result));
        }
        catch (e) {
            console.log(e);
            res.status(500).send({ status: 'failed', data: '内部错误' });
        }
    },
);

router.post(
    '/del',
    [
        body('id').isString().matches(cacheIdPattern),
    ],
    middleware,
    async (req: Request, res: Response) => {
        try {
            const result = await commandDelCutoffCache(req.body.id);
            res.send(listToBase64(result));
        }
        catch (e) {
            console.log(e);
            res.status(500).send({ status: 'failed', data: '内部错误' });
        }
    },
);

router.post(
    '/status',
    middleware,
    (_req: Request, res: Response) => {
        try {
            res.send(listToBase64(commandCutoffCacheStatus()));
        }
        catch (e) {
            console.log(e);
            res.status(500).send({ status: 'failed', data: '内部错误' });
        }
    },
);

router.post(
    '/refresh',
    [
        body('eventId').optional({ nullable: true }).isInt({ min: 1 }),
    ],
    middleware,
    async (req: Request, res: Response) => {
        const { eventId } = req.body ?? {};
        try {
            const result = await commandRefreshCnCutoffCache(
                eventId == null ? undefined : Number(eventId),
            );
            res.send(listToBase64(result));
        } catch (e) {
            console.log(e);
            res.status(500).send({ status: 'failed', data: '内部错误' });
        }
    },
);

export async function commandAddCutoffCache(
    mainServer: Server,
    tierInput: string | number,
    eventId?: number,
): Promise<Array<Buffer | string>> {
    const tier = parseTierInput(tierInput);
    if (tier == null) {
        return ['错误: 档线格式无效，请使用纯数字或T加数字，例如 1000 或 T1000'];
    }

    if (!tierListOfServer[Server[mainServer]].includes(tier)) {
        return [`错误: ${serverNameFullList[mainServer]}不支持档线T${tier}`];
    }

    const resolvedEventId = eventId == null ? resolveDefaultEventId(mainServer) : Number(eventId);
    if (resolvedEventId == null) {
        return ['错误: 当前没有可用的活动'];
    }

    const availability = getEventAvailability(mainServer, resolvedEventId);
    if (availability === 'not_exist') {
        return [`错误: 活动ID${resolvedEventId}不存在`];
    }
    if (availability === 'ended') {
        return ['错误: 仅允许添加正在举办/未举办的活动'];
    }

    await addSubscriptCache(mainServer, resolvedEventId, tier);
    const id = makeSubscriptCacheKey(mainServer, resolvedEventId, tier, subscriptCacheTtlSeconds);
    return [
        `预热档线添加成功，预热的档线为${serverNameFullList[mainServer]}T${tier}，活动ID${resolvedEventId}，预热ID为${id}`,
    ];
}

export async function commandDelCutoffCache(id: string): Promise<Array<Buffer | string>> {
    const match = cacheIdPattern.exec(id);
    if (!match) {
        return ['错误: 预热ID格式无效'];
    }

    const server = Number(match[1]) as Server;
    const eventId = Number(match[2]);
    const tier = Number(match[3]);
    const cacheTtl = Number(match[4]);

    // 兼容升级前发出的 D60 预热 ID。
    if (!serverList.includes(server) || (cacheTtl !== subscriptCacheTtlSeconds && cacheTtl !== 60)) {
        return ['错误: 不支持的预热ID'];
    }

    await delSubscriptCache(server, eventId, tier);
    return ['删除档线成功'];
}

export function commandCutoffCacheStatus(): string[] {
    const statusList = readSubscriptCacheStatusTotal();
    const result = ['当前档线缓存订阅列表：'];

    for (const status of statusList) {
        result.push(
            `${serverNameFullList[status.server]} ${status.eventId}T${status.tier} （${status.id}） 上次缓存时间：${formatCacheTime(status.prevUpdate)}`,
        );
    }

    return [result.join('\n')];
}

export async function commandRefreshCnCutoffCache(eventId?: number): Promise<Array<Buffer | string>> {
    if (eventId !== undefined) {
        const event = new Event(eventId);
        if (!event.isExist) {
            return [`错误: 活动ID${eventId}不存在`];
        }
    }
    const summary = await runCnCacheForceRefresh({ trigger: 'manual', eventId });
    if (summary.skippedReason === 'cooldown') {
        return [`国服缓存刚刚已强制刷新，请 ${summary.cooldownRemainingSeconds ?? 1} 秒后再试`];
    }
    const lines = [
        `国服档线缓存强制刷新完成（耗时 ${(summary.durationMs / 1000).toFixed(1)}s）`,
        `活动: ${summary.eventIds.length ? summary.eventIds.join(', ') : '无'}${summary.monthlyIds.length ? ` | 月榜: ${summary.monthlyIds.join(', ')}` : ''}`,
        `拉取任务: 成功 ${summary.succeededTasks}/${summary.totalTasks}${summary.failedTasks ? `，失败 ${summary.failedTasks}` : ''}`,
        `内存缓存: 临时缓存 ${summary.tempCaches.refreshed}/${summary.tempCaches.total} | 预热订阅 ${summary.subscriptCaches.refreshed}/${summary.subscriptCaches.total}`,
    ];
    return [lines.join('\n')];
}

function formatCacheTime(timestamp: number): string {
    if (!Number.isFinite(timestamp) || timestamp <= 0) {
        return '未知';
    }

    const date = new Date(timestamp);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const seconds = String(date.getSeconds()).padStart(2, '0');
    return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

function parseTierInput(tierInput: string | number): number | null {
    const match = tierPattern.exec(String(tierInput).trim());
    if (!match) {
        return null;
    }
    return Number(match[1]);
}

function resolveDefaultEventId(server: Server): number | undefined {
    const schedule = getCurrentEvents(mainAPI['events'] ?? {}).find(row => row.server === server);
    return schedule?.current?.eventId ?? schedule?.next?.eventId ?? getDefaultCutoffEventId(server);
}

function getEventAvailability(
    server: Server,
    eventId: number,
): 'not_exist' | 'not_start' | 'in_progress' | 'ended' {
    const event = new Event(eventId);
    if (!event.isExist) {
        return 'not_exist';
    }

    const now = Date.now();
    const startAt = event.startAt[server];
    const endAt = event.endAt[server];

    if (endAt != null && Number(endAt) <= now) {
        return 'ended';
    }
    if (startAt != null && Number(startAt) > now) {
        return 'not_start';
    }
    if (startAt == null && endAt == null) {
        return 'not_start';
    }

    return 'in_progress';
}

export { router as cutoffCacheRouter };
