import { callAPIAndCacheResponse, existLocalCache } from '@/api/getApi';
import { needsCnFullRefreshForUrl, type IncrementalMergeHooks } from '@/api/downloader';
import { resolveCachePath } from '@/api/utils';
import {
    fetchLatestRawBorders,
    fetchLatestRawOverview,
    type LatestRawBorderResponse,
    type LatestRawOverviewResponse,
} from '@/api/cutoffManagerData';
import {
    Bestdoriurl,
    CutoffManager_Url,
    HHWX_Url,
    StarFx_Url,
    clearDataSourceProblem,
    getCutoffDataSourcePreferenceOrder,
    getCutoffManagerUrl,
    isCutoffManagerServer,
    reportDataSourceProblem,
} from '@/config';
import { logger } from '@/logger';
import { Server } from '@/types/Server';

export interface CutoffPoint {
    time: number;
    ep: number;
}

export interface CutoffTrackerResponse {
    result?: boolean;
    cutoffs?: CutoffPoint[];
    [key: string]: any;
}

export interface CutoffEventTopPoint {
    time: number;
    uid: number;
    value: number;
}

export interface CutoffEventTopResponse {
    result?: boolean;
    points?: CutoffEventTopPoint[];
    users?: any[];
    [key: string]: any;
}

export interface CutoffDataSourceResult<T> {
    data: T;
    sourceName: string;
}

export type CutoffDataKind = 'tracker' | 'eventTop' | 'songTracker' | 'monthlyTracker' | 'trackerTop';

export interface CutoffDataSourceDefinition {
    name: string;
    baseUrl: string;
    getBaseUrl?: () => string;
    supportedServers?: Server[];
    supportedServersByKind?: Partial<Record<CutoffDataKind, Server[]>>;
    supportedKinds: CutoffDataKind[];
}

export const POST_END_BACKGROUND_REFRESH_WINDOW_MS = 15 * 60 * 60 * 1000;

interface FetchFromCutoffDataSourcesOptions<T> {
    kind: CutoffDataKind;
    server: Server;
    buildUrl: (source: CutoffDataSourceDefinition) => string;
    cacheTime?: number;
    retryCount?: number;
    isForceUseCache?: boolean;
    forceFullRefresh?: boolean;
    localOnly?: boolean;
    rtLevel?: number;
    timeoutMs?: number;
    customRequest?: (
        url: string,
        source: CutoffDataSourceDefinition,
        isForceUseCache: boolean,
        cacheTime: number,
        retryCount: number,
        incrementalHooks?: IncrementalMergeHooks<T>,
    ) => Promise<T>;
    validate?: (data: T, source: CutoffDataSourceDefinition) => boolean;
    shouldReportProblem?: (data: T, source: CutoffDataSourceDefinition) => boolean;
    selectBetter?: (current: CutoffDataSourceResult<T>, next: CutoffDataSourceResult<T>) => CutoffDataSourceResult<T>;
    retryFreshWhenProblem?: boolean;
    freshRetryCount?: number;
    endAt?: number;
    getLatestDataTime?: (data: T) => number;
    acceptEmptyWhenEnded?: boolean;
    incrementalHooks?: IncrementalMergeHooks<T>;
}

const cutoffDataSources: CutoffDataSourceDefinition[] = [
    {
        name: 'CutoffManager',
        baseUrl: CutoffManager_Url,
        getBaseUrl: getCutoffManagerUrl,
        supportedServers: [Server.cn],
        supportedKinds: ['tracker', 'eventTop', 'songTracker', 'monthlyTracker', 'trackerTop'],
    },
    {
        name: 'StarFX',
        baseUrl: StarFx_Url,
        supportedServers: [Server.cn, Server.jp],
        supportedKinds: ['tracker', 'eventTop'],
    },
    {
        name: 'HHWX',
        baseUrl: HHWX_Url,
        supportedServersByKind: {
            tracker: [Server.cn],
        },
        supportedKinds: ['tracker', 'songTracker', 'monthlyTracker', 'trackerTop'],
    },
    {
        name: 'Bestdori',
        baseUrl: Bestdoriurl,
        supportedKinds: ['tracker', 'eventTop'],
    },
];

function isReportableDataSourceError(e: any) {
    return e?.response?.status != 404;
}

export function getCutoffSources(kind: CutoffDataKind, server: Server): CutoffDataSourceDefinition[] {
    const availableSources = cutoffDataSources
        .map(source => ({
            ...source,
            baseUrl: source.getBaseUrl ? source.getBaseUrl() : source.baseUrl,
        }))
        .filter(source => {
            if (!source.baseUrl) return false;
            const supportsKind = source.supportedKinds.includes(kind);
            const allowedServers = source.supportedServersByKind?.[kind] ?? source.supportedServers;
            const supportsServer = !allowedServers || allowedServers.includes(server);
            return supportsKind && supportsServer;
        });
    const sourceNames = getCutoffDataSourcePreferenceOrder(
        availableSources.map(source => source.name),
    );
    return sourceNames
        .map(sourceName => availableSources.find(source => source.name == sourceName))
        .filter(Boolean) as CutoffDataSourceDefinition[];
}

function normalizeTimestampMs(raw: unknown): number {
    const value = Number(raw) || 0;
    if (!Number.isFinite(value) || value <= 0) return 0;
    return value >= 1e9 && value < 1e11 ? value * 1000 : value;
}

function getLatestTime(list?: { time: number }[]) {
    if (!list || list.length == 0) return 0;
    let latest = 0;
    for (let i = 0; i < list.length; i++) {
        const t = normalizeTimestampMs(list[i]?.time);
        if (t > latest) latest = t;
    }
    return latest;
}

function hasSongCutoffPoints(data: { result?: boolean; cutoffs?: unknown } | undefined | null): boolean {
    if (!data || data.result === false) return false;
    const cutoffs = data.cutoffs;
    if (Array.isArray(cutoffs)) return cutoffs.length > 0;
    if (cutoffs && typeof cutoffs === 'object') {
        return Object.values(cutoffs).some(arr => Array.isArray(arr) && arr.length > 0);
    }
    return false;
}

function getSongCutoffLatestTime(data: { result?: boolean; cutoffs?: unknown } | undefined | null): number {
    if (!data || data.result === false) return 0;
    const cutoffs = data.cutoffs;
    if (Array.isArray(cutoffs)) {
        return getLatestTime(cutoffs);
    }
    if (cutoffs && typeof cutoffs === 'object') {
        let earliestTrackLatest = Infinity;
        for (const track of Object.values(cutoffs)) {
            if (!Array.isArray(track) || track.length === 0) continue;
            const trackLatest = getLatestTime(track);
            if (trackLatest > 0 && trackLatest < earliestTrackLatest) {
                earliestTrackLatest = trackLatest;
            }
        }
        return Number.isFinite(earliestTrackLatest) ? earliestTrackLatest : 0;
    }
    return 0;
}

async function hasLocalCache(url: string): Promise<boolean> {
    return typeof existLocalCache === 'function' ? await existLocalCache(url) : false;
}

function mergeIncrementalCutoffList(
    existing: CutoffPoint[],
    delta: CutoffPoint[],
): { merged: CutoffPoint[]; changed: boolean } {
    if (!delta || delta.length === 0) {
        return { merged: existing, changed: false };
    }
    if (existing.length > 0 && delta.length === 1) {
        const last = existing[existing.length - 1] as CutoffPoint & { isFinal?: boolean };
        const inc = delta[0] as CutoffPoint & { isFinal?: boolean };
        if (
            normalizeTimestampMs(last.time) === normalizeTimestampMs(inc.time)
            && Number(last.ep) === Number(inc.ep)
            && Boolean(last.isFinal) === Boolean(inc.isFinal)
        ) {
            return { merged: existing, changed: false };
        }
    }

    let minDeltaMin = Infinity;
    for (let i = 0; i < delta.length; i++) {
        const m = Math.floor(normalizeTimestampMs(delta[i]?.time) / 60_000);
        if (m < minDeltaMin) minDeltaMin = m;
    }

    // Keep untouched prefix strictly before the earliest incoming natural minute
    let cutIdx = existing.length;
    while (cutIdx > 0 && Math.floor(normalizeTimestampMs(existing[cutIdx - 1]?.time) / 60_000) >= minDeltaMin) {
        cutIdx--;
    }

    const tailCombined = existing.slice(cutIdx).concat(delta)
        .filter((p): p is CutoffPoint & { isFinal?: boolean } => Boolean(p && Number.isFinite(Number(p.time))))
        .sort((a, b) => normalizeTimestampMs(a.time) - normalizeTimestampMs(b.time));

    const dedupTail: CutoffPoint[] = [];
    let i = 0;
    while (i < tailCombined.length) {
        const minKey = Math.floor(normalizeTimestampMs(tailCombined[i].time) / 60_000);
        let j = i + 1;
        while (j < tailCombined.length && Math.floor(normalizeTimestampMs(tailCombined[j].time) / 60_000) === minKey) {
            j++;
        }
        let bestNormal: (CutoffPoint & { isFinal?: boolean }) | null = null;
        let bestFinal: (CutoffPoint & { isFinal?: boolean }) | null = null;
        for (let k = i; k < j; k++) {
            const cand = tailCombined[k];
            if (cand.isFinal) {
                bestFinal = !bestFinal || normalizeTimestampMs(cand.time) >= normalizeTimestampMs(bestFinal.time)
                    ? cand
                    : bestFinal;
            } else {
                bestNormal = !bestNormal || normalizeTimestampMs(cand.time) >= normalizeTimestampMs(bestNormal.time)
                    ? cand
                    : bestNormal;
            }
        }
        if (bestNormal && bestFinal) {
            if (normalizeTimestampMs(bestNormal.time) <= normalizeTimestampMs(bestFinal.time)) {
                dedupTail.push(bestNormal, bestFinal);
            } else {
                dedupTail.push(bestFinal, bestNormal);
            }
        } else if (bestNormal) {
            dedupTail.push(bestNormal);
        } else if (bestFinal) {
            dedupTail.push(bestFinal);
        }
        i = j;
    }

    const merged = cutIdx === 0 ? dedupTail : existing.slice(0, cutIdx).concat(dedupTail);
    return { merged, changed: true };
}

function buildFlatCutoffIncrementalHooks(): IncrementalMergeHooks<CutoffTrackerResponse> {
    return {
        getSinceTimestamp: cached => {
            if (!cached || cached.result === false || !Array.isArray(cached.cutoffs) || cached.cutoffs.length === 0) {
                return null;
            }
            const latest = getLatestTime(cached.cutoffs);
            return latest > 0 ? Math.max(1, latest - 60_000) : null;
        },
        mergeDelta: (cached, delta) => {
            if (!delta || delta.result === false || !Array.isArray(delta.cutoffs)) return null;
            const prev = Array.isArray(cached.cutoffs) ? cached.cutoffs : [];
            const res = mergeIncrementalCutoffList(prev, delta.cutoffs);
            if (!res.changed) return { merged: cached, changed: false };
            return { merged: { ...cached, result: true, cutoffs: res.merged }, changed: true };
        },
    };
}

function buildSongCutoffIncrementalHooks(): IncrementalMergeHooks<any> {
    return {
        getSinceTimestamp: cached => {
            if (!hasSongCutoffPoints(cached)) return null;
            const latest = getSongCutoffLatestTime(cached);
            return latest > 0 ? Math.max(1, latest - 60_000) : null;
        },
        mergeDelta: (cached, delta) => {
            if (!delta || delta.result === false) return null;
            const prevCutoffs = cached?.cutoffs;
            const incCutoffs = delta.cutoffs;
            if (Array.isArray(incCutoffs)) {
                if (incCutoffs.length === 0) return { merged: cached, changed: false };
                if (!Array.isArray(prevCutoffs)) return null;
                const res = mergeIncrementalCutoffList(prevCutoffs, incCutoffs);
                if (!res.changed) return { merged: cached, changed: false };
                return { merged: { ...cached, result: true, cutoffs: res.merged }, changed: true };
            }
            if (
                prevCutoffs && typeof prevCutoffs === 'object' && !Array.isArray(prevCutoffs)
                && incCutoffs && typeof incCutoffs === 'object'
            ) {
                let anyChanged = false;
                const nextMap: Record<string, CutoffPoint[]> = { ...prevCutoffs };
                for (const [songKey, incArr] of Object.entries(incCutoffs)) {
                    if (!Array.isArray(incArr) || incArr.length === 0) continue;
                    const existingArr = Array.isArray(nextMap[songKey]) ? nextMap[songKey] : [];
                    const res = mergeIncrementalCutoffList(existingArr, incArr as CutoffPoint[]);
                    if (res.changed) {
                        nextMap[songKey] = res.merged;
                        anyChanged = true;
                    }
                }
                if (!anyChanged) return { merged: cached, changed: false };
                return { merged: { ...cached, result: true, cutoffs: nextMap }, changed: true };
            }
            return null;
        },
    };
}

function buildTrackerTopIncrementalHooks(): IncrementalMergeHooks<{ points?: any[]; users?: any[]; result?: boolean; success?: boolean; [key: string]: any }> {
    return {
        getSinceTimestamp: cached => {
            if (!cached || !Array.isArray(cached.points) || cached.points.length === 0 || !Array.isArray(cached.users) || cached.users.length === 0) {
                return null;
            }
            const latest = getLatestTime(cached.points);
            return latest > 0 ? Math.max(1, latest - 60_000) : null;
        },
        mergeDelta: (cached, delta) => {
            if (!delta || delta.result === false || delta.success === false || !Array.isArray(delta.points)) {
                return null;
            }
            const incPts = delta.points as Array<{ time: number; uid: number; value: number }>;
            const incUsers = Array.isArray(delta.users) ? delta.users : [];
            if (incPts.length === 0 && incUsers.length === 0) {
                return { merged: cached, changed: false };
            }

            const existingPts = (Array.isArray(cached.points) ? cached.points : []) as Array<{ time: number; uid: number; value: number }>;
            let nextPts = existingPts;
            let ptsChanged = false;
            if (incPts.length > 0) {
                const incMinutes = new Set<number>();
                for (let i = 0; i < incPts.length; i++) {
                    incMinutes.add(Math.floor(normalizeTimestampMs(incPts[i]?.time) / 60_000));
                }
                let cutIdx = existingPts.length;
                let minIncMin = Infinity;
                for (const m of incMinutes) if (m < minIncMin) minIncMin = m;
                while (cutIdx > 0 && Math.floor(normalizeTimestampMs(existingPts[cutIdx - 1]?.time) / 60_000) >= minIncMin) {
                    cutIdx--;
                }
                const keptTail = existingPts.slice(cutIdx).filter(
                    p => !incMinutes.has(Math.floor(normalizeTimestampMs(p?.time) / 60_000)),
                );
                const tailMerged = keptTail.concat(incPts).sort((a, b) => normalizeTimestampMs(a.time) - normalizeTimestampMs(b.time));
                nextPts = cutIdx === 0 ? tailMerged : existingPts.slice(0, cutIdx).concat(tailMerged);
                ptsChanged = true;
            }

            const existingUsers = Array.isArray(cached.users) ? cached.users : [];
            let nextUsers = existingUsers;
            let usersChanged = false;
            if (incUsers.length > 0) {
                const byUid = new Map<number, any>();
                for (const u of existingUsers) {
                    if (u && u.uid !== undefined) byUid.set(Number(u.uid), u);
                }
                for (const u of incUsers) {
                    if (u && u.uid !== undefined) {
                        byUid.set(Number(u.uid), u);
                        usersChanged = true;
                    }
                }
                if (usersChanged) {
                    nextUsers = [...byUid.values()];
                }
            }

            if (!ptsChanged && !usersChanged) {
                return { merged: cached, changed: false };
            }
            return {
                merged: { ...cached, points: nextPts, users: nextUsers },
                changed: true,
            };
        },
    };
}

async function requestData<T>(source: CutoffDataSourceDefinition, options: FetchFromCutoffDataSourcesOptions<T>, isForceUseCache: boolean, cacheTime: number, retryCount: number) {
    const isCm = source.name === 'CutoffManager';
    const url = options.buildUrl(source);
    const effectiveRetryCount = isCm ? Math.min(retryCount, 1) : retryCount;
    const forceFull = Boolean(options.forceFullRefresh);
    const effectiveForceUseCache = forceFull ? false : isForceUseCache;
    const effectiveCacheTime = forceFull ? 0 : cacheTime;
    const useIncremental = Boolean(
        !forceFull
        && isCm
        && !effectiveForceUseCache
        && !options.localOnly
        && options.incrementalHooks
        && ((options.rtLevel ?? 1) !== 2 || options.kind === 'monthlyTracker'),
    );
    const activeIncrementalHooks = useIncremental ? options.incrementalHooks : undefined;
    if (options.customRequest) {
        return await options.customRequest(url, source, effectiveForceUseCache, effectiveCacheTime, effectiveRetryCount, activeIncrementalHooks);
    }
    const timeoutMs = isCm ? Math.min(options.timeoutMs ?? 6000, 6000) : options.timeoutMs;
    const effectiveRtLevel = forceFull ? 2 : (useIncremental ? 1 : (options.rtLevel ?? 1));
    return await callAPIAndCacheResponse(
        url,
        effectiveCacheTime,
        effectiveRetryCount,
        effectiveForceUseCache,
        effectiveRtLevel,
        timeoutMs,
        activeIncrementalHooks,
    ) as T;
}

async function fetchFromCutoffDataSources<T>(options: FetchFromCutoffDataSourcesOptions<T>): Promise<CutoffDataSourceResult<T> | null> {
    const sources = getCutoffSources(options.kind, options.server);
    const sourceNames = sources.map(source => source.name);
    let bestResult: CutoffDataSourceResult<T> | null = null;
    let preferredSourcePassed = false;
    const now = Date.now();
    const hasEndAt = typeof options.endAt === 'number' && Number.isFinite(options.endAt) && options.endAt > 0;
    const isEventEnded = hasEndAt && Boolean(options.getLatestDataTime) && now > options.endAt!;
    const isWithinPostEndWindow = isEventEnded && now - options.endAt! <= POST_END_BACKGROUND_REFRESH_WINDOW_MS;
    const isConfirmedEnded = (data: T) => isEventEnded && options.getLatestDataTime!(data) >= options.endAt!;
    const isTerminalFreshEnded = (data: T) =>
        isConfirmedEnded(data) || (Boolean(options.acceptEmptyWhenEnded) && options.getLatestDataTime!(data) === 0);

    const updateBestResult = (result: CutoffDataSourceResult<T>) => {
        if (!bestResult) {
            bestResult = result;
        } else if (options.selectBetter) {
            bestResult = options.selectBetter(bestResult, result);
        }
    };

    if (!options.localOnly && !options.forceFullRefresh && isEventEnded) {
        for (const source of sources) {
            try {
                if (!await hasLocalCache(options.buildUrl(source))) continue;
                const cachedData = await requestData(source, options, true, 1 / 0, 1);
                if ((!options.validate || options.validate(cachedData, source)) && isConfirmedEnded(cachedData)) {
                    const cachedResult = { data: cachedData, sourceName: source.name };
                    if (source.name == sources[0]?.name) {
                        clearDataSourceProblem(source.name);
                    }
                    return cachedResult;
                }
            } catch {
                // Continue scanning remaining local caches
            }
        }
    }

    for (const source of sources) {
        try {
            // 写入实时点只校验本机已有的各源缓存。普通 forceReadCache 在缺失时仍会联网。
            if (options.localOnly) {
                if (!await hasLocalCache(options.buildUrl(source))) continue;
                const data = await requestData(source, options, true, Infinity, 1);
                if (!options.validate || options.validate(data, source)) {
                    updateBestResult({ data, sourceName: source.name });
                }
                continue;
            }
            if (isEventEnded && !options.forceFullRefresh) {
                const hasCache = await hasLocalCache(options.buildUrl(source));
                if (hasCache) {
                    const cachedData = await requestData(source, options, true, 1 / 0, 1);
                    if (!options.validate || options.validate(cachedData, source)) {
                        const cachedResult = { data: cachedData, sourceName: source.name };
                        const latestTime = options.getLatestDataTime!(cachedData);
                        if (isConfirmedEnded(cachedData)) {
                            updateBestResult(cachedResult);
                            preferredSourcePassed = preferredSourcePassed || source.name == sources[0]?.name;
                            break;
                        }
                        if (isWithinPostEndWindow && latestTime > 0) {
                            updateBestResult(cachedResult);
                            void requestData(source, options, false, 0, options.freshRetryCount ?? 3)
                                .catch(e => {
                                    logger('cutoffDataSource', `${options.kind} background refresh from ${source.name} failed: ${e?.message || e}`);
                                });
                            preferredSourcePassed = preferredSourcePassed || source.name == sources[0]?.name;
                            break;
                        }
                        try {
                            const freshData = await requestData(source, options, false, 0, options.freshRetryCount ?? 3);
                            if (!options.validate || options.validate(freshData, source)) {
                                const freshResult = { data: freshData, sourceName: source.name };
                                updateBestResult(freshResult);
                                if (isTerminalFreshEnded(freshData)) {
                                    preferredSourcePassed = preferredSourcePassed || source.name == sources[0]?.name;
                                    break;
                                }
                                logger('cutoffDataSource', `${options.kind} fresh refresh from ${source.name} still has no post-end point (latest=${options.getLatestDataTime!(freshData)}, endAt=${options.endAt}), try next source`);
                                continue;
                            }
                        } catch (e) {
                            if (isReportableDataSourceError(e)) {
                                reportDataSourceProblem(source.name, sourceNames);
                            }
                            logger('cutoffDataSource', `${options.kind} fresh refresh from ${source.name} failed: ${e?.message || e}`);
                        }
                        updateBestResult(cachedResult);
                        continue;
                    }
                }

                const freshData = await requestData(source, options, false, 0, options.retryCount ?? 3);
                if (!options.validate || options.validate(freshData, source)) {
                    updateBestResult({ data: freshData, sourceName: source.name });
                    if (isTerminalFreshEnded(freshData)) {
                        preferredSourcePassed = preferredSourcePassed || source.name == sources[0]?.name;
                        break;
                    }
                    logger('cutoffDataSource', `${options.kind} data from ${source.name} has no post-end point (latest=${options.getLatestDataTime!(freshData)}, endAt=${options.endAt}), try next source`);
                    continue;
                }
                reportDataSourceProblem(source.name, sourceNames);
                logger('cutoffDataSource', `${options.kind} data from ${source.name} failed validation, try next source`);
                continue;
            }

            let data = await requestData(
                source,
                options,
                options.isForceUseCache ?? false,
                options.cacheTime ?? 0,
                options.retryCount ?? 3,
            );
            // 如果需要校验
            if (!options.validate || options.validate(data, source)) {
                let result = { data, sourceName: source.name };
                // 假定当前是最佳数据源并更新档线数据
                updateBestResult(result);
                // shouldReportProblem旨在判断数据源实时性是否有问题。如果存在实时性问题，进if，不存在实时性问题则就用它
                if (options.shouldReportProblem && options.shouldReportProblem(data, source)) {
                    // 如果允许检测到实时性问题时重试，且当前配置为强制读取缓存，进if，不进if就直接标记有问题
                    if (options.retryFreshWhenProblem && (options.isForceUseCache ?? false)) {
                        try {
                            // 拿数据
                            data = await requestData(source, options, false, 0, options.freshRetryCount ?? 3);
                            // 如果需要校验，校验通过
                            if (!options.validate || options.validate(data, source)) {
                                result = { data, sourceName: source.name };
                                // 假定当前是最佳数据源并更新档线数据
                                updateBestResult(result);
                                // 检测实时性，如果实时性校验通过
                                if (!options.shouldReportProblem(data, source)) {
                                    // 就用它，标记当前数据源状态，且更新source name
                                    preferredSourcePassed = preferredSourcePassed || source.name == sources[0]?.name;
                                    // 跳出循环，采用当前数据
                                    break;
                                }
                            }
                        } catch (e) {
                            // 如果检测到数据源有问题且数据源明确返回了404
                            if (isReportableDataSourceError(e)) {
                                reportDataSourceProblem(source.name, sourceNames);
                            }
                            logger('cutoffDataSource', `${options.kind} fresh retry from ${source.name} failed: ${e?.message || e}`);
                        }
                    }
                    // 如果不允许重试或者当前不是强制读取缓存的，报告数据源问题
                    reportDataSourceProblem(source.name, sourceNames);
                    logger('cutoffDataSource', `${options.kind} data from ${source.name} is not fresh enough, try next source`);
                    // 下一轮候选
                    continue;
                }
                // 就用它，标记当前数据源状态，且更新source name
                preferredSourcePassed = preferredSourcePassed || source.name == sources[0]?.name;
                break;
            }
            // 校验不通过，记录一下当前数据源有问题

            reportDataSourceProblem(source.name, sourceNames);
            logger('cutoffDataSource', `${options.kind} data from ${source.name} failed validation, try next source`);
        } catch (e) {
            if (!options.localOnly && isReportableDataSourceError(e)) {
                reportDataSourceProblem(source.name, sourceNames);
            }
            logger('cutoffDataSource', `${options.kind} data source ${source.name} failed: ${e?.message || e}`);
        }
    }

    if (preferredSourcePassed && bestResult?.sourceName == sources[0]?.name) {
        clearDataSourceProblem(bestResult.sourceName);
    }

    return bestResult;
}

export async function getCutoffTrackerData(params: {
    server: Server;
    eventId: number;
    tier: number;
    forceReadCache?: boolean;
    forceFullRefresh?: boolean;
    localOnly?: boolean;
    validateFreshness?: boolean;
    maxStaleMs?: number;
    endAt?: number;
    maxEndLagMs?: number;
    allowEmptyCutoffs?: boolean;
}): Promise<CutoffDataSourceResult<CutoffTrackerResponse> | null> {
    const forceReadCache = params.forceReadCache ?? false;
    const maxStaleMs = params.maxStaleMs ?? 2700000;
    const now = Date.now();
    const isEnded = typeof params.endAt === 'number' && Number.isFinite(params.endAt) && params.endAt > 0 && now > params.endAt;

    return fetchFromCutoffDataSources<CutoffTrackerResponse>({
        kind: 'tracker',
        server: params.server,
        buildUrl: source => `${source.baseUrl}/api/tracker/data?server=${<number>params.server}&event=${params.eventId}&tier=${params.tier}`,
        cacheTime: forceReadCache ? 1 / 0 : 0,
        retryCount: 3,
        isForceUseCache: forceReadCache,
        forceFullRefresh: params.forceFullRefresh,
        localOnly: params.localOnly,
        rtLevel: 1,
        incrementalHooks: !isEnded ? buildFlatCutoffIncrementalHooks() : undefined,
        validate: (data, source) => {
            if (data == null || data.result === false) return false;
            if (source.name === 'CutoffManager') {
                return Array.isArray(data.cutoffs) && (params.allowEmptyCutoffs ? true : data.cutoffs.length > 0);
            }
            return true;
        },
        shouldReportProblem: data => {
            if (!params.validateFreshness || params.server !== Server.cn) return false;
            const latestTime = getLatestTime(data.cutoffs);
            if (!latestTime) return false;
            return now - latestTime >= maxStaleMs;
        },
        selectBetter: (current, next) => getLatestTime(next.data.cutoffs) > getLatestTime(current.data.cutoffs) ? next : current,
        retryFreshWhenProblem: forceReadCache,
        endAt: params.endAt,
        acceptEmptyWhenEnded: Boolean(params.allowEmptyCutoffs),
        getLatestDataTime: data => getLatestTime(data.cutoffs),
    });
}

export async function getCutoffEventTopData(params: {
    server: Server;
    eventId: number;
    interval: number;
    forceReadCache?: boolean;
    forceFullRefresh?: boolean;
    validateFreshness?: boolean;
    endAt?: number;
    maxEndLagMs?: number;
}): Promise<CutoffDataSourceResult<CutoffEventTopResponse> | null> {
    const forceReadCache = params.forceReadCache ?? false;
    const now = Date.now();
    const isEnded = typeof params.endAt === 'number' && Number.isFinite(params.endAt) && params.endAt > 0 && now > params.endAt;

    return fetchFromCutoffDataSources<CutoffEventTopResponse>({
        kind: 'eventTop',
        server: params.server,
        buildUrl: source => `${source.baseUrl}/api/eventtop/data?server=${<number>params.server}&event=${params.eventId}&mid=0&interval=${params.interval}`,
        cacheTime: forceReadCache ? 1 / 0 : 0,
        retryCount: forceReadCache ? 1 : 3,
        isForceUseCache: forceReadCache,
        forceFullRefresh: params.forceFullRefresh,
        rtLevel: 1,
        incrementalHooks: !isEnded && params.interval <= 0
            ? buildTrackerTopIncrementalHooks() as IncrementalMergeHooks<CutoffEventTopResponse>
            : undefined,
        validate: data => data != null && data.result !== false && Array.isArray(data.points) && data.points.length > 0 && Array.isArray(data.users) && data.users.length > 0,
        selectBetter: (current, next) => getLatestTime(next.data.points) > getLatestTime(current.data.points) ? next : current,
        retryFreshWhenProblem: forceReadCache,
        endAt: params.endAt,
        getLatestDataTime: data => getLatestTime(data.points),
    });
}

export async function getCutoffSongTrackerData(params: {
    server: Server;
    eventId: number;
    tier: number;
    forceReadCache?: boolean;
    forceFullRefresh?: boolean;
    validateFreshness?: boolean;
    maxStaleMs?: number;
    endAt?: number;
    retryCount?: number;
    rtLevel?: number;
    timeoutMs?: number;
    customRequest?: FetchFromCutoffDataSourcesOptions<any>['customRequest'];
}): Promise<CutoffDataSourceResult<any> | null> {
    const forceReadCache = params.forceReadCache ?? false;
    const maxStaleMs = params.maxStaleMs ?? 45 * 60 * 1000;
    const now = Date.now();
    const hasEndAt = typeof params.endAt === 'number' && Number.isFinite(params.endAt) && params.endAt > 0;
    const isEnded = hasEndAt && now > params.endAt!;

    return fetchFromCutoffDataSources<any>({
        kind: 'songTracker',
        server: params.server,
        buildUrl: source => `${source.baseUrl}/api/bandori/tracker/data?server=${<number>params.server}&event=${params.eventId}&type=song&tier=${params.tier}`,
        cacheTime: forceReadCache ? Infinity : 0,
        retryCount: params.retryCount ?? 1,
        freshRetryCount: params.retryCount ?? 1,
        isForceUseCache: forceReadCache,
        forceFullRefresh: params.forceFullRefresh,
        rtLevel: params.forceFullRefresh ? 2 : (params.rtLevel ?? 1),
        timeoutMs: params.timeoutMs,
        customRequest: params.customRequest,
        incrementalHooks: !isEnded ? buildSongCutoffIncrementalHooks() : undefined,
        validate: data => hasSongCutoffPoints(data),
        shouldReportProblem: data => {
            if (!params.validateFreshness || params.server !== Server.cn) return false;
            const latest = getSongCutoffLatestTime(data);
            if (!latest) return true;
            if (isEnded) return latest < params.endAt!;
            return now - latest >= maxStaleMs;
        },
        selectBetter: (current, next) => getSongCutoffLatestTime(next.data) > getSongCutoffLatestTime(current.data) ? next : current,
        retryFreshWhenProblem: forceReadCache,
        endAt: params.endAt,
        getLatestDataTime: data => getSongCutoffLatestTime(data),
    });
}

export async function getCutoffMonthlyTrackerData(params: {
    server: Server;
    eventId: number;
    tier: number;
    forceReadCache?: boolean;
    forceFullRefresh?: boolean;
    endAt?: number;
    maxStaleMs?: number;
}): Promise<CutoffDataSourceResult<{ result: boolean; cutoffs: CutoffPoint[] }> | null> {
    const forceReadCache = params.forceReadCache ?? false;
    const maxStaleMs = params.maxStaleMs ?? 30 * 60 * 1000;
    const now = Date.now();
    const hasEndAt = typeof params.endAt === 'number' && Number.isFinite(params.endAt) && params.endAt > 0;
    const isEnded = hasEndAt && now > params.endAt!;

    if (!forceReadCache && !isEnded && !params.forceFullRefresh) {
        const sources = getCutoffSources('monthlyTracker', params.server);
        for (const source of sources) {
            const url = `${source.baseUrl}/api/bandori/tracker/data?server=${<number>params.server}&event=${params.eventId}&type=monthly&tier=${params.tier}`;
            try {
                const cacheFilePath = resolveCachePath(url).fullPath;
                if (needsCnFullRefreshForUrl(url, cacheFilePath)) continue;
                if (!await hasLocalCache(url)) continue;
                const cached = await callAPIAndCacheResponse(url, Infinity, 1, true) as { result?: boolean; cutoffs?: CutoffPoint[] };
                if (cached?.result && Array.isArray(cached.cutoffs) && cached.cutoffs.length > 0) {
                    const latestTime = getLatestTime(cached.cutoffs);
                    if (latestTime > 0 && now - latestTime <= maxStaleMs) {
                        return { data: { result: true, cutoffs: cached.cutoffs }, sourceName: source.name };
                    }
                }
            } catch {
                // ignore cache read error and proceed to live fetch
            }
        }
    }

    return fetchFromCutoffDataSources<{ result: boolean; cutoffs: CutoffPoint[] }>({
        kind: 'monthlyTracker',
        server: params.server,
        buildUrl: source => `${source.baseUrl}/api/bandori/tracker/data?server=${<number>params.server}&event=${params.eventId}&type=monthly&tier=${params.tier}`,
        cacheTime: forceReadCache ? Infinity : 0,
        retryCount: 3,
        isForceUseCache: forceReadCache,
        forceFullRefresh: params.forceFullRefresh,
        rtLevel: 2,
        incrementalHooks: !isEnded ? buildFlatCutoffIncrementalHooks() as IncrementalMergeHooks<{ result: boolean; cutoffs: CutoffPoint[] }> : undefined,
        validate: data => Boolean(data?.result && Array.isArray(data.cutoffs) && data.cutoffs.length > 0),
        shouldReportProblem: data => !forceReadCache && (isEnded
            ? getLatestTime(data.cutoffs) < params.endAt!
            : now - getLatestTime(data.cutoffs) > maxStaleMs),
        selectBetter: (current, next) => getLatestTime(next.data.cutoffs) > getLatestTime(current.data.cutoffs) ? next : current,
        endAt: params.endAt,
        getLatestDataTime: data => getLatestTime(data.cutoffs),
    });
}

export async function getCutoffTrackerTopData(params: {
    server: Server;
    eventId: number;
    type: 'monthly' | 'song' | 'medley';
    songId?: number;
    forceReadCache?: boolean;
    forceFullRefresh?: boolean;
    retryCount?: number;
    rtLevel?: number;
    timeoutMs?: number;
    validateFreshness?: boolean;
    maxStaleMs?: number;
    endAt?: number;
    customRequest?: FetchFromCutoffDataSourcesOptions<{ points?: any[]; users?: any[]; result?: boolean; success?: boolean; [key: string]: any }>['customRequest'];
}): Promise<CutoffDataSourceResult<{ points?: any[]; users?: any[]; result?: boolean; success?: boolean; [key: string]: any }> | null> {
    const forceReadCache = params.forceReadCache ?? false;
    const now = Date.now();
    const maxStaleMs = params.maxStaleMs ?? 30 * 60 * 1000;
    const hasEndAt = typeof params.endAt === 'number' && Number.isFinite(params.endAt) && params.endAt > 0;
    const isEnded = hasEndAt && now > params.endAt!;

    return fetchFromCutoffDataSources<{ points?: any[]; users?: any[]; result?: boolean; success?: boolean; [key: string]: any }>({
        kind: 'trackerTop',
        server: params.server,
        buildUrl: source => {
            if (source.name === 'CutoffManager' && params.type === 'medley') {
                return `${source.baseUrl}/api/bandori/tracker/topdata?server=${<number>params.server}&event=${params.eventId}&type=song&song=0`;
            }
            let url = `${source.baseUrl}/api/bandori/tracker/topdata?server=${<number>params.server}&event=${params.eventId}&type=${params.type}`;
            if (params.type === 'song' && params.songId != undefined) {
                url += `&song=${params.songId}`;
            }
            return url;
        },
        cacheTime: forceReadCache ? Infinity : 0,
        retryCount: params.retryCount ?? 3,
        freshRetryCount: params.retryCount ?? 3,
        isForceUseCache: forceReadCache,
        forceFullRefresh: params.forceFullRefresh,
        rtLevel: params.forceFullRefresh ? 2 : (params.rtLevel ?? 1),
        timeoutMs: params.timeoutMs,
        customRequest: params.customRequest,
        incrementalHooks: !isEnded ? buildTrackerTopIncrementalHooks() : undefined,
        validate: data => Boolean(
            data && data.result !== false && data.success !== false
            && Array.isArray(data.points) && data.points.length > 0
            && Array.isArray(data.users) && data.users.length > 0,
        ),
        shouldReportProblem: data => {
            if (!params.validateFreshness || params.server !== Server.cn) return false;
            const latest = getLatestTime(data.points);
            if (!latest) return true;
            if (isEnded) return latest < params.endAt!;
            return now - latest > maxStaleMs;
        },
        selectBetter: (current, next) => getLatestTime(next.data.points) > getLatestTime(current.data.points) ? next : current,
        retryFreshWhenProblem: forceReadCache,
        endAt: params.endAt,
        getLatestDataTime: data => getLatestTime(data.points),
    });
}

export async function getCutoffBorderPlayersData(params: {
    server: Server;
    type: 'event' | 'song' | 'monthly';
    eventId?: number;
    songId?: number;
    tier?: number;
    includeRaw?: boolean;
}): Promise<CutoffDataSourceResult<LatestRawBorderResponse> | null> {
    if (params.server !== Server.cn || !isCutoffManagerServer(Server.cn)) return null;
    const live = await fetchLatestRawBorders({
        server: Server.cn,
        type: params.type,
        eventId: params.eventId,
        songId: params.songId,
        tier: params.tier,
        includeRaw: params.includeRaw ?? false,
    });
    return live ? { data: live, sourceName: 'CutoffManager' } : null;
}

export async function getCutoffBorderOverviewData(params: {
    server: Server;
    includeRaw?: boolean;
}): Promise<CutoffDataSourceResult<LatestRawOverviewResponse> | null> {
    if (params.server !== Server.cn || !isCutoffManagerServer(Server.cn)) return null;
    const live = await fetchLatestRawOverview(Server.cn, params.includeRaw ?? false);
    return live ? { data: live, sourceName: 'CutoffManager' } : null;
}
