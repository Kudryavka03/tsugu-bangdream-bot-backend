import axios, { type AxiosInstance, type AxiosResponse } from 'axios';
import { Logger } from 'koishi';
import { performance } from 'node:perf_hooks';
import { getTsuguHttpClient } from './tsuguHttp';

const requestLogger = new Logger('tsugu-http');

export async function requestWithTiming<T>(
    method: 'GET' | 'POST',
    url: string,
    request: (client: AxiosInstance) => Promise<AxiosResponse<T>>,
    logger = requestLogger,
    ...logArgs: unknown[]
): Promise<AxiosResponse<T>> {
    const start = performance.now();
    let outcome: number | string = 'error';
    try {
        const response = await request(getTsuguHttpClient());
        outcome = response.status;
        return response;
    } catch (error) {
        if (axios.isAxiosError(error)) {
            outcome = error.response?.status ?? error.code ?? outcome;
        }
        throw error;
    } finally {
        const elapsed = (performance.now() - start).toFixed(1);
        logger.info('%s', `${method} ${url} ${outcome} ${elapsed} ms`, ...logArgs);
    }
}
