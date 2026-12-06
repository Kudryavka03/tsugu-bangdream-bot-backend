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
