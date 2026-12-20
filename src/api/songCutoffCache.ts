import { promises as fs } from 'fs';
import { dirname } from 'path';
import { LRUCacheAny } from '@/LRUCache';
import { POST_END_BACKGROUND_REFRESH_WINDOW_MS } from '@/api/cutoffDataSource';
import { resolveCachePath } from '@/api/utils';
import type { SongCutoffData, SongCutoffPoint } from '@/api/songCutoffData';
import { logger } from '@/logger';

const minute = 60_000;
const negativeTtl = 5 * minute;
const historicalTtl = 12 * 60 * minute;
type Snapshot = SongCutoffData & { cutoffs: NonNullable<SongCutoffData['cutoffs']> };
type CacheEntry<T> = { data?: T; checkedAt: number; retryAt?: number; persistedAt?: number };
type ReadResult<T> = { data?: T; empty: boolean };

function normalizePoints(raw: unknown, latestAllowed: number): SongCutoffPoint[] {
    if (!Array.isArray(raw)) return [];
    const byTime = new Map<number, number>();
    for (const point of raw) {
        if (!Number.isSafeInteger(point?.time) || point.time <= 0 ||
            !Number.isSafeInteger(point.ep) || point.ep < 0) continue;
        const time = point.time >= 1e9 && point.time < 1e11 ? point.time * 1000 : point.time;
        if (time <= latestAllowed) byTime.set(time, point.ep);
    }
    return [...byTime].sort(([a], [b]) => a - b).map(([time, ep]) => ({ time, ep }));
}

function parseResponse(raw: unknown, now: number): { data?: Snapshot; empty: boolean } {
    if (!raw || typeof raw !== 'object') return { empty: false };
    const { result, cutoffs, sourceName } = raw as SongCutoffData;
    const sourceMeta = typeof sourceName === 'string' && sourceName ? { sourceName } : {};
    if (result === false) return { empty: true };
    const latestAllowed = now + 5 * minute;
    if (Array.isArray(cutoffs)) {
        const points = normalizePoints(cutoffs, latestAllowed);
        return points.length ? { data: { result: true, cutoffs: points, ...sourceMeta }, empty: false } : { empty: cutoffs.length === 0 };
    }
    if (!cutoffs || typeof cutoffs !== 'object') return { empty: false };
    const tracks = Object.entries(cutoffs);
    const valid = new Map<string, SongCutoffPoint[]>();
    for (const [key, rawPoints] of tracks) {
        const songId = Number(key);
        if (!Number.isSafeInteger(songId) || songId <= 0) continue;
        const points = normalizePoints(rawPoints, latestAllowed);
        if (points.length) valid.set(String(songId), points);
    }
    return valid.size
        ? { data: { result: true, cutoffs: Object.fromEntries(valid), ...sourceMeta }, empty: false }
        : { empty: tracks.every(([, track]) => Array.isArray(track) && track.length === 0) };
}

function mergeTrack(oldTrack: SongCutoffPoint[] | undefined, incoming: SongCutoffPoint[]): SongCutoffPoint[] {
    if (!oldTrack) return incoming;
    if (incoming.at(-1).time < oldTrack.at(-1).time) return oldTrack;
    const scores = new Map(oldTrack.map(point => [point.time, point.ep]));
    let changed = false;
    for (const { time, ep } of incoming) {
        if (scores.get(time) === ep) continue;
        scores.set(time, ep);
        changed = true;
    }
    return changed ? [...scores].sort(([a], [b]) => a - b).map(([time, ep]) => ({ time, ep })) : oldTrack;
}

export function songCutoffSampleTimes(data: SongCutoffData | undefined): number[] {
    const cutoffs = data?.cutoffs;
    if (!cutoffs) return [];
    const tracks = Array.isArray(cutoffs) ? [cutoffs] : Object.values(cutoffs);
    return tracks.flatMap(track => track.length ? [track.at(-1).time] : []);
}

function mergeSnapshot(previous: Snapshot | undefined, incoming: Snapshot): Snapshot {
    if (!previous) return incoming;
    const before = previous.cutoffs;
    const after = incoming.cutoffs;
    const sourceName = incoming.sourceName ?? previous.sourceName;
    const sourceMeta = typeof sourceName === 'string' && sourceName ? { sourceName } : {};
    if (Array.isArray(before) && Array.isArray(after)) {
        const cutoffs = mergeTrack(before, after);
        if (cutoffs === before) {
            return incoming.sourceName && incoming.sourceName !== previous.sourceName
                ? { result: true, cutoffs: before, ...sourceMeta }
                : previous;
        }
        return { result: true, cutoffs, ...sourceMeta };
    }
    if (!Array.isArray(before) && !Array.isArray(after)) {
        const cutoffs = { ...before };
        let changed = false;
        for (const [id, points] of Object.entries(after)) {
            cutoffs[id] = mergeTrack(before[id], points);
            changed ||= cutoffs[id] !== before[id];
        }
        if (!changed) {
            return incoming.sourceName && incoming.sourceName !== previous.sourceName
                ? { result: true, cutoffs: before, ...sourceMeta }
                : previous;
        }
        return { result: true, cutoffs, ...sourceMeta };
    }
    // Only a single named song can inherit or receive data from a flat response.
    if (Array.isArray(after) && !Array.isArray(before)) {
        const tracks = Object.entries(before);
        if (tracks.length !== 1) return previous;
        const [id, oldTrack] = tracks[0];
        const points = mergeTrack(oldTrack, after);
        if (points === oldTrack) {
            return incoming.sourceName && incoming.sourceName !== previous.sourceName
                ? { result: true, cutoffs: before, ...sourceMeta }
                : previous;
        }
        return { result: true, cutoffs: { [id]: points }, ...sourceMeta };
    }
    if (Array.isArray(before) && !Array.isArray(after)) {
        const tracks = Object.entries(after);
        if (tracks.length === 1) {
            const [id, newTrack] = tracks[0];
            return { result: true, cutoffs: { [id]: mergeTrack(before, newTrack) }, ...sourceMeta };
        }
    }
    return incoming;
}

export class SongTrackerCache<T, Empty = undefined> {
    private readonly memory = new LRUCacheAny(256);
    private readonly loading = new Map<string, Promise<CacheEntry<T>>>();
    private readonly refreshing = new Map<string, Promise<ReadResult<T>>>();

    constructor(
        private readonly fetch: (url: string) => Promise<unknown>,
        private readonly parse: (raw: unknown, now: number) => ReadResult<T>,
        private readonly merge: (previous: T | undefined, incoming: T) => T,
        private readonly emptyValue: Empty,
        private readonly now: () => number = Date.now,
        private readonly filePath: (url: string) => string = url => resolveCachePath(url).fullPath,
        private readonly latestTime?: (data: T) => number,
    ) {}

    private load(url: string): Promise<CacheEntry<T>> {
        const entry = this.memory.get(url) as CacheEntry<T> | null;
        if (entry) return Promise.resolve(entry);
        const pending = this.loading.get(url);
        if (pending) return pending;
        const task = this.loadDisk(url).then(loaded => {
            this.memory.set(url, loaded);
            return loaded;
        }).finally(() => this.loading.delete(url));
        this.loading.set(url, task);
        return task;
    }

    private async loadDisk(url: string): Promise<CacheEntry<T>> {
        const read = async (file: string): Promise<{ value: any; mtime: number } | undefined> => {
            try {
                const handle = await fs.open(file, 'r');
                try {
                    const [content, stat] = await Promise.all([handle.readFile('utf8'), handle.stat()]);
                    return { value: JSON.parse(content), mtime: stat.mtimeMs };
                } finally {
                    await handle.close();
                }
            } catch {
                return undefined;
            }
        };
        const file = this.filePath(url);
        const saved = await read(file + '.song-good');
        const now = this.now();
        const snapshot = this.parse(saved?.value?.data, now).data;
        const checkedAt = Number(saved?.value?.checkedAt) || 0;
        const raw = await read(file);
        if (raw && (!snapshot || raw.mtime > saved.mtime)) {
            // Recover a response downloaded just before the process exited.
            const incoming = this.parse(raw.value, now).data;
            if (incoming) {
                const data = this.merge(snapshot, incoming);
                if (data !== snapshot) return { data, checkedAt };
            }
        }
        return { data: snapshot, checkedAt, persistedAt: snapshot ? checkedAt : undefined };
    }

    async peek(url: string): Promise<T | Empty | undefined> {
        const { data, retryAt } = await this.load(url);
        return data ?? (this.now() < (retryAt ?? 0) ? this.emptyValue : undefined);
    }

    async get(url: string, scheduled: boolean, endAt?: number): Promise<T | Empty> {
        const { data, checkedAt, retryAt } = await this.load(url);
        const now = this.now();
        const hasEndAt = typeof endAt === 'number' && Number.isFinite(endAt) && endAt > 0;
        const isEnded = hasEndAt && now > endAt;
        if (data) {
            if (isEnded && this.latestTime) {
                if (this.latestTime(data) >= endAt) return data;
                if (now >= (retryAt ?? 0)) {
                    if (now - endAt <= POST_END_BACKGROUND_REFRESH_WINDOW_MS) {
                        void this.refresh(url).catch(() => {});
                        return data;
                    }
                    try {
                        return (await this.refresh(url)).data ?? data;
                    } catch {
                        return data;
                    }
                }
                return data;
            }
            if (!scheduled && now >= (retryAt ?? 0) && now - checkedAt >= historicalTtl) {
                void this.refresh(url).catch(() => {});
            }
            return data;
        }
        if (now < (retryAt ?? 0)) return this.emptyValue;
        return (await this.refresh(url)).data ?? this.emptyValue;
    }

    refresh(url: string): Promise<ReadResult<T>> {
        const pending = this.refreshing.get(url);
        if (pending) return pending;
        const task = this.refreshOnce(url).finally(() => this.refreshing.delete(url));
        this.refreshing.set(url, task);
        return task;
    }

    private async refreshOnce(url: string): Promise<ReadResult<T>> {
        const previous = await this.load(url);
        let incoming: ReadResult<T>;
        try {
            const raw = await this.fetch(url);
            incoming = this.parse(raw, this.now());
        } catch (error) {
            const status = error?.response?.status;
            const empty = status === 404 || status === 422;
            this.memory.set(url, { ...previous, retryAt: this.now() + (empty ? negativeTtl : minute) });
            if (empty) return { data: previous.data, empty: true };
            throw error;
        }
        const now = this.now();
        const data = incoming.data ? this.merge(previous.data, incoming.data) : previous.data;
        const entry: CacheEntry<T> = {
            data,
            checkedAt: incoming.data ? now : previous.checkedAt,
            retryAt: incoming.data ? undefined : now + (incoming.empty ? negativeTtl : minute),
            persistedAt: data === previous.data ? previous.persistedAt : undefined,
        };
        this.memory.set(url, entry);
        if (data && (entry.persistedAt === undefined || entry.checkedAt - entry.persistedAt >= historicalTtl)) {
            const file = this.filePath(url) + '.song-good';
            const temp = file + '.' + process.pid + '.tmp';
            try {
                await fs.mkdir(dirname(file), { recursive: true });
                await fs.writeFile(temp, JSON.stringify({ data, checkedAt: entry.checkedAt }));
                await fs.rename(temp, file);
                entry.persistedAt = entry.checkedAt;
            } catch (error) {
                await fs.unlink(temp).catch(() => {});
                logger('songCutoffCache', `写入歌榜缓存失败 (${error})`);
            }
        }
        return { data, empty: incoming.empty };
    }
}

export class SongCutoffCache extends SongTrackerCache<Snapshot, SongCutoffData> {
    constructor(fetch: (url: string) => Promise<unknown>, now?: () => number, filePath?: (url: string) => string) {
        super(
            fetch,
            parseResponse,
            mergeSnapshot,
            { result: false },
            now,
            filePath,
            data => {
                const times = songCutoffSampleTimes(data);
                return times.length ? Math.min(...times) : 0;
            },
        );
    }
}
