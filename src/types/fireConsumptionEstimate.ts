export interface FireConsumptionEstimate {
    estimatedFire: number;
    averageIncrementPt: number;
    sampleCount: number;
}

export interface PlayerRatingSnapshot {
    time: number;
    value: number;
}

export interface EventTopScorePoint {
    time: number;
    uid: number;
    value: number;
}

export interface PlayerFireEstimateOptions {
    range?: { begin: number; end: number };
    initialFireDeduction?: number;
    useBaselineZero?: boolean;
}

const SUPPORTED_FIRE_EVENT_TYPES = new Set([
    'story',
    'versus',
    'live_try',
    'mission_live',
    'festival',
    'medley',
]);

const MIN_SAMPLE_COUNT = 3;
const MAX_IQR_RATIO = 0.35;
const MIN_IN_BAND_RATIO = 0.7;

function normalizeTs(time: number): number {
    return time < 1e12 ? time * 1000 : time;
}

function percentile(sorted: readonly number[], p: number): number {
    const idx = (sorted.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function computeStableAverageIncrement(
    deltas: readonly number[],
): { averageIncrementPt: number; sampleCount: number } | undefined {
    if (deltas.length < MIN_SAMPLE_COUNT) return undefined;

    const sorted = [...deltas].sort((a, b) => a - b);
    const med = percentile(sorted, 0.5);
    if (!Number.isFinite(med) || med <= 0) return undefined;

    const q1 = percentile(sorted, 0.25);
    const q3 = percentile(sorted, 0.75);
    if ((q3 - q1) / med > MAX_IQR_RATIO) return undefined;

    const inBand = sorted.filter(d => d >= med * 0.5 && d <= med * 1.5);
    if (inBand.length < MIN_SAMPLE_COUNT || inBand.length / sorted.length < MIN_IN_BAND_RATIO) {
        return undefined;
    }

    const averageIncrementPt = inBand.reduce((sum, d) => sum + d, 0) / inBand.length;
    if (!Number.isFinite(averageIncrementPt) || averageIncrementPt <= 0) return undefined;

    return {
        averageIncrementPt,
        sampleCount: inBand.length,
    };
}

export function canEstimateFireForEventType(eventType?: string): boolean {
    return typeof eventType === 'string' && SUPPORTED_FIRE_EVENT_TYPES.has(eventType);
}

/**
 * Estimate total (or range-scoped) fire consumed from a player's score snapshot timeline.
 * Returns undefined for challenge/unsupported events or when increments vary too widely.
 */
export function estimateFireFromPlayerRating(
    rating: readonly PlayerRatingSnapshot[],
    totalPt: number,
    eventType?: string,
    options?: PlayerFireEstimateOptions,
): FireConsumptionEstimate | undefined {
    const hasRange = options?.range != undefined;
    if (!canEstimateFireForEventType(eventType)) return undefined;
    if (!hasRange && (!Number.isFinite(totalPt) || totalPt <= 0)) return undefined;
    if (!rating || rating.length < 2) return undefined;

    let isPreNormalizedSorted = true;
    let prevTime = -Infinity;
    for (let i = 0; i < rating.length; i++) {
        const snap = rating[i];
        if (!Number.isFinite(snap.time) || snap.time < 1e12 || !Number.isFinite(snap.value) || snap.time <= prevTime) {
            isPreNormalizedSorted = false;
            break;
        }
        prevTime = snap.time;
    }

    let timeline: PlayerRatingSnapshot[];
    if (isPreNormalizedSorted) {
        timeline = rating as PlayerRatingSnapshot[];
    } else {
        const byTime = new Map<number, number>();
        for (const snap of rating) {
            if (!Number.isFinite(snap.time) || !Number.isFinite(snap.value)) continue;
            byTime.set(normalizeTs(snap.time), snap.value);
        }
        if (byTime.size < 2) return undefined;

        timeline = [...byTime.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([time, value]) => ({ time, value }));
    }

    const gaps: number[] = [];
    for (let i = 1; i < timeline.length; i++) {
        const gap = timeline[i].time - timeline[i - 1].time;
        if (gap > 0) gaps.push(gap);
    }
    if (gaps.length === 0) return undefined;

    gaps.sort((a, b) => a - b);
    const medianGap = percentile(gaps, 0.5);
    const maxSampleGap = medianGap > 0
        ? Math.min(Math.max(medianGap * 1.8, 120_000), 600_000)
        : 120_000;

    let begin = -Infinity;
    let end = Infinity;
    let targetPt = totalPt;
    if (hasRange) {
        begin = normalizeTs(options!.range!.begin);
        end = normalizeTs(options!.range!.end);
        if (!Number.isFinite(begin) || !Number.isFinite(end) || begin >= end) return undefined;

        const inRangeValid = timeline.filter(s => s.time >= begin && s.time < end && s.value >= 0);
        if (inRangeValid.length === 0) return undefined;

        const firstInRange = inRangeValid[0];
        const lastInRange = inRangeValid[inRangeValid.length - 1];
        if (options?.useBaselineZero) {
            targetPt = lastInRange.value;
        } else {
            let prevBeforeBegin: PlayerRatingSnapshot | undefined;
            for (let i = timeline.length - 1; i >= 0; i--) {
                if (timeline[i].time < begin) {
                    prevBeforeBegin = timeline[i];
                    break;
                }
            }
            const baseline = prevBeforeBegin && prevBeforeBegin.value >= 0
                ? prevBeforeBegin.value
                : firstInRange.value;
            targetPt = lastInRange.value - baseline;
        }
        if (!Number.isFinite(targetPt) || targetPt <= 0) return undefined;
    }

    const allDeltas: number[] = [];
    const rangeDeltas: number[] = [];
    for (let i = 1; i < timeline.length; i++) {
        const prev = timeline[i - 1];
        const curr = timeline[i];
        if (prev.value < 0 || curr.value < 0) continue;
        const gap = curr.time - prev.time;
        const delta = curr.value - prev.value;
        if (delta > 0 && gap > 0 && gap <= maxSampleGap) {
            allDeltas.push(delta);
            if (hasRange) {
                const mid = (prev.time + curr.time) / 2;
                if (mid >= begin && mid < end) {
                    rangeDeltas.push(delta);
                }
            }
        }
    }

    const avg = hasRange
        ? (rangeDeltas.length >= MIN_SAMPLE_COUNT
            ? computeStableAverageIncrement(rangeDeltas)
            : computeStableAverageIncrement(allDeltas))
        : computeStableAverageIncrement(allDeltas);
    if (!avg) return undefined;

    const deduction = options?.initialFireDeduction ?? (hasRange ? 0 : 12);
    const estimatedFire = Math.max(0, Math.round((targetPt / avg.averageIncrementPt) * 3 - deduction));
    return {
        estimatedFire,
        averageIncrementPt: Math.round(avg.averageIncrementPt),
        sampleCount: avg.sampleCount,
    };
}

/**
 * Extract a single player's snapshot timeline (preserving -1 for absent ticks) from EventTop points
 * and estimate fire consumed.
 */
export function estimateFireFromEventTopPoints(
    points: readonly EventTopScorePoint[],
    uid: number,
    totalPt: number,
    eventType?: string,
): FireConsumptionEstimate | undefined {
    if (!canEstimateFireForEventType(eventType) || !points || points.length === 0) {
        return undefined;
    }

    const byTime = new Map<number, number>();
    for (const p of points) {
        if (!Number.isFinite(p.time)) continue;
        const t = normalizeTs(p.time);
        if (!byTime.has(t)) byTime.set(t, -1);
        if (p.uid === uid && Number.isFinite(p.value)) {
            byTime.set(t, p.value);
        }
    }

    const rating: PlayerRatingSnapshot[] = [];
    for (const [time, value] of byTime) {
        rating.push({ time, value });
    }
    return estimateFireFromPlayerRating(rating, totalPt, eventType);
}

/**
 * Format the bottom tips text for ycx10 with optional T1 / T10 fire consumption.
 */
export function formatTop10FireTips(
    avgScore: number,
    t1?: FireConsumptionEstimate,
    t10?: FireConsumptionEstimate,
): string {
    const base = `当期顶配：${Math.round(avgScore)}`;
    if (!t1 && !t10) return base;
    const t1Text = t1 ? `约 ${t1.estimatedFire} 火` : '数据不足';
    const t10Text = t10 ? `约 ${t10.estimatedFire} 火` : '数据不足';
    return `${base}\n推测耗火：T1 ${t1Text} / T10 ${t10Text}`;
}
