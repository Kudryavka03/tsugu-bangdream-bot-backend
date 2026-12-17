import { callAPIAndCacheResponse } from '@/api/getApi';
import { getSongTrackerResponse, isScheduledSongEvent } from '@/api/songCutoffData';
import { SongTrackerCache } from '@/api/songCutoffCache';
import { HHWX_Url } from '@/config';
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
    [key: string]: any;
}

type SongTopData = Required<Pick<TrackerTopDataResponse, 'points' | 'users'>>;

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
    return { data: { points, users: value.users.filter(user => Number(user?.uid) > 0) }, empty: false };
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
    if (!pointsChanged && !usersChanged) return previous;
    return {
        points: pointsChanged ? [...snapshots].sort(([a], [b]) => a - b).flatMap(([, points]) => points) : previous.points,
        users: usersChanged ? [...users.values()] : previous.users,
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
    return new SongTrackerCache(fetch, parseSongTopData, mergeSongTopData, undefined, now, filePath);
}

const songTopCache = createSongTopCache(async url => {
    try {
        return await getSongTrackerResponse(url, 1, 1, 10_000);
    } catch (error) {
        if (error?.response?.status === 400) return { result: false };
        throw error;
    }
});

type TrackerTopDataParams = {
    server: Server;
    eventId: number;
    type: TrackerTopDataType;
    songId?: number;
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
    const url = buildTrackerTopDataUrl(params);
    try {
        if (params.type === 'song') return await songTopCache.get(url, isScheduledSongEvent(params.server, params.eventId)) ?? null;
        const data = await callAPIAndCacheResponse(url, 0, 3, false, 1) as TrackerTopDataResponse;

        if (!data || data.result === false || data.success === false || !Array.isArray(data.points) || !Array.isArray(data.users)) {
            return null;
        }
        return data;
    }
    catch (e) {
        const status = (e as any)?.response?.status;
        if (status === 400 || status === 404) return null;
        throw e;
    }
}
