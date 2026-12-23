import pLimit from 'p-limit';
import { isMainThread } from 'node:worker_threads';
import {
    getCutoffEventTopData,
    getCutoffMonthlyTrackerData,
    getCutoffSongTrackerData,
    getCutoffTrackerData,
    getCutoffTrackerTopData,
} from '@/api/cutoffDataSource';
import { markCnCutoffFullRefresh } from '@/api/downloader';
import { songCutoffTiers } from '@/api/songCutoffData';
import { tierListOfServer } from '@/config';
import { logger } from '@/logger';
import { forceRefreshCnSubscriptCaches } from '@/types/CutoffCacheSystem';
import { forceRefreshCnCutoffTempCaches } from '@/types/CutoffPoints';
import {
    Event,
    getCurrentOrLatestEndedEventId,
    getDefaultCutoffEventId,
    getLatestEndedEventId,
    getResolvedEventTimeWindow,
    hasSongRanking,
} from '@/types/Event';
import {
    getMonthlyRankingTimeRange,
    getPresentMonthlyRankingId,
    MONTHLY_TIER_LIST,
} from '@/types/monthlyRankingPeriod';
import { Server } from '@/types/Server';

export const CN_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;
export const CN_DAILY_REFRESH_HOUR = 4;
export const RECENT_ENDED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const MANUAL_REFRESH_COOLDOWN_MS = 15_000;

const DAY_MS = 24 * 60 * 60 * 1000;
const inFlightRefreshes = new Map<string, Promise<CnCacheRefreshSummary>>();
const lastManualRefreshCompletedAt = new Map<string, number>();
let schedulerController: { stop: () => void } | null = null;

export interface CnCacheRefreshSummary {
    trigger: 'schedule' | 'manual';
    startedAt: number;
    finishedAt: number;
    durationMs: number;
    watermarkMs: number;
    eventIds: number[];
    monthlyIds: number[];
    totalTasks: number;
    succeededTasks: number;
    failedTasks: number;
    memoryCleared: {
        evictedMemoryEntries: number;
        clearedFullSyncEntries: number;
    };
    tempCaches: { total: number; refreshed: number; failed: number };
    subscriptCaches: { total: number; refreshed: number; failed: number };
    skippedReason?: 'cooldown';
    cooldownRemainingSeconds?: number;
}

export function getLatestCnFourAmMs(nowMs: number = Date.now()): number {
    const cnNow = new Date(nowMs + CN_UTC_OFFSET_MS);
    const todayFourAmUtc =
        Date.UTC(cnNow.getUTCFullYear(), cnNow.getUTCMonth(), cnNow.getUTCDate(), CN_DAILY_REFRESH_HOUR, 0, 0, 0)
        - CN_UTC_OFFSET_MS;
    return nowMs >= todayFourAmUtc ? todayFourAmUtc : todayFourAmUtc - DAY_MS;
}

export function getNextCnFourAmMs(nowMs: number = Date.now()): number {
    const cnNow = new Date(nowMs + CN_UTC_OFFSET_MS);
    const todayFourAmUtc =
        Date.UTC(cnNow.getUTCFullYear(), cnNow.getUTCMonth(), cnNow.getUTCDate(), CN_DAILY_REFRESH_HOUR, 0, 0, 0)
        - CN_UTC_OFFSET_MS;
    return nowMs < todayFourAmUtc ? todayFourAmUtc : todayFourAmUtc + DAY_MS;
}

export function getMsUntilNextCnFourAm(nowMs: number = Date.now()): number {
    return Math.max(1, getNextCnFourAmMs(nowMs) - nowMs);
}

function resolveTargetCnEventIds(nowMs: number, explicitEventId?: number): number[] {
    if (explicitEventId !== undefined) {
        return [explicitEventId];
    }
    const candidates = new Set<number>();
    for (const id of [
        getCurrentOrLatestEndedEventId(Server.cn, nowMs),
        getDefaultCutoffEventId(Server.cn, nowMs),
        getLatestEndedEventId(Server.cn, nowMs),
    ]) {
        if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) {
            candidates.add(id);
        }
    }
    const targets: number[] = [];
    for (const eventId of candidates) {
        const event = new Event(eventId);
        if (!event.isExist) continue;
        const win = getResolvedEventTimeWindow(event, Server.cn);
        const endAt = win?.endAt ?? event.endAt?.[Server.cn];
        if (typeof endAt === 'number' && Number.isFinite(endAt) && endAt > 0) {
            if (endAt >= nowMs || nowMs - endAt <= RECENT_ENDED_WINDOW_MS) {
                targets.push(eventId);
            }
        } else {
            targets.push(eventId);
        }
    }
    return targets.sort((a, b) => a - b);
}

function resolveTargetCnMonthlyIds(nowMs: number): number[] {
    const present = getPresentMonthlyRankingId(Server.cn, nowMs);
    if (!present) return [];
    const ids = [present];
    if (present > 1) {
        const prev = present - 1;
        const prevRange = getMonthlyRankingTimeRange(Server.cn, prev);
        if (prevRange && nowMs - prevRange.endAt <= RECENT_ENDED_WINDOW_MS) {
            ids.unshift(prev);
        }
    }
    return ids;
}

async function resolveEventSongIds(event: Event): Promise<number[]> {
    if (event.eventType === 'medley') return [];
    let ids = event.getSongIds(Server.cn);
    if (!ids.length) ids = event.getSongIds(Server.jp);
    if (!ids.length) {
        try {
            await event.initFull(true);
            ids = event.getSongIds(Server.cn);
            if (!ids.length) ids = event.getSongIds(Server.jp);
        } catch {
            // ignore metadata fetch failure
        }
    }
    return ids;
}

function buildEmptyCooldownSummary(
    nowMs: number,
    remainingMs: number,
): CnCacheRefreshSummary {
    return {
        trigger: 'manual',
        startedAt: nowMs,
        finishedAt: nowMs,
        durationMs: 0,
        watermarkMs: 0,
        eventIds: [],
        monthlyIds: [],
        totalTasks: 0,
        succeededTasks: 0,
        failedTasks: 0,
        memoryCleared: { evictedMemoryEntries: 0, clearedFullSyncEntries: 0 },
        tempCaches: { total: 0, refreshed: 0, failed: 0 },
        subscriptCaches: { total: 0, refreshed: 0, failed: 0 },
        skippedReason: 'cooldown',
        cooldownRemainingSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
    };
}

export async function runCnCacheForceRefresh(options: {
    trigger?: 'schedule' | 'manual';
    eventId?: number;
    nowMs?: number;
    concurrency?: number;
    ignoreCooldown?: boolean;
} = {}): Promise<CnCacheRefreshSummary> {
    const trigger = options.trigger ?? 'manual';
    const key = options.eventId !== undefined ? String(options.eventId) : 'all';
    const existing = inFlightRefreshes.get(key);
    if (existing) {
        return existing;
    }

    const nowMs = options.nowMs ?? Date.now();
    if (trigger === 'manual' && !options.ignoreCooldown) {
        const lastCompleted = lastManualRefreshCompletedAt.get(key) ?? 0;
        const elapsed = nowMs - lastCompleted;
        if (lastCompleted > 0 && elapsed >= 0 && elapsed < MANUAL_REFRESH_COOLDOWN_MS) {
            return buildEmptyCooldownSummary(nowMs, MANUAL_REFRESH_COOLDOWN_MS - elapsed);
        }
    }

    const task = (async (): Promise<CnCacheRefreshSummary> => {
        const startedAt = nowMs;
        const cleared = markCnCutoffFullRefresh(startedAt);
        const eventIds = resolveTargetCnEventIds(startedAt, options.eventId);
        const monthlyIds = options.eventId !== undefined ? [] : resolveTargetCnMonthlyIds(startedAt);
        const limit = pLimit(Math.max(1, Math.min(16, Math.floor(options.concurrency ?? 4))));

        let totalTasks = 0;
        let succeededTasks = 0;
        let failedTasks = 0;
        const jobs: Array<Promise<void>> = [];

        const enqueue = (label: string, fn: () => Promise<unknown>) => {
            totalTasks++;
            jobs.push(limit(async () => {
                try {
                    const res = await fn();
                    if (res != null) succeededTasks++;
                    else failedTasks++;
                } catch (error) {
                    failedTasks++;
                    logger('cnDailyCacheRefresh', `刷新失败 ${label}: ${error instanceof Error ? error.message : String(error)}`);
                }
            }));
        };

        for (const eventId of eventIds) {
            const event = new Event(eventId);
            const endAt = event.isExist
                ? (getResolvedEventTimeWindow(event, Server.cn)?.endAt ?? event.endAt?.[Server.cn] ?? undefined)
                : undefined;

            for (const tier of tierListOfServer.cn) {
                enqueue(`event=${eventId} T${tier}`, () =>
                    getCutoffTrackerData({
                        server: Server.cn,
                        eventId,
                        tier,
                        endAt,
                        forceFullRefresh: true,
                        validateFreshness: false,
                    }),
                );
            }

            enqueue(`event=${eventId} eventTop`, () =>
                getCutoffEventTopData({
                    server: Server.cn,
                    eventId,
                    interval: 0,
                    endAt,
                    forceFullRefresh: true,
                }),
            );

            if (event.isExist && hasSongRanking(event.eventType)) {
                for (const tier of songCutoffTiers) {
                    enqueue(`song event=${eventId} T${tier}`, () =>
                        getCutoffSongTrackerData({
                            server: Server.cn,
                            eventId,
                            tier,
                            endAt,
                            forceFullRefresh: true,
                            rtLevel: 2,
                        }),
                    );
                }

                if (event.eventType === 'medley') {
                    enqueue(`songTop event=${eventId} song=0`, () =>
                        getCutoffTrackerTopData({
                            server: Server.cn,
                            eventId,
                            type: 'song',
                            endAt,
                            forceFullRefresh: true,
                            rtLevel: 2,
                        }),
                    );
                    enqueue(`songTop event=${eventId} medley`, () =>
                        getCutoffTrackerTopData({
                            server: Server.cn,
                            eventId,
                            type: 'medley',
                            endAt,
                            forceFullRefresh: true,
                            rtLevel: 2,
                        }),
                    );
                } else {
                    const songIds = await resolveEventSongIds(event);
                    for (const songId of songIds) {
                        enqueue(`songTop event=${eventId} song=${songId}`, () =>
                            getCutoffTrackerTopData({
                                server: Server.cn,
                                eventId,
                                type: 'song',
                                songId,
                                endAt,
                                forceFullRefresh: true,
                                rtLevel: 2,
                            }),
                        );
                    }
                }
            }
        }

        for (const monthlyId of monthlyIds) {
            const range = getMonthlyRankingTimeRange(Server.cn, monthlyId);
            for (const tier of MONTHLY_TIER_LIST) {
                enqueue(`monthly=${monthlyId} T${tier}`, () =>
                    getCutoffMonthlyTrackerData({
                        server: Server.cn,
                        eventId: monthlyId,
                        tier,
                        endAt: range?.endAt,
                        forceFullRefresh: true,
                    }),
                );
            }
            enqueue(`monthlyTop=${monthlyId}`, () =>
                getCutoffTrackerTopData({
                    server: Server.cn,
                    eventId: monthlyId,
                    type: 'monthly',
                    endAt: range?.endAt,
                    forceFullRefresh: true,
                    rtLevel: 2,
                }),
            );
        }

        await Promise.all(jobs);

        const filter = options.eventId !== undefined ? { eventId: options.eventId } : undefined;
        const [tempCaches, subscriptCaches] = await Promise.all([
            forceRefreshCnCutoffTempCaches(filter),
            forceRefreshCnSubscriptCaches(filter),
        ]);

        const finishedAt = options.nowMs !== undefined ? options.nowMs : Date.now();
        const summary: CnCacheRefreshSummary = {
            trigger,
            startedAt,
            finishedAt,
            durationMs: Math.max(0, finishedAt - startedAt),
            watermarkMs: cleared.floorMs,
            eventIds,
            monthlyIds,
            totalTasks,
            succeededTasks,
            failedTasks,
            memoryCleared: {
                evictedMemoryEntries: cleared.evictedMemoryEntries,
                clearedFullSyncEntries: cleared.clearedFullSyncEntries,
            },
            tempCaches,
            subscriptCaches,
        };

        if (trigger === 'manual') {
            lastManualRefreshCompletedAt.set(key, finishedAt);
        }

        logger(
            'cnDailyCacheRefresh',
            `[${trigger}] 国服缓存强制刷新完成: 活动=${eventIds.join(',') || '无'} 月榜=${monthlyIds.join(',') || '无'} 成功=${succeededTasks}/${totalTasks} 失败=${failedTasks} 临时缓存=${tempCaches.refreshed}/${tempCaches.total} 预热=${subscriptCaches.refreshed}/${subscriptCaches.total} 耗时=${summary.durationMs}ms`,
        );

        return summary;
    })().finally(() => {
        if (inFlightRefreshes.get(key) === task) {
            inFlightRefreshes.delete(key);
        }
    });

    inFlightRefreshes.set(key, task);
    return task;
}

export function startCnDailyCacheRefreshSchedule(options: {
    onRefresh?: () => Promise<unknown>;
    nowProvider?: () => number;
} = {}): { stop: () => void } {
    if (!isMainThread || process.env.CN_DAILY_CACHE_REFRESH === 'false') {
        return { stop: () => {} };
    }
    if (schedulerController) {
        return schedulerController;
    }

    let stopped = false;
    let timer: NodeJS.Timeout | null = null;
    const nowFn = options.nowProvider ?? Date.now;
    const runRefresh = options.onRefresh ?? (() => runCnCacheForceRefresh({ trigger: 'schedule' }));

    const scheduleFrom = (referenceMs: number) => {
        if (stopped) return;
        const targetTime = referenceMs + getMsUntilNextCnFourAm(referenceMs);

        const waitUntilTarget = () => {
            if (stopped) return;
            const remaining = targetTime - nowFn();
            if (remaining > 50) {
                timer = setTimeout(waitUntilTarget, remaining);
                timer.unref?.();
                return;
            }
            scheduleFrom(targetTime + 60_000);
            void runRefresh().catch(error => {
                logger('cnDailyCacheRefresh', `定时刷新失败: ${error instanceof Error ? error.message : String(error)}`);
            });
        };

        const initialWait = Math.max(1, targetTime - nowFn());
        timer = setTimeout(waitUntilTarget, initialWait);
        timer.unref?.();
    };

    const nextRunMs = getNextCnFourAmMs(nowFn());
    scheduleFrom(nowFn());

    logger(
        'cnDailyCacheRefresh',
        `国服每日凌晨 04:00 (UTC+8) 强制刷新任务已启动，下次执行: ${new Date(nextRunMs + CN_UTC_OFFSET_MS).toISOString().replace('T', ' ').slice(0, 19)} UTC+8`,
    );

    const stop = () => {
        if (stopped) return;
        stopped = true;
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
        schedulerController = null;
    };

    schedulerController = { stop };
    return schedulerController;
}

export function resetCnRefreshStateForTest(): void {
    inFlightRefreshes.clear();
    lastManualRefreshCompletedAt.clear();
    if (schedulerController) {
        schedulerController.stop();
    }
}
