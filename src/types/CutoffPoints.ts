import { CutoffPoint, getCutoffTrackerData, POST_END_BACKGROUND_REFRESH_WINDOW_MS } from '@/api/cutoffDataSource';
import type { Server } from './Server';

export const cutoffRefreshSeconds = 300;

interface CutoffKey {
    server: Server;
    eventId: number;
    tier: number;
    endAt: number;
}

interface Series {
    custom: CutoffPoint[];
    remote?: CutoffPoint;
    refreshedAt?: number;
    refreshing?: Promise<void>;
    endAt: number;
}

// 与预热订阅和下载器的 JSON 缓存分开，订阅增删和上游刷新都不会覆盖实时点。
const series = new Map<string, Series>();

function keyOf({ server, eventId, tier }: CutoffKey) {
    return `${server}/${eventId}/${tier}`;
}

function getSeries(key: CutoffKey) {
    const id = keyOf(key);
    let entry = series.get(id);
    if (!entry) {
        entry = { custom: [], endAt: key.endAt };
        series.set(id, entry);
    }
    return entry;
}

export function pruneCutoffPoints() {
    const now = Date.now();
    for (const [key, entry] of series) {
        if (!entry.refreshing && now > entry.endAt + POST_END_BACKGROUND_REFRESH_WINDOW_MS
            && now - (entry.refreshedAt ?? 0) >= cutoffRefreshSeconds * 1000) {
            series.delete(key);
        }
    }
}

function rememberRemote(entry: Series, point?: CutoffPoint) {
    if (!point || !Number.isSafeInteger(point.time) || !Number.isSafeInteger(point.ep)) return;
    const last = entry.remote;
    if (!last || point.time > last.time || (point.time === last.time && point.ep > last.ep)) {
        entry.remote = { time: point.time, ep: point.ep };
    }
}

export async function appendCutoffPoint(key: CutoffKey, point: CutoffPoint): Promise<boolean | null> {
    const cached = await getCutoffTrackerData({ ...key, forceReadCache: true, localOnly: true });
    const entry = getSeries(key);
    rememberRemote(entry, cached?.data.cutoffs?.at(-1));

    // 最后一次 await 之后再读取内存尾点，比较和插入之间不能让出控制权。
    const tails = [entry.remote, entry.custom.at(-1)].filter(Boolean);
    if (tails.some(tail => point.time < tail.time || (point.time === tail.time && point.ep !== tail.ep))) return null;
    if (tails.some(tail => point.time === tail.time)) return false;
    if (tails.some(tail => point.ep <= tail.ep)) return null;
    entry.custom.push({ time: point.time, ep: point.ep });
    // 新鲜的推送可以直接响应 latest，旧快照不能推迟下一次上游查询。
    entry.refreshedAt = Math.max(entry.refreshedAt ?? 0, point.time);
    return true;
}

export async function latestCutoffPoint(key: CutoffKey): Promise<CutoffPoint | null> {
    const entry = getSeries(key);
    if (entry.refreshedAt == null || Date.now() - entry.refreshedAt >= cutoffRefreshSeconds * 1000) {
        entry.refreshing ??= (async () => {
            const result = await getCutoffTrackerData({ ...key, validateFreshness: true });
            rememberRemote(entry, result?.data.cutoffs?.at(-1));
            if (!result?.data.cutoffs?.length && !entry.remote) {
                const cached = await getCutoffTrackerData({ ...key, forceReadCache: true, localOnly: true });
                rememberRemote(entry, cached?.data.cutoffs?.at(-1));
            }
            entry.refreshedAt = Date.now();
        })().finally(() => { entry.refreshing = undefined; });
        await entry.refreshing;
    }
    const custom = entry.custom.at(-1);
    const remote = entry.remote;
    if (!custom) return remote ?? null;
    return remote && remote.time > custom.time && remote.ep >= custom.ep ? remote : custom;
}

export function mergeCutoffPoints(key: CutoffKey, points: CutoffPoint[] = []): CutoffPoint[] {
    const custom = series.get(keyOf(key))?.custom;
    if (!custom?.length) return points;

    // 预热快照和上游可能已经包含部分实时点，按时间合并去重，跳过与实时点矛盾的数据。
    const merged: CutoffPoint[] = [];
    let i = 0;
    for (const point of points) {
        while (i < custom.length && custom[i].time < point.time) merged.push({ ...custom[i++] });
        if (i < custom.length && (point.time === custom[i].time || point.ep > custom[i].ep)) continue;
        if (i > 0 && point.ep < custom[i - 1].ep) continue;
        merged.push({ ...point });
    }
    while (i < custom.length) merged.push({ ...custom[i++] });
    return merged;
}

export async function readCutoffData(key: CutoffKey, forceReadCache: boolean) {
    let result = await getCutoffTrackerData({ ...key, forceReadCache, validateFreshness: !forceReadCache });
    if (!result?.data.cutoffs?.length && series.get(keyOf(key))?.custom.length) {
        result = await getCutoffTrackerData({ ...key, forceReadCache: true, localOnly: true }) ?? result;
    }
    if (Number.isFinite(key.endAt) && key.endAt >= Date.now()) {
        const entry = getSeries(key);
        rememberRemote(entry, result?.data.cutoffs?.at(-1));
        if (!forceReadCache && result) entry.refreshedAt = Date.now();
    }
    const points = result?.data.cutoffs ?? [];
    const cutoffs = mergeCutoffPoints(key, points);
    if (cutoffs === points) return result;
    return {
        sourceName: result ? `${result.sourceName} + 实时` : '实时',
        data: { ...result?.data, result: true, cutoffs },
    };
}
