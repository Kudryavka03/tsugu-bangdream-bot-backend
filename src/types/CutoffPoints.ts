import { CutoffPoint, getCutoffTrackerData, POST_END_BACKGROUND_REFRESH_WINDOW_MS } from '@/api/cutoffDataSource';
import { CutoffCacheTemp, CutoffKey, mergeTrackerPoints } from './CutoffCacheTemp';
import { getSubscription, subscriptCacheTtlSeconds } from './CutoffSubscriptions';
import { Server } from './Server';

export const cutoffRefreshSeconds = subscriptCacheTtlSeconds;

interface Series {
    temp?: CutoffCacheTemp;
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

export function getCutoffCacheTemp(key: CutoffKey) {
    if (key.server !== Server.cn) return;
    const temp = series.get(keyOf(key))?.temp;
    if (temp && Date.now() < Math.min(key.endAt, temp.activeUntil)) return temp;
}

// 临时缓存按最新采样时间判断，手动预热按上次成功刷新时间判断。未命中才请求上游。
export function getCachedCutoff(key: CutoffKey) {
    const temp = getCutoffCacheTemp(key);
    if (temp?.fresh) return temp;
    const warm = getSubscription(key.server, key.eventId, key.tier);
    if (warm?.fresh && Date.now() < key.endAt) return warm;
}

export function pruneCutoffPoints() {
    const now = Date.now();
    for (const [key, entry] of series) {
        if (entry.temp && now >= entry.temp.activeUntil) delete entry.temp;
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
    // 校验本机已有的档线，但不要让并发推送排在同档位的后台下载之后。
    const cached = getCutoffCacheTemp(key)?.refreshing ? null
        : await getCutoffTrackerData({ ...key, forceReadCache: true, localOnly: true });
    if (Date.now() >= Math.min(key.endAt, key.nextStartAt ?? Infinity)) return null;
    const entry = getSeries(key);
    rememberRemote(entry, cached?.data.cutoffs?.at(-1));

    // 最后一次 await 之后再读取内存尾点，比较和插入之间不能让出控制权。
    const tails = [entry.remote, entry.temp?.latest, entry.custom.at(-1)].filter(Boolean);
    if (tails.some(tail => point.time < tail.time || (point.time === tail.time && point.ep !== tail.ep))) return null;
    if (tails.some(tail => point.time === tail.time)) return false;
    // 国服每次采样都会上报。PT 持平也是真实的新采样，沿用采样时间刷新临时缓存。
    if (tails.some(tail => point.ep < tail.ep || (key.server !== Server.cn && point.ep === tail.ep))) return null;
    if (key.server === Server.cn) {
        entry.temp ??= new CutoffCacheTemp(key);
        entry.temp.append(point, cached);
        return true;
    }
    entry.custom.push({ time: point.time, ep: point.ep });
    // 新鲜的推送可以直接响应 latest，旧快照不能推迟下一次上游查询。
    entry.refreshedAt = Math.max(entry.refreshedAt ?? 0, point.time);
    return true;
}

export async function latestCutoffPoint(key: CutoffKey): Promise<CutoffPoint | null> {
    // 没有额外追加点时直接读尾点，避免为 latest 复制整期历史。
    const cached = getCachedCutoff(key);
    if (cached && !series.get(keyOf(key))?.custom.length) return { ...cached.latest };
    if (key.server === Server.cn || getSubscription(key.server, key.eventId, key.tier)) {
        return (await readCutoffData(key, false))?.data.cutoffs?.at(-1) ?? null;
    }
    // 其他服未订阅的 latest 仍按原来的 5 分钟频率轮询。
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
    const snapshot = getCutoffCacheTemp(key)?.snapshot();
    if (snapshot) return snapshot.data.cutoffs;
    return mergeCustomPoints(key, points);
}

function mergeCustomPoints(key: CutoffKey, points: CutoffPoint[]) {
    const custom = series.get(keyOf(key))?.custom;
    return custom?.length ? mergeTrackerPoints(points, custom) : points;
}

export interface ReadCutoffDataOptions {
    allowEmptyCutoffs?: boolean;
}

export async function readCutoffData(key: CutoffKey, forceReadCache: boolean, options?: ReadCutoffDataOptions) {
    const cached = getCachedCutoff(key)?.snapshot();
    if (cached) return withCustomPoints(key, cached);

    const temp = getCutoffCacheTemp(key);
    if (temp) {
        const result = await temp.readUpstream();
        if (!temp.fresh) rememberRemote(getSeries(key), result?.data.cutoffs?.at(-1));
        return result;
    }
    const result = await readUpstreamCutoffData(key, forceReadCache, false, options);
    // 等待网络期间可能刚好收到首次推送。
    return getCutoffCacheTemp(key)?.snapshot() ?? result;
}

export async function readUpstreamCutoffData(
    key: CutoffKey,
    forceReadCache: boolean,
    forceFullRefresh = false,
    options?: ReadCutoffDataOptions,
) {
    let result = await getCutoffTrackerData({
        ...key,
        forceReadCache: forceFullRefresh ? false : forceReadCache,
        validateFreshness: forceFullRefresh ? true : !forceReadCache,
        forceFullRefresh,
        allowEmptyCutoffs: options?.allowEmptyCutoffs,
    });
    if (!result?.data.cutoffs?.length && series.get(keyOf(key))?.custom.length) {
        result = await getCutoffTrackerData({ ...key, forceReadCache: true, localOnly: true }) ?? result;
    }
    if (Number.isFinite(key.endAt) && key.endAt >= Date.now()) {
        const entry = getSeries(key);
        rememberRemote(entry, result?.data.cutoffs?.at(-1));
        if (!forceReadCache && result) entry.refreshedAt = Date.now();
    }
    return withCustomPoints(key, result);
}

export async function forceRefreshCnCutoffTempCaches(
    filter?: { eventId?: number },
): Promise<{ total: number; refreshed: number; failed: number }> {
    const now = Date.now();
    const prefix = `${Server.cn}/`;
    const tasks: Array<CutoffCacheTemp> = [];
    for (const [key, entry] of series.entries()) {
        if (!key.startsWith(prefix)) continue;
        if (filter?.eventId !== undefined) {
            const parts = key.split('/');
            if (Number(parts[1]) !== filter.eventId) continue;
        }
        entry.remote = undefined;
        entry.refreshedAt = undefined;
        if (entry.temp && now < entry.temp.activeUntil) {
            tasks.push(entry.temp);
        }
    }
    let refreshed = 0;
    let failed = 0;
    await Promise.all(tasks.map(async temp => {
        const result = await temp.forceRefreshFromUpstream();
        if (result?.data.cutoffs?.length) refreshed++;
        else failed++;
    }));
    return { total: tasks.length, refreshed, failed };
}

function withCustomPoints(key: CutoffKey, result: Awaited<ReturnType<typeof getCutoffTrackerData>>) {
    const points = result?.data.cutoffs ?? [];
    const cutoffs = mergeCustomPoints(key, points);
    if (cutoffs === points) return result;
    const source = result?.sourceName ?? '实时';
    return {
        sourceName: source.includes('实时') ? source : `${source} + 实时`,
        data: { ...result?.data, result: true, cutoffs },
    };
}
