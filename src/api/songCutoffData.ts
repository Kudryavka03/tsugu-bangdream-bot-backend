import { callAPIAndCacheResponse } from '@/api/getApi';
import { HHWX_Url } from '@/config';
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
}

export const songCutoffTiers: readonly number[] = [1, 10, 20, 30, 40, 50, 100, 200, 300, 400, 500, 1000, 2000, 5000, 10000, 20000];

export function previousSongCutoffTier(tier: number): number | undefined {
    const index = songCutoffTiers.indexOf(tier);
    return index > 0 ? songCutoffTiers[index - 1] : undefined;
}

const limitSongTrackerRequests = pLimit(8);
const pendingSongTrackerRequests = new Map<string, Promise<object>>();
const cutoffCache = new SongCutoffCache(url => getSongTrackerResponse(url, 1, 1, 10_000));
let cacheEnabled = false;
let scheduledEvents: ReadonlySet<string> = new Set();

export function getSongTrackerResponse(url: string, retryCount: number, realtimeLevel: number, timeoutMs?: number): Promise<object> {
    const pending = pendingSongTrackerRequests.get(url);
    if (pending) return pending;
    const request = limitSongTrackerRequests(
        () => callAPIAndCacheResponse(url, 0, retryCount, false, realtimeLevel, timeoutMs),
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

export async function peekSongCutoffData(server: Server, eventId: number, tier: number): Promise<SongCutoffData | undefined> {
    return cacheEnabled ? cutoffCache.peek(songCutoffUrl(server, eventId, tier)) : undefined;
}

export function refreshSongCutoffData(server: Server, eventId: number, tier: number) {
    return cutoffCache.refresh(songCutoffUrl(server, eventId, tier));
}

export async function getSongCutoffData(server: Server, eventId: number, tier: number): Promise<SongCutoffData> {
    const url = songCutoffUrl(server, eventId, tier);
    if (cacheEnabled) return cutoffCache.get(url, isScheduledSongEvent(server, eventId));
    return await getSongTrackerResponse(url, 1, 2) as SongCutoffData;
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
