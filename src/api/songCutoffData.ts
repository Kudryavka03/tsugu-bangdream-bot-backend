import { getCutoffSongTrackerData } from '@/api/cutoffDataSource';
import type { IncrementalMergeHooks } from '@/api/downloader';
import { callAPIAndCacheResponse } from '@/api/getApi';
import { HHWX_Url, isCutoffManagerServer } from '@/config';
import { Server } from '@/types/Server';
import { SongCutoffCache } from '@/api/songCutoffCache';
import pLimit from 'p-limit';

export interface SongCutoffPoint {
    time: number;
    ep: number;
}

export interface SongCutoffData {
    result?: boolean;
    cutoffs?: SongCutoffPoint[] | Record<string, SongCutoffPoint[]>;
    sourceName?: string;
}

function parseSongCutoffUrl(url: string): { server: Server; eventId: number; tier: number } | null {
    try {
        const parsed = new URL(url);
        const server = Number(parsed.searchParams.get('server'));
        const eventId = Number(parsed.searchParams.get('event'));
        const tier = Number(parsed.searchParams.get('tier'));
        if (!Number.isInteger(server) || !Number.isInteger(eventId) || !Number.isInteger(tier)) return null;
        return { server: server as Server, eventId, tier };
    } catch {
        return null;
    }
}

export function resolveSongEventEndAt(server: Server, eventId: number): number | undefined {
    try {
        const mainPath = require.resolve('@/types/_Main');
        const mainMod = require.cache[mainPath];
        if (!mainMod) return undefined;
        const eventModPath = require.resolve('@/types/Event');
        const eventMod = require.cache[eventModPath];
        if (eventMod?.exports?.Event && eventMod?.exports?.getResolvedEventTimeWindow) {
            const event = new eventMod.exports.Event(eventId);
            if (event.isExist) {
                const win = eventMod.exports.getResolvedEventTimeWindow(event, server);
                const resolved = win?.endAt ?? event.endAt?.[server];
                if (typeof resolved === 'number' && Number.isFinite(resolved) && resolved > 0) return resolved;
            }
        }
        const mainAPI = mainMod.exports?.default ?? mainMod.exports;
        const rawEnd = Number(mainAPI?.events?.[eventId]?.endAt?.[server]);
        if (Number.isFinite(rawEnd) && rawEnd > 0) return rawEnd;
    } catch {
        // Ignore when _Main/Event is unavailable in isolated unit tests
    }
    return undefined;
}

async function fetchSongCutoffFromSources(
    server: Server,
    eventId: number,
    tier: number,
    retryCount: number,
    realtimeLevel: number,
    timeoutMs?: number,
    endAt?: number,
): Promise<SongCutoffData> {
    const resolvedEndAt = endAt ?? resolveSongEventEndAt(server, eventId);
    const res = await getCutoffSongTrackerData({
        server,
        eventId,
        tier,
        endAt: resolvedEndAt,
        validateFreshness: true,
        maxStaleMs: 45 * 60 * 1000,
        retryCount,
        rtLevel: realtimeLevel,
        timeoutMs,
        customRequest: (url, source, isForceUseCache, cacheTime, effectiveRetryCount, incrementalHooks) => getSongTrackerResponse(
            url,
            source.name === 'CutoffManager' ? 1 : effectiveRetryCount,
            realtimeLevel,
            source.name === 'CutoffManager' ? Math.min(timeoutMs ?? 6000, 6000) : timeoutMs,
            isForceUseCache,
            cacheTime,
            incrementalHooks,
        ) as Promise<SongCutoffData>,
    });
    return res ? { ...res.data, sourceName: res.sourceName } : { result: false };
}

export const songCutoffTiers: readonly number[] = [1, 10, 20, 30, 40, 50, 100, 200, 300, 400, 500, 1000, 2000, 5000, 10000, 20000];

export function previousSongCutoffTier(tier: number): number | undefined {
    const index = songCutoffTiers.indexOf(tier);
    return index > 0 ? songCutoffTiers[index - 1] : undefined;
}

const limitSongTrackerRequests = pLimit(8);
const pendingSongTrackerRequests = new Map<string, Promise<object>>();
const cutoffCache = new SongCutoffCache(url => {
    const parsed = parseSongCutoffUrl(url);
    return parsed
        ? fetchSongCutoffFromSources(parsed.server, parsed.eventId, parsed.tier, 1, 1, 10_000)
        : getSongTrackerResponse(url, 1, 1, 10_000);
});
let cacheEnabled = false;
let scheduledEvents: ReadonlySet<string> = new Set();

export function getSongTrackerResponse(
    url: string,
    retryCount: number,
    realtimeLevel: number,
    timeoutMs?: number,
    isForceUseCache = false,
    cacheTime = 0,
    incrementalHooks?: IncrementalMergeHooks<any>,
): Promise<object> {
    if (isForceUseCache) {
        return callAPIAndCacheResponse(url, cacheTime, retryCount, true, 1, timeoutMs);
    }
    const pending = pendingSongTrackerRequests.get(url);
    if (pending) return pending;
    const request = limitSongTrackerRequests(
        () => callAPIAndCacheResponse(url, cacheTime, retryCount, false, realtimeLevel, timeoutMs, incrementalHooks),
    ).finally(() => pendingSongTrackerRequests.delete(url));
    pendingSongTrackerRequests.set(url, request);
    return request;
}

function songCutoffUrl(server: Server, eventId: number, tier: number): string {
    return `${HHWX_Url}/api/bandori/tracker/data?server=${server}&event=${eventId}&type=song&tier=${tier}`;
}

export function setScheduledSongCutoffEvents(events: ReadonlySet<string>): void {
    cacheEnabled = true;
    scheduledEvents = events;
}

export function isScheduledSongEvent(server: Server, eventId: number): boolean {
    return scheduledEvents.has(`${server}:${eventId}`);
}

export function isSongCutoffCacheEnabled(server: Server): boolean {
    return cacheEnabled && !isCutoffManagerServer(server);
}

export async function peekSongCutoffData(server: Server, eventId: number, tier: number): Promise<SongCutoffData | undefined> {
    return isSongCutoffCacheEnabled(server) ? cutoffCache.peek(songCutoffUrl(server, eventId, tier)) : undefined;
}

export function refreshSongCutoffData(server: Server, eventId: number, tier: number) {
    return cutoffCache.refresh(songCutoffUrl(server, eventId, tier));
}

export async function getSongCutoffData(server: Server, eventId: number, tier: number, endAt?: number): Promise<SongCutoffData> {
    const resolvedEndAt = endAt ?? resolveSongEventEndAt(server, eventId);
    if (isSongCutoffCacheEnabled(server)) {
        return cutoffCache.get(songCutoffUrl(server, eventId, tier), isScheduledSongEvent(server, eventId), resolvedEndAt);
    }
    return await fetchSongCutoffFromSources(server, eventId, tier, 1, 1, 10_000, resolvedEndAt);
}

export function canUseFlatSongCutoffs(eventType: string, songCount?: number): boolean {
    return eventType === 'medley' || eventType === 'versus' || songCount === 1;
}

export function getSongCutoffPoints(
    data: SongCutoffData | undefined,
    isMedley: boolean,
    songId?: number,
    allowFlatCutoffs: boolean = isMedley,
): SongCutoffPoint[] {
    const cutoffs = data?.result === false ? undefined : data?.cutoffs;
    const points = Array.isArray(cutoffs)
        ? (allowFlatCutoffs ? cutoffs : undefined)
        : (isMedley || songId === undefined ? undefined : cutoffs?.[songId]);
    if (!Array.isArray(points)) return [];
    return points.filter(point => Number.isFinite(point?.time) && Number.isFinite(point.ep))
        .sort((a, b) => a.time - b.time);
}

export function formatSongCutoffRatio(current: number | undefined, baseline: number | undefined): string {
    if (!Number.isFinite(current) || !Number.isFinite(baseline) || baseline <= 0) return 'N/A';
    return `${((current / baseline) * 100).toFixed(3)}%`;
}
