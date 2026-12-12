import { AsyncLocalStorage } from 'node:async_hooks';
import { Agent as HttpAgent, type AgentOptions } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import type { Socket } from 'node:net';
import axios, { type AxiosInstance } from 'axios';

export interface TsuguHttpConfig {
    httpKeepAlive?: boolean;
    httpMaxSockets?: number;
    httpMaxFreeSockets?: number;
    httpFreeSocketTimeoutMs?: number;
}

export const tsuguHttpDefaults = {
    httpKeepAlive: true,
    httpMaxSockets: 32,
    httpMaxFreeSockets: 8,
    httpFreeSocketTimeoutMs: 50_000,
};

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
    const options: AgentOptions = { keepAlive };
    if (keepAlive) {
        options.maxSockets = readPoolParameter(config, 'httpMaxSockets');
        options.maxFreeSockets = Math.min(readPoolParameter(config, 'httpMaxFreeSockets'), options.maxSockets);
        options.timeout = readPoolParameter(config, 'httpFreeSocketTimeoutMs');
    }
    const httpAgent = new HttpAgent(options);
    const httpsAgent = new HttpsAgent(options);
    if (keepAlive) {
        keepTimeoutIdleOnly(httpAgent);
        keepTimeoutIdleOnly(httpsAgent);
    }
    const client = axios.create({ httpAgent, httpsAgent });

    return {
        run<T>(callback: () => T): T {
            return tsuguHttpScope.run(client, callback);
        },
        dispose() {
            httpAgent.destroy();
            httpsAgent.destroy();
        },
    };
}

export function getTsuguHttpClient(): AxiosInstance {
    return tsuguHttpScope.getStore() ?? axios;
}
