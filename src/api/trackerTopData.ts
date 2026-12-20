import { getCutoffTrackerTopData } from '@/api/cutoffDataSource';
import {
    getSongTrackerResponse,
    isScheduledSongEvent,
    isSongCutoffCacheEnabled,
    resolveSongEventEndAt,
} from '@/api/songCutoffData';
import { SongTrackerCache } from '@/api/songCutoffCache';
import { HHWX_Url } from '@/config';
import { getMonthlyRankingTimeRange } from '@/types/monthlyRankingPeriod';
import { Server } from '@/types/Server';

export type TrackerTopDataType = 'monthly' | 'song' |'medley';

export interface TrackerTopDataPoint {
    time: number;
    uid: number;
    value: number;
}

export interface TrackerTopDataUser {
    uid: number;
    name: string;
    introduction: string;
    rank: number;
    sid: number;
    strained: number;
    degrees: number[];
}

export interface TrackerTopDataResponse {
    points?: TrackerTopDataPoint[];
    users?: TrackerTopDataUser[];
    result?: boolean;
    success?: boolean;
    sourceName?: string;
    [key: string]: any;
}

type SongTopData = Required<Pick<TrackerTopDataResponse, 'points' | 'users'>> & { sourceName?: string };

function songTopSnapshots(points: TrackerTopDataPoint[]): Map<number, TrackerTopDataPoint[]> {
    const snapshots = new Map<number, TrackerTopDataPoint[]>();
    for (const point of points) {
        const snapshot = snapshots.get(point.time);
        if (snapshot) snapshot.push(point);
        else snapshots.set(point.time, [point]);
    }
    return snapshots;
}

function parseSongTopData(raw: unknown, now: number): { data?: SongTopData; empty: boolean } {
    const value = raw as TrackerTopDataResponse | undefined;
    if (value?.result === false || value?.success === false) return { empty: true };
    if (!Array.isArray(value?.points) || !Array.isArray(value.users)) return { empty: false };
    const samples = new Map<string, TrackerTopDataPoint>();
    for (const point of value.points) {
        const timestamp = Number(point?.time);
        const time = timestamp >= 1e9 && timestamp < 1e11 ? timestamp * 1000 : timestamp;
        const uid = Number(point?.uid);
        const score = Number(point?.value);
        if (!Number.isSafeInteger(time) || time <= 0 || time > now + 300_000 ||
            !Number.isSafeInteger(uid) || uid <= 0 || !Number.isSafeInteger(score) || score <= 0) continue;
        const key = `${time}:${uid}`;
        if (score > (samples.get(key)?.value ?? 0)) samples.set(key, { time, uid, value: score });
    }
    if (!samples.size) return { empty: value.points.length === 0 };
    const points = [...samples.values()].sort((a, b) => a.time - b.time || a.uid - b.uid);
    const sourceMeta = typeof value.sourceName === 'string' && value.sourceName ? { sourceName: value.sourceName } : {};
    return { data: { points, users: value.users.filter(user => Number(user?.uid) > 0), ...sourceMeta }, empty: false };
}

function mergeSongTopData(previous: SongTopData | undefined, incoming: SongTopData): SongTopData {
    if (!previous) return incoming;
    if (latestSongTopTime(incoming) < latestSongTopTime(previous)) return previous;
    const snapshots = songTopSnapshots(previous.points);
    let pointsChanged = false;
    for (const [time, snapshot] of songTopSnapshots(incoming.points)) {
        const old = snapshots.get(time);
        if (old?.length >= 10 && snapshot.length < 10) continue;
        if (old?.length === snapshot.length && old.every((point, i) =>
            point.uid === snapshot[i].uid && point.value === snapshot[i].value)) continue;
        snapshots.set(time, snapshot);
        pointsChanged = true;
    }
    const users = new Map(previous.users.map(user => [Number(user.uid), user]));
    let usersChanged = false;
    for (const user of incoming.users) {
        const uid = Number(user.uid);
        if (JSON.stringify(users.get(uid)) === JSON.stringify(user)) continue;
        users.set(uid, user);
        usersChanged = true;
    }
    const sourceName = incoming.sourceName ?? previous.sourceName;
    const sourceChanged = Boolean(incoming.sourceName && incoming.sourceName !== previous.sourceName);
    if (!pointsChanged && !usersChanged && !sourceChanged) return previous;
    const sourceMeta = typeof sourceName === 'string' && sourceName ? { sourceName } : {};
    return {
        points: pointsChanged ? [...snapshots].sort(([a], [b]) => a - b).flatMap(([, points]) => points) : previous.points,
        users: usersChanged ? [...users.values()] : previous.users,
        ...sourceMeta,
    };
}

function latestSongTopTime(data: TrackerTopDataResponse | undefined): number {
    return data?.points?.at(-1)?.time ?? -Infinity;
}

function latestCompleteSongTopSample(data: TrackerTopDataResponse | undefined, slot: number): TrackerTopDataPoint[] | undefined {
    const points = data?.points ?? [];
    for (let end = points.length; end >= 10 && points[end - 1].time >= slot;) {
        const time = points[end - 1].time;
        let start = end - 1;
        while (start > 0 && points[start - 1].time === time) start--;
        if (end - start >= 10) return points.slice(start, end);
        end = start;
    }
}

export function hasCompleteSongTopSample(data: TrackerTopDataResponse | undefined, slot: number): boolean {
    return latestCompleteSongTopSample(data, slot) !== undefined;
}

export function changedSongTopSample(before: TrackerTopDataResponse | undefined, after: TrackerTopDataResponse | undefined, slot: number): boolean {
    const previous = latestCompleteSongTopSample(before, slot);
    const current = latestCompleteSongTopSample(after, slot);
    return Boolean(current && (previous?.length !== current.length || current.some(({ time, uid, value }, index) => {
        const point = previous[index];
        return time !== point.time || uid !== point.uid || value !== point.value;
    })));
}

export function createSongTopCache(fetch: (url: string) => Promise<unknown>, now?: () => number, filePath?: (url: string) => string) {
    return new SongTrackerCache(
        fetch,
        parseSongTopData,
        mergeSongTopData,
        undefined,
        now,
        filePath,
        data => data.points.at(-1)?.time ?? 0,
    );
}

function parseTrackerTopDataUrl(url: string): TrackerTopDataParams | null {
    try {
        const parsed = new URL(url);
        const server = Number(parsed.searchParams.get('server'));
        const eventId = Number(parsed.searchParams.get('event'));
        const type = parsed.searchParams.get('type') as TrackerTopDataType | null;
        const songRaw = parsed.searchParams.get('song');
        if (!Number.isInteger(server) || !Number.isInteger(eventId) || !type) return null;
        return {
            server: server as Server,
            eventId,
            type,
            songId: songRaw !== null && songRaw !== '' ? Number(songRaw) : undefined,
        };
    } catch {
        return null;
    }
}

async function fetchSongTopFromSources(params: TrackerTopDataParams): Promise<TrackerTopDataResponse | null> {
    const endAt = params.endAt ?? resolveSongEventEndAt(params.server, params.eventId);
    const res = await getCutoffTrackerTopData({
        server: params.server,
        eventId: params.eventId,
        type: params.type,
        songId: params.songId,
        retryCount: 1,
        rtLevel: 1,
        timeoutMs: 10_000,
        validateFreshness: true,
        maxStaleMs: 45 * 60 * 1000,
        endAt,
        customRequest: async (targetUrl, source, isForceUseCache, cacheTime, effectiveRetryCount, incrementalHooks) => {
            try {
                return await getSongTrackerResponse(
                    targetUrl,
                    source.name === 'CutoffManager' ? 1 : effectiveRetryCount,
                    1,
                    source.name === 'CutoffManager' ? 6000 : 10_000,
                    isForceUseCache,
                    cacheTime,
                    incrementalHooks,
                ) as TrackerTopDataResponse;
            } catch (error) {
                if (error?.response?.status === 400) return { result: false };
                throw error;
            }
        },
    });
    return res ? { ...res.data, sourceName: res.sourceName } : null;
}

const songTopCache = createSongTopCache(async url => {
    const params = parseTrackerTopDataUrl(url);
    if (!params) {
        try {
            return await getSongTrackerResponse(url, 1, 1, 10_000);
        } catch (error) {
            if (error?.response?.status === 400) return { result: false };
            throw error;
        }
    }
    return await fetchSongTopFromSources(params) ?? { result: false };
});

type TrackerTopDataParams = {
    server: Server;
    eventId: number;
    type: TrackerTopDataType;
    songId?: number;
    endAt?: number;
};

export function buildTrackerTopDataUrl(params: TrackerTopDataParams): string {
    let url = `${ HHWX_Url }/api/bandori/tracker/topdata?server=${ <number>params.server }&event=${ params.eventId }&type=${ params.type }`;
    if (params.type === 'song' && params.songId != undefined) {
        url += `&song=${ params.songId }`;
    }
    return url;
}

export function peekSongTopData(server: Server, eventId: number, songId?: number) {
    return songTopCache.peek(buildTrackerTopDataUrl({ server, eventId, type: 'song', songId }));
}

export function refreshSongTopData(server: Server, eventId: number, songId?: number) {
    return songTopCache.refresh(buildTrackerTopDataUrl({ server, eventId, type: 'song', songId }));
}

/**
 * HHWX topdata is separate from the older eventtop/tracker endpoints.
 * A failed song lookup is intentionally returned as null so callers can
 * continue loading the remaining songs in a multi-song event.
 */
export async function getTrackerTopData(params: TrackerTopDataParams): Promise<TrackerTopDataResponse | null> {
    if (params.type === 'song') {
        if (isSongCutoffCacheEnabled(params.server)) {
            const endAt = params.endAt ?? resolveSongEventEndAt(params.server, params.eventId);
            return await songTopCache.get(
                buildTrackerTopDataUrl(params),
                isScheduledSongEvent(params.server, params.eventId),
                endAt,
            ) ?? null;
        }
        return await fetchSongTopFromSources(params);
    }
    if (params.type === 'medley') {
        return await fetchSongTopFromSources(params);
    }
    const range = params.type === 'monthly' ? getMonthlyRankingTimeRange(params.server, params.eventId) : undefined;
    const res = await getCutoffTrackerTopData({
        server: params.server,
        eventId: params.eventId,
        type: params.type,
        songId: params.songId,
        validateFreshness: params.type === 'monthly',
        maxStaleMs: 30 * 60 * 1000,
        endAt: params.endAt ?? range?.endAt,
    });
    return res ? { ...res.data, sourceName: res.sourceName } : null;
}
