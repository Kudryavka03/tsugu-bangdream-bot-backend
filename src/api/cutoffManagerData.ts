import { type AxiosRequestConfig } from 'axios';
import { axiosGetWithKeepAliveRetry, sharedHttpAgent, sharedHttpsAgent } from '@/api/downloader';
import { getCutoffManagerUrl, isCutoffManagerServer } from '@/config';
import { Server } from '@/types/Server';

export function isLoopbackUrl(url: string): boolean {
    return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(url);
}

export function buildCutoffManagerAxiosConfig(url: string, timeoutMs = 6000): AxiosRequestConfig {
    return {
        timeout: timeoutMs,
        httpAgent: sharedHttpAgent,
        httpsAgent: sharedHttpsAgent,
        ...(isLoopbackUrl(url) ? { proxy: false as const } : {}),
    };
}

export interface LatestBorderUser {
    uid: number;
    name: string;
    introduction: string;
    rank: number;
    sid: number;
    strained: number;
    degrees: number[];
    ranking: number;
    point: number;
    raw?: unknown;
}

export interface LatestRawSingleSnapshot {
    ok: true;
    result: true;
    server: number;
    serverCode: string;
    type: 'event' | 'monthly';
    eventId: number;
    eventKind: string;
    eventName: string;
    api: string;
    fetchedAt: number;
    tiers: number[];
    topUsers: LatestBorderUser[];
    borderUsers: LatestBorderUser[];
    meta: Record<string, unknown>;
    rawData?: unknown;
}

export interface LatestRawSongEntry {
    musicId: number;
    isMedley: boolean;
    fetchedAt: number;
    tiers: number[];
    topUsers: LatestBorderUser[];
    borderUsers: LatestBorderUser[];
    rawData?: unknown;
}

export interface LatestRawSongSnapshot {
    ok: true;
    result: true;
    server: number;
    serverCode: string;
    type: 'song';
    eventId: number;
    eventKind: string;
    eventName: string;
    api: string;
    fetchedAt: number;
    isMedley: boolean;
    songIds: number[];
    songs: LatestRawSongEntry[];
    meta: Record<string, unknown>;
}

export interface LatestRawOverviewResponse {
    ok: boolean;
    server: number;
    serverCode: string;
    event: LatestRawSingleSnapshot | null;
    song: LatestRawSongSnapshot | null;
    monthly: LatestRawSingleSnapshot | null;
}

export type LatestRawBorderResponse = LatestRawSingleSnapshot | LatestRawSongSnapshot;

export async function fetchLatestRawBorders(params: {
    server: Server;
    type: 'event' | 'song' | 'monthly';
    eventId?: number;
    songId?: number;
    tier?: number;
    includeRaw?: boolean;
}): Promise<LatestRawBorderResponse | null> {
    if (!isCutoffManagerServer(params.server)) return null;
    const baseUrl = getCutoffManagerUrl();
    if (!baseUrl) return null;

    const query = new URLSearchParams({
        server: String(<number>params.server),
        type: params.type,
        includeRaw: params.includeRaw ? 'true' : 'false',
    });
    if (params.eventId !== undefined) query.set('event', String(params.eventId));
    if (params.songId !== undefined) query.set('song', String(params.songId));
    if (params.tier !== undefined) query.set('tier', String(params.tier));

    const url = `${baseUrl}/api/bandori/latest/raw?${query.toString()}`;
    try {
        const { data } = await axiosGetWithKeepAliveRetry<LatestRawBorderResponse>(
            url,
            buildCutoffManagerAxiosConfig(url, 6000),
        );
        if (!data || (data as { ok?: boolean }).ok === false) return null;
        return data;
    } catch (e: any) {
        if (e?.response?.status === 404) return null;
        throw e;
    }
}

export async function fetchLatestRawOverview(
    server: Server,
    includeRaw = false,
): Promise<LatestRawOverviewResponse | null> {
    if (!isCutoffManagerServer(server)) return null;
    const baseUrl = getCutoffManagerUrl();
    if (!baseUrl) return null;

    const url = `${baseUrl}/api/bandori/latest/overview?server=${<number>server}&includeRaw=${includeRaw ? 'true' : 'false'}`;
    try {
        const { data } = await axiosGetWithKeepAliveRetry<LatestRawOverviewResponse>(
            url,
            buildCutoffManagerAxiosConfig(url, 6000),
        );
        if (!data || !data.ok) return null;
        return data;
    } catch (e: any) {
        if (e?.response?.status === 404) return null;
        throw e;
    }
}

const DEFAULT_KEEPALIVE_INTERVAL_MS = 45_000;
let keepAliveTimer: NodeJS.Timeout | null = null;
let keepAliveInFlight = false;

export async function pingCutoffManagerKeepAlive(): Promise<boolean> {
    const baseUrl = getCutoffManagerUrl();
    if (!baseUrl || keepAliveInFlight) return false;
    keepAliveInFlight = true;
    const url = `${baseUrl}/api/health`;
    try {
        await axiosGetWithKeepAliveRetry(url, buildCutoffManagerAxiosConfig(url, 5000));
        return true;
    } catch {
        return false;
    } finally {
        keepAliveInFlight = false;
    }
}

export function stopCutoffManagerKeepAlive(): void {
    if (keepAliveTimer) {
        clearInterval(keepAliveTimer);
        keepAliveTimer = null;
    }
}

/**
 * Periodically pings CutoffManager `/api/health` (82 bytes) over the shared keep-alive
 * HTTP/HTTPS agent so both Bot <-> CDN and CDN <-> Origin connections remain warm even
 * across long idle intervals (e.g. 10+ minutes between queries).
 */
export function startCutoffManagerKeepAlive(opts: { intervalMs?: number; immediate?: boolean } = {}): boolean {
    stopCutoffManagerKeepAlive();
    const envRaw = process.env.CUTOFF_MANAGER_KEEPALIVE_MS?.trim();
    if (envRaw !== undefined && (/^(0|off|false|disabled)$/i.test(envRaw))) {
        return false;
    }
    const envMs = envRaw ? Number(envRaw) : NaN;
    const rawInterval = opts.intervalMs ?? (Number.isFinite(envMs) && envMs > 0 ? envMs : DEFAULT_KEEPALIVE_INTERVAL_MS);
    if (!Number.isFinite(rawInterval) || rawInterval <= 0) return false;
    const intervalMs = opts.intervalMs !== undefined ? Math.max(50, Math.floor(rawInterval)) : Math.max(10_000, Math.floor(rawInterval));

    if (opts.immediate !== false) {
        void pingCutoffManagerKeepAlive();
    }
    keepAliveTimer = setInterval(() => {
        void pingCutoffManagerKeepAlive();
    }, intervalMs);
    keepAliveTimer.unref?.();
    return true;
}
