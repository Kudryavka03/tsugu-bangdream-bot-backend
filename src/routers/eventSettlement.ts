import { timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import express from 'express';
import { projectRoot } from '@/config';
import { fetchSettlementPlayerProfile } from '@/eventSettlement/playerProfiles';
import { EventSettlementStore, type EventSettlementPlayerSnapshot, type EventSettlementRecord } from '@/eventSettlement/store';
import { logger } from '@/logger';
import { middleware } from '@/routers/middleware';
import { listToBase64 } from '@/routers/utils';
import { Event, getLatestEndedEventId } from '@/types/Event';
import { Server } from '@/types/Server';
import { drawEventSettlement } from '@/view/eventSettlement';

const registrationWindow = 3 * 24 * 60 * 60 * 1000;

function isGroupId(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\s\p{Cc}]/u.test(value);
}

function isPositiveInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function findSettlementEvent(eventId: number | undefined, now: number): Event | string {
    const selectedId = eventId ?? getLatestEndedEventId(Server.cn, now);
    if (selectedId === undefined) return '暂无已收官的国服活动。';

    const event = new Event(selectedId);
    const startAt = event.startAt?.[Server.cn];
    const endAt = event.endAt?.[Server.cn];
    if (startAt == null || endAt == null || !Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt < startAt) {
        return `找不到国服活动 #${selectedId} 的实际排期。`;
    }
    if (endAt > now) return `国服活动 #${selectedId} 尚未结束。`;
    return event;
}

function getGroupTitle(value: unknown, groupId: string): string {
    const title = typeof value === 'string' ? value.replace(/[\s\p{Cc}]+/gu, ' ').trim() : '';
    if (title) return Array.from(title).slice(0, 210).join('');

    const nativeGroupId = groupId.slice(groupId.indexOf(':') + 1) || groupId;
    return `本群（${Array.from(nativeGroupId).slice(0, 128).join('')}）`;
}

export function createEventSettlementRouter(
    dataDirectory = process.env.EVENT_SETTLEMENT_DATA_DIR || path.join(projectRoot, 'data', 'event-settlements'),
    token = process.env.EVENT_SETTLEMENT_TOKEN,
): express.Router {
    const router = express.Router();
    const store = new EventSettlementStore(dataDirectory);
    const expectedAuthorization = token ? Buffer.from(`Bearer ${token}`) : undefined;
    const pendingProfiles = new Map<string, Promise<EventSettlementPlayerSnapshot | undefined>>();

    async function withProfile(groupId: string, eventId: number, record: EventSettlementRecord): Promise<EventSettlementRecord> {
        if (typeof record.profile?.publishUserId === 'boolean') return record;
        const key = JSON.stringify([groupId, eventId, record.playerId]);
        let pending = pendingProfiles.get(key);
        if (!pending) {
            pending = fetchSettlementPlayerProfile(record.playerId)
                .then(profile => profile && store.saveProfile(groupId, eventId, record.playerId, profile, false))
                .finally(() => pendingProfiles.delete(key));
            pendingProfiles.set(key, pending);
        }
        const profile = await pending;
        return profile ? { ...record, profile } : record;
    }

    router.use(middleware, (req, res, next) => {
        if (expectedAuthorization) {
            const authorization = Buffer.from(req.get('Authorization') ?? '');
            if (authorization.length !== expectedAuthorization.length || !timingSafeEqual(authorization, expectedAuthorization)) {
                res.status(401).send(listToBase64(['结榜图接口认证失败。']));
                return;
            }
        }
        next();
    });

    router.post('/', async (req, res) => {
        const { groupId, playerId, ranking, pt, eventId, force = false, remove = false, refresh = false, signature } = req.body ?? {};
        const reply = (message: string) => res.send(listToBase64([message]));
        if (!isGroupId(groupId)) return reply('结榜图仅在群聊中可用。');
        if (typeof playerId !== 'string' || !/^\d{1,20}$/.test(playerId) || !/[1-9]/.test(playerId)) {
            return reply('玩家 ID 必须是 1 至 20 位数字且大于 0。');
        }
        if (eventId !== undefined && !isPositiveInteger(eventId)) return reply('活动 ID 必须是正整数。');
        if (typeof force !== 'boolean' || typeof remove !== 'boolean' || typeof refresh !== 'boolean') {
            return reply('覆盖、移除和刷新选项必须是布尔值。');
        }
        if (refresh && (remove || force || ranking !== undefined || pt !== undefined || signature !== undefined)) {
            return reply('刷新资料时只需提供玩家 ID 和可选的活动 ID。');
        }
        const registering = !remove && !refresh;
        if (registering && eventId !== undefined && !force) return reply('指定活动登记时请同时使用 --event 和 --force。');
        if (registering && (!isPositiveInteger(ranking) || !Number.isSafeInteger(pt) || pt < 0)) {
            return reply('排名必须是正整数，PT 必须是非负整数。');
        }
        if (registering && signature !== undefined && (typeof signature !== 'string'
            || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(signature) || Array.from(signature.trim()).length > 120)) {
            return reply('自定义签名限一行，最多 120 个字符。');
        }

        const now = Date.now();
        const id = playerId.replace(/^0+/, '');
        try {
            const event = findSettlementEvent(eventId, now);
            if (typeof event === 'string') return reply(event);
            const activity = `国服活动 #${event.eventId}`;
            const missingRecord = `该玩家在本群没有${activity}的结榜记录。`;
            if (remove) {
                return reply(await store.remove(groupId, event.eventId, id)
                    ? `已移除该玩家在${activity}的本群结榜记录。`
                    : missingRecord);
            }
            if (refresh) {
                const records = await store.list(groupId, event.eventId);
                if (!records.some(record => record.playerId === id)) return reply(missingRecord);
                const profile = await fetchSettlementPlayerProfile(id, true);
                if (!profile) return reply('暂时无法从国服上游获取玩家资料。');
                const saved = await store.saveProfile(groupId, event.eventId, id, profile, true);
                return reply(saved ? `已刷新${activity}的玩家资料。` : missingRecord);
            }
            if (eventId === undefined && now - event.endAt[Server.cn] >= registrationWindow) {
                return reply(`${activity}已超过 3 天登记期限。补录请使用 --event ${event.eventId} --force。`);
            }

            const saved = await store.upsert(groupId, event.eventId, {
                playerId: id, ranking, pt, signature: signature?.trim() || undefined,
            }, force);
            if (!saved) return reply('该玩家已在本群登记该期成绩。覆盖请使用 --force。');
            return reply(`已登记${activity}成绩。第 ${ranking} 名，${pt} PT。发送「查结榜图」可查看。`);
        } catch (error) {
            logger('eventSettlement', error);
            return res.status(500).send(listToBase64(['结榜图记录处理失败。']));
        }
    });

    router.post('/query', async (req, res) => {
        const { groupId, targetGroupId, groupTitle, eventId, compress } = req.body ?? {};
        if (!isGroupId(groupId)) return res.send(listToBase64(['查结榜图仅在群聊中可用。']));
        if (targetGroupId !== undefined && !isGroupId(targetGroupId)) return res.send(listToBase64(['指定的群号无效。']));
        if (eventId !== undefined && !isPositiveInteger(eventId)) return res.send(listToBase64(['活动 ID 必须是正整数。']));
        if (compress !== undefined && typeof compress !== 'boolean') return res.send(listToBase64(['压缩选项必须是布尔值。']));

        try {
            const event = findSettlementEvent(eventId, Date.now());
            if (typeof event === 'string') return res.send(listToBase64([event]));
            const selectedGroupId = targetGroupId ?? groupId;
            const records = await store.list(selectedGroupId, event.eventId);
            if (targetGroupId !== undefined && !records.length) {
                return res.send(listToBase64([`该群没有国服活动 #${event.eventId} 的结榜记录。`]));
            }
            const entries = await Promise.all(records.map(record => withProfile(selectedGroupId, event.eventId, record)));
            return res.send(listToBase64(await drawEventSettlement(event, entries, getGroupTitle(groupTitle, selectedGroupId), compress)));
        } catch (error) {
            logger('eventSettlement', error);
            return res.status(500).send(listToBase64(['结榜图生成失败。']));
        }
    });

    return router;
}
