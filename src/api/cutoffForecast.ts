import axios from 'axios';
import type { CutoffPoint } from './cutoffDataSource';

export const forecastTiers = new Set([20, 50, 100, 500, 1000, 1500, 2000]);
export const forecastDelay = 24 * 60 * 60_000;
export const forecastMaxAge = 75 * 60_000;
const timeout = 1200;

interface ForecastKey {
    server: number;
    eventId: number;
    tier: number;
    startAt: number;
    endAt: number;
    estimated: boolean;
}

export interface CutoffForecast {
    startAt: number;
    endAt: number;
    asOf: number;
    prediction: number;
    cutoffs: CutoffPoint[];
    history: ForecastEstimate[];
}

export type ForecastEstimate = CutoffPoint & { replay?: boolean };

// Historical closing estimates can rise or fall. They do not follow the
// monotonicity rule for projected cumulative PT and may have missing slots.
function parseHistory(points: unknown, startAt: number, asOf: number): ForecastEstimate[] {
    if (!Array.isArray(points)) return [];
    const history: ForecastEstimate[] = [];
    let previous = startAt - 1;
    for (const p of points) {
        if (!Number.isSafeInteger(p?.time) || p.time <= previous || p.time > asOf ||
            !Number.isSafeInteger(p.ep) || p.ep <= 0 ||
            (p.replay !== undefined && typeof p.replay !== 'boolean')) continue;
        history.push({ time: p.time, ep: p.ep, replay: p.replay === true });
        previous = p.time;
    }
    return history;
}

// The prediction service is optional. Do not persist its replies in the tracker cache.
export function parseForecast(key: ForecastKey, data: any, now = Date.now()): CutoffForecast | undefined {
    if (data?.result !== true || data.server !== key.server || data.tier !== key.tier ||
        data.id !== key.eventId || data.eventId !== key.eventId) return;
    const { startAt, endAt, asOf, observedUntil, prediction, cutoffs } = data;
    if (![startAt, endAt, asOf, observedUntil, prediction].every(Number.isSafeInteger) ||
        prediction <= 0 || startAt > observedUntil || observedUntil > asOf || asOf > now ||
        asOf < startAt + forecastDelay || now - asOf > forecastMaxAge || now >= endAt) return;
    if (!key.estimated && (startAt !== key.startAt || endAt !== key.endAt)) return;
    if (!Array.isArray(cutoffs) || !cutoffs.length) return;
    let previousTime = observedUntil;
    let previousPt = 0;
    for (const point of cutoffs) {
        if (!Number.isSafeInteger(point?.time) || !Number.isSafeInteger(point.ep) ||
            point.time <= previousTime || point.time > endAt || point.ep < previousPt || point.ep <= 0) return;
        previousTime = point.time;
        previousPt = point.ep;
    }
    if (previousTime !== endAt || previousPt !== prediction) return;
    return { startAt, endAt, asOf, prediction, cutoffs, history: parseHistory(data.history, startAt + forecastDelay, asOf) };
}

export async function fetchCutoffForecast(key: ForecastKey): Promise<CutoffForecast | undefined> {
    if (Date.now() < key.startAt + forecastDelay) return;
    const base = (process.env.TSUGU_PREDICT_URL ?? 'http://127.0.0.1').trim().replace(/\/+$/, '');
    if (!base) return;
    try {
        const response = await axios.get(base + '/api/predict', {
            params: { server: key.server, id: key.eventId, tier: key.tier },
            timeout,
            signal: AbortSignal.timeout(timeout),
            proxy: false,
            maxRedirects: 0,
            maxContentLength: 256 * 1024,
        });
        return parseForecast(key, response.data);
    } catch {
        // A missing forecast or an unavailable service must not break ordinary ycx queries.
        return;
    }
}
