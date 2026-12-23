import { createHash, randomUUID } from 'node:crypto';
import { Logger, Universal, type Context, type Session } from 'koishi';
import { reminderKey, reminderTarget, sendReminder, type ReminderTarget } from './reminder';
import { Server, serverNameFullList, tierListOfServer } from './config';
import { parseTierInput } from './commands/tierAlias';

interface EventWindow {
    eventId: number;
    startAt: number;
    endAt: number;
}

interface Reading {
    time: number;
    pt: number;
}

interface CutoffSource {
    currentEvent(server: number): Promise<EventWindow | null>;
    latest(server: number, eventId: number, tier: number): Promise<Reading | null>;
    onPoint(callback: (point: Reading & { server: number, eventId: number, tier: number }) => void): () => void;
}

interface CutoffWatchRule extends EventWindow, ReminderTarget {
    id: string;
    revision: string;
    server: number;
    tier: number;
    threshold: number;
    sendingUntil: number;
}

declare module 'koishi' {
    interface Tables {
        cutoff_watch_rule: CutoffWatchRule;
    }
}

const table = 'cutoff_watch_rule';
const pollInterval = 300_000;
const logger = new Logger('tsugu-cutoff-watch');

function parseThreshold(input: string) {
    const match = /^(\d+)(?:\.(\d+))?([wk])?$/i.exec(input);
    if (!match) return;
    const unit = match[3]?.toLowerCase();
    const digits = unit === 'w' ? 4 : unit === 'k' ? 3 : 0;
    // Shift the decimal point as text to avoid rounding fractional PT or losing precision.
    const fraction = (match[2] ?? '').replace(/0+$/, '');
    if (fraction.length > digits) return;
    const pt = Number(match[1] + fraction.padEnd(digits, '0'));
    if (Number.isSafeInteger(pt) && pt > 0) return pt;
}

export function registerCutoffWatch(
    ctx: Context,
    source: CutoffSource,
    resolveServer: (session: Session, serverName?: string) => Promise<number>,
) {
    ctx.model.extend(table, {
        id: { type: 'string', length: 64 },
        revision: { type: 'string', length: 36 },
        platform: 'string', botSelfId: 'string', guildId: 'string', channelId: 'string',
        direct: 'boolean', userId: 'string', mentionId: 'string',
        server: 'unsigned', eventId: 'unsigned', tier: 'unsigned',
        // 毫秒时间和阈值都可能超过 32 位整数的上限。
        startAt: 'double', endAt: 'double', threshold: 'double', sendingUntil: 'double',
    }, { primary: 'id', indexes: [['server', 'eventId', 'tier'], ['platform', 'userId'], 'endAt'] });

    // 规则以数据库为准。内存只合并相同查询并记录已收到的数据时间。
    const pending = new Map<string, Promise<Reading | null>>();
    const deliveriesInProgress = new Map<string, Promise<void>>();
    const lastTime = new Map<string, number>();
    let timer: NodeJS.Timeout;
    let wakeAt = Infinity;
    let disposed = false;

    // 部分 Koishi 驱动把 set / upsert 拆成读和写。只串行化数据库变更，发消息时不占用队列。
    let writes = Promise.resolve();
    function write<T>(task: () => Promise<T>): Promise<T> {
        const result = writes.then(task);
        writes = result.then(() => {}, () => {});
        return result;
    }

    async function deliver(rules: CutoffWatchRule[], pt: number) {
        const target = rules[0];
        const bot = ctx.bots.find(bot => bot.platform === target.platform && bot.selfId === target.botSelfId);
        if (!bot || disposed || (bot.status != null && bot.status !== Universal.Status.ONLINE)) return;

        // 同一次命中的同群成员整体领取，避免两次并发更新把群消息拆开。
        const claimed = await write(async () => {
            const rows: CutoffWatchRule[] = [];
            const now = Date.now();
            for (const rule of rules) {
                const result = await ctx.database.set(table, {
                    id: rule.id, revision: rule.revision, sendingUntil: { $lte: now }, endAt: { $gt: now },
                }, { sendingUntil: now + pollInterval });
                if (result.matched) rows.push(rule);
            }
            return rows;
        });
        if (!claimed.length) return;
        // 发送过程中用户可能已经修改了阈值，不能误删新版本。
        const selection = {
            id: { $in: claimed.map(row => row.id) },
            revision: { $in: claimed.map(row => row.revision) },
        };
        const release = () => write(() => ctx.database.set(table, selection, { sendingUntil: 0 }));
        if (disposed || Date.now() >= target.endAt) {
            await release();
            return;
        }
        const message = `${serverNameFullList[target.server]} T${target.tier} 已经超过警告值，目前${pt} pt，请及时上线检查`;
        try {
            await sendReminder(bot, target, claimed.map(row => row.mentionId), message);
        } catch {
            await release();
            logger.warn('盯线通知发送失败，将在下次检查时重试');
            return;
        }
        await write(() => ctx.database.remove(table, selection));
    }

    function key(server: number, eventId: number, tier: number) {
        return `${server}:${eventId}:${tier}`;
    }

    function accept(server: number, eventId: number, tier: number, point: Reading) {
        const stream = key(server, eventId, tier);
        // 先把同一条读数发给所有命中者，再处理这个档位的下一次更新。
        const run = () => dispatch(stream, server, eventId, tier, point);
        const previous = deliveriesInProgress.get(stream) ?? Promise.resolve();
        const task = previous.then(run, run).finally(() => {
            if (deliveriesInProgress.get(stream) === task) deliveriesInProgress.delete(stream);
        });
        deliveriesInProgress.set(stream, task);
        return task;
    }

    async function dispatch(stream: string, server: number, eventId: number, tier: number, point: Reading) {
        const now = Date.now();
        if (disposed || !Number.isSafeInteger(point.time) || point.time < (lastTime.get(stream) ?? 0)
            || point.time > now || !Number.isSafeInteger(point.pt) || point.pt <= 0) return;
        lastTime.set(stream, point.time);
        const rows = await ctx.database.get(table, {
            server, eventId, tier, threshold: { $lt: point.pt }, sendingUntil: { $lte: now },
            startAt: { $lte: point.time }, endAt: { $gt: now },
        });
        const deliveries = new Map<string, CutoffWatchRule[]>();
        for (const row of rows) {
            const destination = reminderKey(row);
            if (!deliveries.has(destination)) deliveries.set(destination, []);
            deliveries.get(destination)!.push(row);
        }
        for (const group of deliveries.values()) await deliver(group, point.pt);
    }

    async function refresh(server: number, eventId: number, tier: number) {
        const stream = key(server, eventId, tier);
        let request = pending.get(stream);
        if (!request) {
            request = source.latest(server, eventId, tier).finally(() => pending.delete(stream));
            pending.set(stream, request);
        }
        try {
            const point = await request;
            if (point) await accept(server, eventId, tier, point);
        } catch {
            logger.warn('获取盯线数据失败，将在下次检查时重试');
        }
    }

    function schedule(deadline: number) {
        if (disposed || wakeAt <= deadline) return;
        clearTimeout(timer);
        wakeAt = deadline;
        timer = setTimeout(scan, Math.max(0, deadline - Date.now()));
        timer.unref?.();
    }

    async function scan() {
        if (disposed) return;
        wakeAt = Infinity;
        const now = Date.now();
        schedule(now + pollInterval);
        try {
            await write(() => ctx.database.remove(table, { endAt: { $lte: now } }));
            const rows = await ctx.database.get(table, {}, ['server', 'eventId', 'tier', 'endAt']);
            if (disposed) return;
            const streams = new Map(rows.map(row => [key(row.server, row.eventId, row.tier), row]));
            for (const stream of lastTime.keys()) if (!streams.has(stream)) lastTime.delete(stream);
            for (const row of rows) schedule(row.endAt);
            // latest 会先按服务器的活动起止时间核对当期，重启时也会立即补查。
            await Promise.all([...streams.values()].map(row => refresh(row.server, row.eventId, row.tier)));
        } catch {
            logger.warn('读取盯线规则失败，将稍后重试');
            schedule(Date.now() + 60_000);
        }
    }

    const unsubscribe = source.onPoint(point => {
        void accept(point.server, point.eventId, point.tier, point)
            .catch(() => logger.warn('检查盯线规则失败，将在下次检查时重试'));
    });
    ctx.on?.('ready', scan);
    ctx.on?.('dispose', () => {
        disposed = true;
        clearTimeout(timer);
        unsubscribe();
    });

    async function resolve(session: Session, tierText: string, serverName?: string) {
        const recipient = reminderTarget(session);
        if (!recipient) return '未能识别盯线提醒的发送对象。';
        const tier = parseTierInput(tierText);
        if (tier === undefined) return '请输入档位数字，例如 1000、T1000、1b 或 1k。';
        const server = await resolveServer(session, serverName);
        const tiers = tierListOfServer[Server[server]];
        if (!tiers) return '服务器名未能匹配任何服务器。';
        const label = `${serverNameFullList[server]} T${tier}`;
        if (!tiers.includes(tier)) return `${label} 不支持盯线。可用档位为 ${tiers.join('、')}。`;
        const { platform, botSelfId, direct, guildId, channelId, userId } = recipient;
        const id = createHash('sha256')
            .update(JSON.stringify([platform, botSelfId, direct, guildId, channelId, userId, server, tier]))
            .digest('hex');
        return { recipient, server, tier, label, id };
    }

    async function start(session: Session, tierText: string, thresholdText: string, serverName?: string) {
        const threshold = parseThreshold(thresholdText);
        if (!threshold) return '警告值必须是正整数 PT，可写为 380w、3800k 或 3800000。';
        const target = await resolve(session, tierText, serverName);
        if (typeof target === 'string') return target;
        const { server, tier, id, recipient, label } = target;
        let event: EventWindow | null;
        try {
            event = await source.currentEvent(server);
        } catch {
            return '获取当前活动时间失败，请稍后重试。';
        }
        if (disposed) return;
        const now = Date.now();
        if (!event || !(event.startAt <= now && now < event.endAt)) {
            return `${serverNameFullList[server]}当前没有正在进行的活动，无法盯线。`;
        }

        const revision = randomUUID();
        const result = await write(async () => {
            // 与写入放在同一队列，群聊、私聊同时请求也只能有一方成功。
            const active = await ctx.database.get(table, {
                platform: recipient.platform, userId: recipient.userId,
                startAt: { $lte: now }, endAt: { $gt: now },
            }, ['id', 'eventId', 'direct', 'server', 'tier']);
            const conflicts = active.filter(row => row.direct !== recipient.direct);
            if (conflicts.length) {
                if (!recipient.direct) return { hint: '你已在好友私聊设置盯线，请先在私聊中发送「取消盯线 档位 服务器」，再在本群设置。' };
                const commands = [...new Set(conflicts.map(row => `「取消盯线 ${row.tier} ${serverNameFullList[row.server]}」`))];
                return { hint: `你已在群聊设置盯线，请先在原群聊发送${commands.join('、')}，再在好友私聊设置。` };
            }
            await ctx.database.upsert(table, [{
                id, revision, ...recipient, server, tier, threshold, sendingUntil: 0,
                eventId: event.eventId, startAt: event.startAt, endAt: event.endAt,
            }]);
            return { replaced: active.some(row => row.id === id && row.eventId === event.eventId) };
        });
        if (result.hint) return result.hint;
        schedule(Math.min(event.endAt, Date.now() + pollInterval));
        await refresh(server, event.eventId, tier);
        const [saved] = await ctx.database.get(table, { id, revision, sendingUntil: 0 }, ['id']);
        if (disposed || !saved || Date.now() >= event.endAt) return;
        return `已${result.replaced ? '更新' : '设置'}${label} 盯线，活动 ${event.eventId} 的档线超过 ${threshold} pt 时提醒一次，活动结束自动停止。`;
    }

    async function cancel(session: Session, tierText: string, serverName?: string) {
        const target = await resolve(session, tierText, serverName);
        if (typeof target === 'string') return target;
        const { id, label } = target;
        const result = await write(() => ctx.database.remove(table, { id }));
        if (!result.removed) return `你在当前会话中没有${label} 盯线提醒。`;
        return `已取消${label} 盯线提醒。`;
    }

    return { start, cancel };
}
