import axios from 'axios';
import { performance } from 'node:perf_hooks';

const windowMs = 10_000;
const requestsPerWindow = 2;
const requestStarts: number[] = [];
let retryAt = 0;

export class HhwxPlayerRateLimitError extends Error {
    constructor() {
        super('HHWX player API is temporarily rate limited');
    }
}

function retryDelay(header: unknown): number {
    const value = typeof header === 'string' || typeof header === 'number' ? String(header).trim() : '';
    const seconds = value ? Number(value) : NaN;
    const wait = Number.isFinite(seconds) ? seconds * 1_000 : Date.parse(value) - Date.now();
    return Number.isFinite(wait) && wait > 0 ? wait : windowMs;
}

export async function requestHhwxPlayer<T>(request: () => Promise<T>): Promise<T> {
    const now = performance.now();
    while (requestStarts.length > 0 && now - requestStarts[0] >= windowMs) {
        requestStarts.shift();
    }
    if (now < retryAt || requestStarts.length >= requestsPerWindow) {
        throw new HhwxPlayerRateLimitError();
    }
    requestStarts.push(now);

    try {
        return await request();
    } catch (error) {
        if (axios.isAxiosError(error) && error.response?.status === 429) {
            retryAt = Math.max(retryAt, performance.now() + retryDelay(error.response.headers?.['retry-after']));
            throw new HhwxPlayerRateLimitError();
        }
        throw error;
    }
}
