import type { PlayerTimePoint } from './TrackerTop';

export const DEFAULT_TOP_RATE_SLEEP_MINUTES = 25;
export const MIN_TOP_RATE_SLEEP_MINUTES = 1;
export const MAX_TOP_RATE_SLEEP_MINUTES = 7 * 24 * 60;
export const MAX_TOP_RATE_SLEEP_ROWS = 400;
export const DEFAULT_TOP_RATE_SLEEP_THRESHOLD_MS = DEFAULT_TOP_RATE_SLEEP_MINUTES * 60 * 1000;
export const MAX_SLEEP_SAMPLE_GAP_MS = 5 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

export function parseTopRateSleepMinutes(
    value: unknown,
): { ok: true; minutes: number } | { ok: false; error: string } {
    if (value === undefined) {
        return { ok: true, minutes: DEFAULT_TOP_RATE_SLEEP_MINUTES };
    }
    if (
        typeof value !== 'number'
        || !Number.isInteger(value)
        || value < MIN_TOP_RATE_SLEEP_MINUTES
        || value > MAX_TOP_RATE_SLEEP_MINUTES
    ) {
        return {
            ok: false,
            error: `睡眠时间须为 ${MIN_TOP_RATE_SLEEP_MINUTES} 到 ${MAX_TOP_RATE_SLEEP_MINUTES} 之间的整数分钟`,
        };
    }
    return { ok: true, minutes: value };
}

export interface TopRateSleepInterval {
    start: number;
    end: number;
    durationMs: number;
}

export interface TopRateSleepOptions {
    startAt?: number;
    endAt?: number;
    breakTimeMs?: number;
    maxSampleGapMs?: number;
}

export interface TopRateSleepSummary {
    intervals: TopRateSleepInterval[];
    totalSleepMs: number;
    averageDailySleepMs: number | null;
    elapsedMs: number;
    validPointCount: number;
}

export function normalizeTimeMs(time: number): number {
    return time < 1e12 ? time * 1000 : time;
}

function resolveEffectiveMaxGapMs(
    points: readonly PlayerTimePoint[],
    breakTimeMs: number,
    maxSampleGapMs?: number,
): number {
    if (maxSampleGapMs !== undefined) {
        return maxSampleGapMs;
    }
    const gaps: number[] = [];
    for (let i = 1; i < points.length; i++) {
        const gap = points[i].time - points[i - 1].time;
        if (gap > 0) gaps.push(gap);
    }
    if (gaps.length === 0) {
        return Math.min(breakTimeMs, MAX_SLEEP_SAMPLE_GAP_MS);
    }
    gaps.sort((a, b) => a - b);
    const medianGap = gaps[Math.floor(gaps.length / 2)];
    return Math.min(breakTimeMs, Math.max(MAX_SLEEP_SAMPLE_GAP_MS, medianGap * 1.8));
}

/**
 * Analyze all sleep/stoppage intervals where a player's score remained unchanged
 * beyond `breakTimeMs`, guarding against out-of-range gaps and trailing noise.
 */
export function analyzeTopRateSleep(
    timeline: readonly PlayerTimePoint[],
    options: TopRateSleepOptions = {},
): TopRateSleepSummary {
    const breakTimeMs = options.breakTimeMs ?? DEFAULT_TOP_RATE_SLEEP_THRESHOLD_MS;
    const endAtMs = options.endAt != null && Number.isFinite(options.endAt)
        ? normalizeTimeMs(options.endAt)
        : Infinity;

    const filtered: PlayerTimePoint[] = [];
    let ordered = true;
    let prevTime = -Infinity;

    for (let i = 0; i < timeline.length; i++) {
        const point = timeline[i];
        if (!point || !Number.isFinite(point.time) || !Number.isFinite(point.value)) continue;
        const time = normalizeTimeMs(point.time);
        if (time > endAtMs) continue;
        if (time < prevTime) ordered = false;
        prevTime = time;
        filtered.push({ time, value: point.value });
    }

    if (!ordered) {
        filtered.sort((a, b) => a.time - b.time);
    }

    const effectiveMaxGapMs = resolveEffectiveMaxGapMs(filtered, breakTimeMs, options.maxSampleGapMs);

    const intervals: TopRateSleepInterval[] = [];
    let runStart: number | null = null;
    let runLast: number | null = null;
    let runScore: number | null = null;
    let hadAbsentSinceLast = false;
    let validPointCount = 0;
    let firstValidTime: number | null = null;
    let latestValidTime: number | null = null;

    for (let i = 0; i < filtered.length; i++) {
        const point = filtered[i];
        if (point.value < 0) {
            if (runScore !== null) {
                hadAbsentSinceLast = true;
            }
            continue;
        }

        validPointCount++;
        if (firstValidTime === null) firstValidTime = point.time;
        latestValidTime = point.time;

        if (runScore === null) {
            runStart = point.time;
            runLast = point.time;
            runScore = point.value;
            hadAbsentSinceLast = false;
        } else if (point.value === runScore) {
            runLast = point.time;
            hadAbsentSinceLast = false;
        } else {
            const end = !hadAbsentSinceLast && point.time - runLast! <= effectiveMaxGapMs
                ? point.time
                : runLast!;
            const durationMs = end - runStart!;
            if (durationMs > breakTimeMs) {
                intervals.push({ start: runStart!, end, durationMs });
            }
            runStart = point.time;
            runLast = point.time;
            runScore = point.value;
            hadAbsentSinceLast = false;
        }
    }

    if (runStart !== null && runLast !== null) {
        const durationMs = runLast - runStart;
        if (durationMs > breakTimeMs) {
            intervals.push({ start: runStart, end: runLast, durationMs });
        }
    }

    const totalSleepMs = intervals.reduce((sum, item) => sum + item.durationMs, 0);
    let effectiveStart = firstValidTime;
    if (options.startAt != null && Number.isFinite(options.startAt)) {
        const startAtMs = normalizeTimeMs(options.startAt);
        effectiveStart = firstValidTime !== null ? Math.min(startAtMs, firstValidTime) : startAtMs;
    }

    const elapsedMs = effectiveStart !== null && latestValidTime !== null && latestValidTime > effectiveStart
        ? latestValidTime - effectiveStart
        : 0;
    const averageDailySleepMs = elapsedMs > 0
        ? Math.floor((totalSleepMs * DAY_MS) / elapsedMs)
        : null;

    return {
        intervals,
        totalSleepMs,
        averageDailySleepMs,
        elapsedMs,
        validPointCount,
    };
}

/** Format a duration in milliseconds as hours and minutes (without collapsing >=24h into days). */
export function formatSleepDuration(durationMs: number): string {
    if (!Number.isFinite(durationMs)) return '?';
    const totalMinutes = Math.max(0, Math.floor(durationMs / 60_000));
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours > 0 && minutes > 0) return `${hours}小时${minutes}分钟`;
    if (hours > 0) return `${hours}小时`;
    return `${minutes}分钟`;
}
