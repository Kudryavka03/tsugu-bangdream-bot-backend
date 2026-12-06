import { callAPIAndCacheResponse } from '@/api/getApi';
import { getTrackerTopData, TrackerTopDataResponse } from '@/api/trackerTopData';
import { normalizeTimestamp } from '@/components/list/time';
import { HHWX_Url } from '@/config';
import { Cutoff } from '@/types/Cutoff';
import {
    getMonthlyRankingTimeRange,
    isMonthlyRankingServer,
    isMonthlyRankingTier,
} from '@/types/monthlyRankingPeriod';
import { Server } from '@/types/Server';

/** 进行中月榜：缓存末点距今超过该时长则重新拉取 */
export const MONTHLY_CUTOFF_STALE_MS = 30 * 60 * 1000;

export type MonthlyBorderResponse = {
    result: boolean;
    cutoffs: { time: number; ep: number }[];
};

export function monthlyCutoffCacheKey(server: Server, eventId: number, tier: number): string {
    return `${<number>server}:${eventId}:${tier}`;
}

export function buildMonthlyCutoffUrl(server: Server, eventId: number, tier: number): string {
    return `${HHWX_Url}/api/bandori/tracker/data?server=${<number>server}&event=${eventId}&type=monthly&tier=${tier}`;
}

export function shouldRefreshMonthlyCutoffs(
    server: Server,
    eventId: number,
    cached: MonthlyBorderResponse | undefined,
    now: number = Date.now(),
): boolean {
    if (!cached?.result || !cached.cutoffs?.length) {
        return true;
    }

    const range = getMonthlyRankingTimeRange(server, eventId);
    if (!range) {
        return true;
    }

    const lastTime = normalizeTimestamp(cached.cutoffs[cached.cutoffs.length - 1].time);
    if (lastTime >= range.endAt) {
        return false;
    }

    if (now > range.endAt) {
        return true;
    }

    return now - lastTime > MONTHLY_CUTOFF_STALE_MS;
}

export function extractRankCutoffsFromTopData(
    topData: TrackerTopDataResponse | null | undefined,
    rank: number,
): { time: number; ep: number }[] {
    if (!topData?.points?.length || rank < 1) {
        return [];
    }

    const groups = new Map<number, number[]>();
    for (const point of topData.points) {
        if (!point || point.time == null || point.value == null) continue;
        const time = normalizeTimestamp(Number(point.time));
        const value = Number(point.value);
        if (!Number.isFinite(time) || !Number.isFinite(value)) continue;
        let list = groups.get(time);
        if (!list) {
            list = [];
            groups.set(time, list);
        }
        list.push(value);
    }

    const result: { time: number; ep: number }[] = [];
    for (const [time, values] of groups.entries()) {
        if (values.length < rank) continue;
        values.sort((a, b) => b - a);
        result.push({ time, ep: values[rank - 1] });
    }
    result.sort((a, b) => a.time - b.time);
    return result;
}

async function loadMonthlyCutoffsFromCache(url: string): Promise<MonthlyBorderResponse | undefined> {
    try {
        return await callAPIAndCacheResponse(url, Infinity, 3, true) as MonthlyBorderResponse;
    } catch {
        return undefined;
    }
}

async function fetchMonthlyCutoffsRaw(
    server: Server,
    eventId: number,
    tier: number,
    forceReadCache: boolean = false,
): Promise<MonthlyBorderResponse | undefined> {
    const url = buildMonthlyCutoffUrl(server, eventId, tier);
    const cached = await loadMonthlyCutoffsFromCache(url);

    if (forceReadCache) {
        return cached?.result ? cached : undefined;
    }

    if (cached && !shouldRefreshMonthlyCutoffs(server, eventId, cached)) {
        return cached;
    }

    try {
        const fresh = await callAPIAndCacheResponse(url, 0, 3, false, 2) as MonthlyBorderResponse;
        if (fresh?.result) {
            return fresh;
        }
        return cached?.result ? cached : undefined;
    } catch {
        return cached?.result ? cached : undefined;
    }
}

export async function fetchMonthlyCutoffs(
    server: Server,
    eventId: number,
    tier: number,
    forceReadCache: boolean = false,
): Promise<MonthlyBorderResponse | undefined> {
    const data = await fetchMonthlyCutoffsRaw(server, eventId, tier, forceReadCache);
    if (data?.result && data.cutoffs?.length) {
        return data;
    }

    if ((tier === 1 || tier === 10) && !forceReadCache) {
        try {
            const topData = await getTrackerTopData({ server, eventId, type: 'monthly' });
            const extracted = extractRankCutoffsFromTopData(topData, tier);
            if (extracted.length > 0) {
                return { result: true, cutoffs: extracted };
            }
        } catch {
            // ignore fallback errors and return original response if present
        }
    }

    return data;
}

/** 并行批量获取多服月榜档线，自动按 (server, eventId, tier) 去重 */
export async function fetchMonthlyCutoffsBatch(
    requests: Array<{ server: Server; eventId: number; tier: number }>,
    forceReadCache: boolean = false,
): Promise<Map<string, MonthlyBorderResponse>> {
    const unique = new Map<string, { server: Server; eventId: number; tier: number }>();
    for (const req of requests) {
        unique.set(monthlyCutoffCacheKey(req.server, req.eventId, req.tier), req);
    }

    const entries = await Promise.all(
        [...unique.entries()].map(async ([key, { server, eventId, tier }]) => {
            const data = await fetchMonthlyCutoffsRaw(server, eventId, tier, forceReadCache);
            return [key, { server, eventId, tier, data }] as const;
        }),
    );

    const result = new Map<string, MonthlyBorderResponse>();
    const missingTopTiers = new Map<string, { server: Server; eventId: number; tiers: number[] }>();

    for (const [key, { server, eventId, tier, data }] of entries) {
        if (data?.result && data.cutoffs?.length) {
            result.set(key, data);
        } else if (data?.result) {
            result.set(key, data);
            if ((tier === 1 || tier === 10) && !forceReadCache) {
                const topKey = `${<number>server}:${eventId}`;
                const group = missingTopTiers.get(topKey) ?? { server, eventId, tiers: [] };
                group.tiers.push(tier);
                missingTopTiers.set(topKey, group);
            }
        } else if ((tier === 1 || tier === 10) && !forceReadCache) {
            const topKey = `${<number>server}:${eventId}`;
            const group = missingTopTiers.get(topKey) ?? { server, eventId, tiers: [] };
            group.tiers.push(tier);
            missingTopTiers.set(topKey, group);
        }
    }

    if (missingTopTiers.size > 0) {
        await Promise.all(
            [...missingTopTiers.values()].map(async ({ server, eventId, tiers }) => {
                try {
                    const topData = await getTrackerTopData({ server, eventId, type: 'monthly' });
                    if (!topData) return;
                    for (const tier of tiers) {
                        const extracted = extractRankCutoffsFromTopData(topData, tier);
                        if (extracted.length > 0) {
                            result.set(monthlyCutoffCacheKey(server, eventId, tier), {
                                result: true,
                                cutoffs: extracted,
                            });
                        }
                    }
                } catch {
                    // ignore topdata fallback failures
                }
            }),
        );
    }

    return result;
}

export function createMonthlyCutoff(monthlyRankingId: number, server: Server, tier: number): Cutoff | null {
    if (!isMonthlyRankingServer(server) || !isMonthlyRankingTier(tier)) {
        return null;
    }
    const range = getMonthlyRankingTimeRange(server, monthlyRankingId);
    if (!range) {
        return null;
    }
    return new Cutoff(monthlyRankingId, server, tier, {
        startAt: range.startAt,
        endAt: range.endAt,
        eventType: 'monthly',
        dataSourceName: 'HHWX',
    });
}

export async function loadMonthlyCutoffsBatch(
    requests: Array<{ monthlyRankingId: number; server: Server; tier: number }>,
    forceReadCache: boolean = false,
): Promise<Array<Cutoff | null>> {
    const cutoffs = requests.map((req) => createMonthlyCutoff(req.monthlyRankingId, req.server, req.tier));
    const validRequests = requests.filter((_, index) => cutoffs[index] != null);

    if (validRequests.length === 0) {
        return cutoffs;
    }

    const batchData = await fetchMonthlyCutoffsBatch(
        validRequests.map((req) => ({ server: req.server, eventId: req.monthlyRankingId, tier: req.tier })),
        forceReadCache,
    );

    await Promise.all(
        cutoffs.map(async (cutoff) => {
            if (!cutoff) return;
            const key = monthlyCutoffCacheKey(cutoff.server, cutoff.eventId, cutoff.tier);
            const data = batchData.get(key);
            if (!data || data.result === false) {
                cutoff.isExist = false;
                return;
            }
            await cutoff.initFull({
                cutoffs: data.cutoffs,
                dataSourceName: 'HHWX',
                dailyIncrementDivisor: 1,
            });
            cutoff.rate = 0;
            if (cutoff.status === 'in_progress' && cutoff.cutoffs.length > 0) {
                cutoff.predict();
            }
        }),
    );

    return cutoffs;
}
