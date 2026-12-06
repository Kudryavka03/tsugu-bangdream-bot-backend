import {
    buildMonthlyCutoffUrl,
    fetchMonthlyCutoffs,
    fetchMonthlyCutoffsBatch,
    MONTHLY_CUTOFF_STALE_MS,
    MonthlyBorderResponse,
    monthlyCutoffCacheKey,
    shouldRefreshMonthlyCutoffs,
} from '@/api/monthlyCutoffData';
import {
    buildMonthlyRankingNameArray,
    buildMonthlyRankingTimeArray,
    getMonthlyRankingDisplayName,
    getMonthlyRankingTimeRange,
    getPresentMonthlyRankingId,
    getRecentMonthlyRankingIds,
    isMonthlyRankingEventId,
    isMonthlyRankingServer,
    isMonthlyRankingTier,
    MONTHLY_TIER_LIST,
    monthlyRankingIdToYearMonth,
    yearMonthToMonthlyRankingId,
} from '@/types/monthlyRankingPeriod';
import { Server } from '@/types/Server';

/** 国服月榜档线档位（HHWX 数据源，兼容导出） */
export const CN_MONTHLY_TIER_LIST = MONTHLY_TIER_LIST;
export const CN_MONTHLY_CUTOFF_STALE_MS = MONTHLY_CUTOFF_STALE_MS;
export type CnMonthlyBorderResponse = MonthlyBorderResponse;

export function monthlyEventIdFromDate(date: Date = new Date()): number {
    const resolved = yearMonthToMonthlyRankingId(Server.cn, date.getFullYear(), date.getMonth() + 1);
    return resolved.ok ? resolved.monthlyRankingId : 0;
}

export function yearMonthFromMonthlyEventId(eventId: number): { year: number; month: number } {
    const ym = monthlyRankingIdToYearMonth(Server.cn, eventId);
    if (!ym) {
        return { year: 2025, month: 0 };
    }
    return { year: ym.year, month: ym.month - 1 };
}

export function getCnMonthlyDisplayName(eventId: number, server: Server = Server.cn): string {
    return getMonthlyRankingDisplayName(server, eventId);
}

export function getCnMonthlyTimeRange(eventId: number): { startAt: number; endAt: number } {
    return getMonthlyRankingTimeRange(Server.cn, eventId) ?? { startAt: 0, endAt: 0 };
}

export function isCnMonthlyEventId(eventId: number): boolean {
    return isMonthlyRankingEventId(eventId);
}

export function isCnMonthlyTier(tier: number): boolean {
    return isMonthlyRankingTier(tier);
}

export function isCnMonthlyServer(server: Server): boolean {
    return isMonthlyRankingServer(server);
}

export function getPresentCnMonthlyEventId(time: number = Date.now()): number {
    return getPresentMonthlyRankingId(Server.cn, time) ?? 1;
}

export function getRecentCnMonthlyEventIds(currentEventId: number, count: number): number[] {
    return getRecentMonthlyRankingIds(currentEventId, count);
}

export function buildCnMonthlyRankingNameArray(eventId: number): Array<string | null> {
    return buildMonthlyRankingNameArray(eventId);
}

export function buildCnMonthlyTimeArray(eventId: number): { startAt: Array<number | null>; endAt: Array<number | null> } {
    return buildMonthlyRankingTimeArray(eventId);
}

export function cnMonthlyCutoffCacheKey(eventId: number, tier: number): string {
    return monthlyCutoffCacheKey(Server.cn, eventId, tier);
}

export function buildCnMonthlyCutoffUrl(eventId: number, tier: number): string {
    return buildMonthlyCutoffUrl(Server.cn, eventId, tier);
}

export function shouldRefreshCnMonthlyCutoffs(
    eventId: number,
    cached: CnMonthlyBorderResponse | undefined,
    now: number = Date.now(),
): boolean {
    return shouldRefreshMonthlyCutoffs(Server.cn, eventId, cached, now);
}

export async function fetchCnMonthlyCutoffs(
    eventId: number,
    tier: number,
    forceReadCache: boolean = false,
): Promise<CnMonthlyBorderResponse | undefined> {
    return fetchMonthlyCutoffs(Server.cn, eventId, tier, forceReadCache);
}

export async function fetchCnMonthlyCutoffsBatch(
    requests: Array<{ eventId: number; tier: number }>,
    forceReadCache: boolean = false,
): Promise<Map<string, CnMonthlyBorderResponse>> {
    const raw = await fetchMonthlyCutoffsBatch(
        requests.map((req) => ({ server: Server.cn, eventId: req.eventId, tier: req.tier })),
        forceReadCache,
    );
    const result = new Map<string, CnMonthlyBorderResponse>();
    for (const req of requests) {
        const value = raw.get(monthlyCutoffCacheKey(Server.cn, req.eventId, req.tier));
        if (value) {
            result.set(cnMonthlyCutoffCacheKey(req.eventId, req.tier), value);
        }
    }
    return result;
}
