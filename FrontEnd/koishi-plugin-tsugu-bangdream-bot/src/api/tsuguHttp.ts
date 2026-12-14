import { AsyncLocalStorage } from 'node:async_hooks';
import { Agent as HttpAgent, type AgentOptions } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import type { Socket } from 'node:net';
import axios, { type AxiosInstance } from 'axios';

export interface TsuguHttpConfig {
    httpKeepAlive?: boolean;
    httpKeepWarm?: boolean;
    httpMaxSockets?: number;
    httpMaxFreeSockets?: number;
    httpFreeSocketTimeoutMs?: number;
}

export const tsuguHttpDefaults = {
    httpKeepAlive: true,
    httpKeepWarm: true,
    httpMaxSockets: 32,
    httpMaxFreeSockets: 8,
    httpFreeSocketTimeoutMs: 50_000,
};

interface KeepWarmTarget {
    origin: string;
    url: URL;
    probeUrl: string;
}

const tsuguHttpScope = new AsyncLocalStorage<AxiosInstance>();
const maxTimerMs = 2_147_483_647;

function readPoolParameter(config: TsuguHttpConfig, key: 'httpMaxSockets' | 'httpMaxFreeSockets' | 'httpFreeSocketTimeoutMs') {
    const value = config[key] ?? tsuguHttpDefaults[key];
    const limit = key === 'httpFreeSocketTimeoutMs' ? maxTimerMs : Number.MAX_SAFE_INTEGER;
    if (!Number.isSafeInteger(value) || value < 1 || value > limit) {
        throw new RangeError(`${key} must be an integer between 1 and ${limit}.`);
    }
    return value;
}

function keepTimeoutIdleOnly(agent: HttpAgent) {
    // Node applies the agent timeout when a socket becomes idle. Keep it off
    // while connecting or in use so Axios controls the timeout of each request.
    const createConnection = agent.createConnection.bind(agent);
    agent.createConnection = (options, callback) => createConnection({ ...options, timeout: 0 }, callback);
    const reuseSocket = agent.reuseSocket.bind(agent);
    agent.reuseSocket = (socket, request) => {
        reuseSocket(socket, request);
        (socket as Socket).setTimeout(0);
    };
}

export function createTsuguHttpPool(config: TsuguHttpConfig) {
    const keepAlive = config.httpKeepAlive ?? tsuguHttpDefaults.httpKeepAlive;
    if (typeof keepAlive !== 'boolean') throw new TypeError('httpKeepAlive must be a boolean.');
    const keepWarm = config.httpKeepWarm ?? tsuguHttpDefaults.httpKeepWarm;
    if (typeof keepWarm !== 'boolean') throw new TypeError('httpKeepWarm must be a boolean.');
    const options: AgentOptions = { keepAlive };
    if (keepAlive) {
        const freeSocketTimeoutMs = readPoolParameter(config, 'httpFreeSocketTimeoutMs');
        options.maxSockets = readPoolParameter(config, 'httpMaxSockets');
        options.maxFreeSockets = Math.min(readPoolParameter(config, 'httpMaxFreeSockets'), options.maxSockets);
        options.timeout = freeSocketTimeoutMs;
        options.keepAliveMsecs = Math.min(30_000, freeSocketTimeoutMs);
    }
    const httpAgent = new HttpAgent(options);
    const httpsAgent = new HttpsAgent(options);
    if (keepAlive) {
        keepTimeoutIdleOnly(httpAgent);
        keepTimeoutIdleOnly(httpsAgent);
    }
    const client = axios.create({ httpAgent, httpsAgent });
    const lastActivityByOrigin = new Map<string, number>();
    client.interceptors.response.use((response) => {
        const rawUrl = response.config.url;
        if (typeof rawUrl === 'string') {
            try {
                const origin = new URL(rawUrl, response.config.baseURL).origin;
                lastActivityByOrigin.set(origin, Date.now());
            } catch {}
        }
        return response;
    });

    function countOriginSockets(url: URL): { active: number; free: number } {
        const agent = url.protocol === 'https:' ? httpsAgent : httpAgent;
        const host = url.hostname.replace(/^\[|\]$/g, '');
        const port = url.port || (url.protocol === 'https:' ? '443' : '80');
        const prefix = `${host}:${port}:`;
        const sumBuckets = (buckets: NodeJS.ReadOnlyDict<Socket[]>) => {
            let total = 0;
            for (const [key, sockets] of Object.entries(buckets)) {
                if (key.startsWith(prefix) && sockets) total += sockets.length;
            }
            return total;
        };
        return {
            active: sumBuckets(agent.sockets),
            free: sumBuckets(agent.freeSockets),
        };
    }

    let disposed = false;
    let warmTimer: NodeJS.Timeout | undefined;
    let warmController: AbortController | undefined;

    function stopKeepWarm() {
        if (warmTimer) {
            clearInterval(warmTimer);
            warmTimer = undefined;
        }
        if (warmController) {
            warmController.abort();
            warmController = undefined;
        }
    }

    function startKeepWarm(urls: readonly (string | undefined)[], intervalMs?: number): void {
        stopKeepWarm();
        if (disposed || !keepAlive || !keepWarm) return;

        let effectiveIntervalMs: number;
        if (intervalMs !== undefined) {
            if (!Number.isSafeInteger(intervalMs) || intervalMs < 1 || intervalMs > maxTimerMs) {
                throw new RangeError(`intervalMs must be an integer between 1 and ${maxTimerMs}.`);
            }
            effectiveIntervalMs = intervalMs;
        } else {
            effectiveIntervalMs = Math.max(
                50,
                Math.min(25_000, Math.floor((options.timeout ?? tsuguHttpDefaults.httpFreeSocketTimeoutMs) / 2)),
            );
        }

        const targets: KeepWarmTarget[] = [];
        const seenOrigins = new Set<string>();
        for (const raw of urls) {
            if (typeof raw !== 'string') continue;
            const trimmed = raw.trim();
            if (!trimmed) continue;
            let parsed: URL;
            try {
                parsed = new URL(trimmed);
            } catch {
                continue;
            }
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
            if (seenOrigins.has(parsed.origin)) continue;
            seenOrigins.add(parsed.origin);
            targets.push({
                origin: parsed.origin,
                url: parsed,
                probeUrl: `${trimmed.replace(/\/+$/, '')}/currentEvents`,
            });
        }
        if (targets.length === 0) return;

        const controller = new AbortController();
        warmController = controller;
        const probing = new Set<string>();

        const probe = async (target: KeepWarmTarget, force: boolean) => {
            if (disposed || controller.signal.aborted || probing.has(target.origin)) return;
            const { active, free } = countOriginSockets(target.url);
            if (active > 0 && free === 0) return;
            if (!force && free > 0 && Date.now() - (lastActivityByOrigin.get(target.origin) ?? 0) < effectiveIntervalMs * 0.8) {
                return;
            }
            probing.add(target.origin);
            try {
                await client.head(target.probeUrl, {
                    timeout: Math.min(10_000, Math.max(1_000, effectiveIntervalMs)),
                    maxRedirects: 0,
                    signal: controller.signal,
                    validateStatus: () => true,
                });
            } catch {
            } finally {
                probing.delete(target.origin);
            }
        };

        for (const target of targets) {
            void probe(target, true);
        }
        warmTimer = setInterval(() => {
            for (const target of targets) {
                void probe(target, false);
            }
        }, effectiveIntervalMs);
        warmTimer.unref?.();
    }

    return {
        run<T>(callback: () => T): T {
            return tsuguHttpScope.run(client, callback);
        },
        startKeepWarm,
        dispose() {
            disposed = true;
            stopKeepWarm();
            httpAgent.destroy();
            httpsAgent.destroy();
        },
    };
}

export function getTsuguHttpClient(): AxiosInstance {
    return tsuguHttpScope.getStore() ?? axios;
}
