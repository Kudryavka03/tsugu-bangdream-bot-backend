export interface TimePresentEP {
    value: number;
    valueWithRatio: number;
    time: number;
}

export interface CutoffSamplingPoint {
    time: number;
    ep: number;
}

export interface CutoffSamplingInput {
    startAt: number;
    endAt: number;
    cutoffs: readonly CutoffSamplingPoint[];
    latestCutoff?: CutoffSamplingPoint;
}

function normalizeTs(time: number): number {
    return time < 1e12 ? time * 1000 : time;
}

/**
 * Find the index of the cutoff point closest to targetTime via binary search.
 * Ties are broken in favor of the earlier sample.
 */
export function findNearestCutoffIndex(
    cutoffs: readonly CutoffSamplingPoint[],
    targetTime: number,
): number {
    if (!cutoffs || cutoffs.length === 0) return -1;
    if (cutoffs.length === 1) return 0;

    const normalizedTarget = normalizeTs(targetTime);
    let left = 0;
    let right = cutoffs.length - 1;

    while (left <= right) {
        const mid = Math.floor(left + (right - left) / 2);
        const midTime = normalizeTs(cutoffs[mid].time);
        if (midTime === normalizedTarget) {
            return mid;
        }
        if (midTime < normalizedTarget) {
            left = mid + 1;
        } else {
            right = mid - 1;
        }
    }

    if (right < 0) return 0;
    if (left >= cutoffs.length) return cutoffs.length - 1;

    const absRight = Math.abs(normalizedTarget - normalizeTs(cutoffs[right].time));
    const absLeft = Math.abs(normalizeTs(cutoffs[left].time) - normalizedTarget);
    return absRight <= absLeft ? right : left;
}

function findExactCutoffIndex(
    cutoffs: readonly CutoffSamplingPoint[],
    targetTime: number,
): number {
    if (!cutoffs || cutoffs.length === 0) return -1;
    const normalizedTarget = normalizeTs(targetTime);
    let left = 0;
    let right = cutoffs.length - 1;

    while (left <= right) {
        const mid = Math.floor(left + (right - left) / 2);
        const midTime = normalizeTs(cutoffs[mid].time);
        if (midTime === normalizedTarget) {
            return mid;
        }
        if (midTime < normalizedTarget) {
            left = mid + 1;
        } else {
            right = mid - 1;
        }
    }

    return -1;
}

/**
 * Sample a comparison cutoff at the same elapsed time since event start as mainCutoff's latest sample.
 */
export function sampleCutoffAtSameElapsedTime(
    cutoff: CutoffSamplingInput,
    ratio: number,
    mainCutoff: CutoffSamplingInput,
): TimePresentEP {
    if (!cutoff || !cutoff.cutoffs || cutoff.cutoffs.length < 1 || !mainCutoff || !mainCutoff.cutoffs || mainCutoff.cutoffs.length < 1) {
        return { value: 0, valueWithRatio: 0, time: cutoff?.endAt ?? 0 };
    }

    const mainStart = normalizeTs(mainCutoff.startAt);
    const mainLatestTime = normalizeTs(mainCutoff.latestCutoff?.time ?? mainCutoff.cutoffs[mainCutoff.cutoffs.length - 1].time);
    const compareStart = normalizeTs(cutoff.startAt);
    const compareEnd = normalizeTs(cutoff.endAt);

    if (!Number.isFinite(mainStart) || !Number.isFinite(mainLatestTime) || !Number.isFinite(compareStart) || !Number.isFinite(compareEnd)) {
        return { value: 0, valueWithRatio: 0, time: cutoff.endAt };
    }

    const elapsed = Math.max(0, mainLatestTime - mainStart);
    const targetTime = compareStart + elapsed;

    if (targetTime > compareEnd) {
        return { value: 0, valueWithRatio: 0, time: cutoff.endAt };
    }

    const nearestIndex = findNearestCutoffIndex(cutoff.cutoffs, targetTime);
    if (nearestIndex < 0) {
        return { value: 0, valueWithRatio: 0, time: cutoff.endAt };
    }
    const chosen = cutoff.cutoffs[nearestIndex];
    return {
        value: chosen.ep,
        valueWithRatio: Math.round(chosen.ep * ratio),
        time: chosen.time,
    };
}

/**
 * Compute hourly cutoff speed (pt/h) ending at `ts` (or latest point when `ts === 0`)
 * over a lookback window of `prevTimeOffset` ms.
 */
export function computeCutoffSpeedByTime(
    cutoffs: readonly CutoffSamplingPoint[],
    ts: number = 0,
    prevTimeOffset: number = 3600000,
): number {
    if (!cutoffs || cutoffs.length < 2) return 0;

    const targetIndex = ts ? findExactCutoffIndex(cutoffs, ts) : cutoffs.length - 1;
    if (targetIndex <= 0) return 0;

    const preCmpTime = normalizeTs(cutoffs[targetIndex].time);
    const lastCutoffEp = cutoffs[targetIndex].ep;
    const timePrev = preCmpTime - prevTimeOffset;
    const prevIndex = findNearestCutoffIndex(cutoffs, timePrev);
    if (prevIndex < 0) return 0;

    const prevTime = normalizeTs(cutoffs[prevIndex].time);
    const actualSpan = preCmpTime - prevTime;

    if (prevTimeOffset < 3600000) {
        if (prevIndex >= targetIndex || actualSpan <= 0 || actualSpan > prevTimeOffset * 1.5) {
            return NaN;
        }
        return Math.round((lastCutoffEp - cutoffs[prevIndex].ep) / (actualSpan / 3600000));
    }

    if (prevIndex >= targetIndex || prevIndex === 0 || actualSpan > prevTimeOffset * 2) {
        const timeOld = preCmpTime - normalizeTs(cutoffs[targetIndex - 1].time);
        if (timeOld <= 0) return 0;
        return Math.round((lastCutoffEp - cutoffs[targetIndex - 1].ep) / (timeOld / 3600000));
    }

    return Math.round((lastCutoffEp - cutoffs[prevIndex].ep) / (actualSpan / 3600000));
}

export interface HourlySpeedPoint {
    time: number;
    speed: number;
}

/**
 * Sample true hourly EP growth rate (pt/h) roughly every `intervalMs` (default 1 hour)
 * across the monotonic cutoff series, including a final 1-hour lookback sample at the latest point.
 */
export function sampleCutoffHourlySpeed(
    cutoffs: readonly CutoffSamplingPoint[],
    startAt?: number,
    endAt?: number,
    intervalMs: number = 3_600_000,
): HourlySpeedPoint[] {
    if (!cutoffs || cutoffs.length < 2 || !Number.isFinite(intervalMs) || intervalMs <= 0) {
        return [];
    }

    const hasStart = startAt != null && Number.isFinite(startAt) && startAt > 0;
    const hasEnd = endAt != null && Number.isFinite(endAt) && endAt > 0;
    const normStartAt = hasStart ? normalizeTs(startAt!) : 0;
    const normEndAt = hasEnd ? normalizeTs(endAt!) : 0;

    const sorted = cutoffs
        .filter(Boolean)
        .map((c) => ({ time: normalizeTs(c.time), ep: Number(c.ep) }))
        .filter((c) => Number.isFinite(c.time) && Number.isFinite(c.ep))
        .sort((a, b) => a.time - b.time);

    const deduped: CutoffSamplingPoint[] = [];
    for (const c of sorted) {
        if (hasStart && c.time < normStartAt) continue;
        if (hasEnd && c.time > normEndAt + 60_000) continue;
        const last = deduped[deduped.length - 1];
        if (last && last.time === c.time) {
            if (c.ep > last.ep) last.ep = c.ep;
        } else {
            deduped.push(c);
        }
    }

    const clean: CutoffSamplingPoint[] = [];
    let maxEp = -Infinity;
    for (const c of deduped) {
        if (c.ep < maxEp) continue;
        maxEp = c.ep;
        clean.push(c);
    }

    if (clean.length < 2) return [];

    const res: HourlySpeedPoint[] = [];
    let prevIdx = 0;
    const lastIdx = clean.length - 1;

    while (prevIdx < lastIdx) {
        const target = clean[prevIdx].time + intervalMs;
        if (target >= clean[lastIdx].time) {
            const backIdx = findNearestCutoffIndex(clean, clean[lastIdx].time - intervalMs);
            const refIdx = backIdx < lastIdx ? backIdx : prevIdx;
            const dt = clean[lastIdx].time - clean[refIdx].time;
            if (dt > 0 && (res.length === 0 || dt >= intervalMs * 0.25)) {
                const speed = Math.max(0, Math.round((clean[lastIdx].ep - clean[refIdx].ep) / (dt / 3_600_000)));
                res.push({ time: clean[lastIdx].time, speed });
            }
            break;
        }

        let nextIdx = findNearestCutoffIndex(clean, target);
        if (nextIdx <= prevIdx) {
            nextIdx = prevIdx + 1;
        }
        const dt = clean[nextIdx].time - clean[prevIdx].time;
        if (dt > 0) {
            const speed = Math.max(0, Math.round((clean[nextIdx].ep - clean[prevIdx].ep) / (dt / 3_600_000)));
            res.push({ time: clean[nextIdx].time, speed });
        }
        prevIdx = nextIdx;
    }

    return res;
}

/**
 * Pick a clean integer multiplier so `maxSpeed * multiplier` fits within `referenceMaxY * targetPeakRatio`
 * without inflating the main EP chart Y-axis ceiling.
 */
export function chooseSpeedDisplayMultiplier(
    referenceMaxY: number,
    maxSpeed: number,
    targetPeakRatio: number = 0.85,
): number {
    if (!Number.isFinite(referenceMaxY) || !Number.isFinite(maxSpeed) || referenceMaxY <= 0 || maxSpeed <= 0) {
        return 1;
    }
    const limit = (referenceMaxY * targetPeakRatio) / maxSpeed;
    if (!Number.isFinite(limit) || limit <= 1) return 1;

    const exp = Math.floor(Math.log10(limit));
    const bases = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
    let best = 1;
    for (const e of [Math.max(0, exp - 1), exp]) {
        const pow = Math.pow(10, e);
        for (const base of bases) {
            const raw = base * pow;
            if (Math.abs(raw - Math.round(raw)) > 1e-9) continue;
            const cand = Math.round(raw);
            if (cand >= 1 && cand <= limit && cand > best) {
                best = cand;
            }
        }
    }
    return best;
}

export interface NiceAxisScale {
    max: number;
    stepSize: number;
}

/**
 * Compute a clean linear Y-axis upper bound and tick step for speed values (`pt/h`).
 */
export function computeNiceSpeedAxis(maxSpeed: number, targetTicks: number = 6): NiceAxisScale {
    if (!Number.isFinite(maxSpeed) || maxSpeed <= 0) {
        return { max: 5000, stepSize: 1000 };
    }
    const paddedMax = maxSpeed * 1.18;
    const roughStep = paddedMax / Math.max(2, targetTicks);
    const exp = Math.floor(Math.log10(roughStep));
    const pow = Math.pow(10, exp);
    const candidates = [1, 1.5, 2, 2.5, 3, 4, 5, 8, 10];
    let stepSize = 10 * pow;
    for (const c of candidates) {
        const candidate = c * pow;
        if (candidate >= roughStep) {
            stepSize = candidate;
            break;
        }
    }
    stepSize = Math.max(1, Math.round(stepSize));
    const max = Math.ceil(paddedMax / stepSize) * stepSize;
    return { max, stepSize };
}

/**
 * Format right-hand speed Y-axis tick values cleanly (using `万` for scales >= 50,000).
 */
export function formatSpeedAxisTick(value: number, axisMax: number): string {
    if (!Number.isFinite(value)) return '';
    if (value === 0) return '0';
    if (axisMax >= 50_000) {
        const wan = value / 10_000;
        const text = Number.isInteger(wan)
            ? String(wan)
            : wan.toFixed(1).replace(/\.0$/, '');
        return `${text}万`;
    }
    return Math.round(value).toLocaleString('en-US');
}
