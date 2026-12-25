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

/** 活动详情的短时速。历史对比沿用主活动的窗口，只读取对比时刻之前的记录。 */
export function getCutoffShortSpeed(
    { cutoffs, tier }: { cutoffs: readonly CutoffSamplingPoint[]; tier: number },
    ts = 0,
    minutes?: number,
) {
    const minute = 60_000;
    const end = ts ? findExactCutoffIndex(cutoffs, ts) : cutoffs.length - 1;
    if (end <= 0) return null;
    const endTime = normalizeTs(cutoffs[end].time);
    const maxMinutes = 30;
    // 停涨时沿用最后一次涨分时选定的窗口，避免扩窗把已经移出的涨分重新算进来。
    // 窗口终点仍然是最新采样，整个最长窗口都同分时自然归零。
    let anchor = end;
    if (minutes == null) {
        if (endTime - normalizeTs(cutoffs[0].time) < 60 * minute) return null;
        const limit = findNearestCutoffIndex(cutoffs, endTime - maxMinutes * minute);
        while (anchor > limit && cutoffs[anchor - 1].ep === cutoffs[end].ep) anchor--;
        if (anchor === limit) minutes = maxMinutes;
    }
    const reference = minutes == null ? normalizeTs(cutoffs[anchor].time) : endTime;
    const lookback = (minutes ?? 60) * minute;
    const start = findNearestCutoffIndex(cutoffs, reference - lookback);
    if (Math.abs(reference - normalizeTs(cutoffs[start].time) - lookback) > 2 * minute) return null;

    // 相对采样时间分桶，避免整分边界的毫秒抖动把 5 分钟误算成 4 分钟。
    const relativeMinute = (time: number) => Math.round((time - reference) / minute);
    const riseMinutes = new Set<number>();
    const rises: number[] = [];
    for (let i = start + 1; i <= end; i++) {
        const time = normalizeTs(cutoffs[i].time);
        const prev = cutoffs[i - 1];
        // 断采和同分是两种情况，不能把半小时一次的采样当作单次跳分。
        if (time - normalizeTs(prev.time) > 5 * minute || cutoffs[i].ep < prev.ep) return null;
        if (cutoffs[i].ep > prev.ep) {
            riseMinutes.add(relativeMinute(time));
            rises.push(i);
        }
    }

    // 所有档位的常规窗口约覆盖 5 个涨分分钟。只有 T100 以内的主档线检测重新起速。
    const detectRestart = minutes == null && tier <= 100;
    minutes ??= Math.min(maxMinutes, Math.max(10, Math.ceil(60 * 5 / Math.max(1, riseMinutes.size))));
    let restartCount = 0;
    if (detectRestart) {
        const times = [...riseMinutes];
        for (let i = times.length - 1; i >= 0; i--) {
            const elapsed = times.at(-1) - times[i];
            if (elapsed >= minutes) break;
            const previous = i > 0 ? times[i - 1] : relativeMinute(normalizeTs(cutoffs[start].time));
            if (times[i] - previous < 10) continue;
            // 只看最近一次停涨。至少观察 5 分钟，前三次涨分相邻间隔均不超过 4 分钟。
            if (elapsed >= 5 && i + 2 < times.length &&
                times[i + 1] - times[i] <= 4 && times[i + 2] - times[i + 1] <= 4) {
                minutes = elapsed;
                restartCount = times.length - i;
            }
            break;
        }
    }
    const from = findNearestCutoffIndex(cutoffs, endTime - minutes * minute);
    if (Math.abs(endTime - normalizeTs(cutoffs[from].time) - minutes * minute) > 2 * minute) return null;
    const speed = computeCutoffSpeedByTime(cutoffs, ts, minutes * minute);
    if (!Number.isFinite(speed)) return null;
    const changes = rises.filter(i => i > from);
    const singleRiseAt = changes.length === 1 ? normalizeTs(cutoffs[changes[0]].time) : null;
    return { minutes, speed, singleRiseAt, restartCount };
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

export interface CutoffIntensityBadge {
    label: string;
    ratio: number | null;
    badgeText: string;
    bg: string;
    border: string;
    text: string;
    dot?: string;
}

export interface CutoffRhythmMetrics {
    count: number;
    latestEp: number;
    latestTime: number;
    speed1h: number | null;
    speed24h: number | null;
    speedAll: number | null;
    refSpeed: number;
    activeRate: number | null;
    peak1hSpeed: number | null;
    peak1hDeltaEp: number | null;
    peak1hTime: number | null;
    intensityRatio: number | null;
}

export function classifyCutoffIntensity(
    ratio: number | null | undefined,
    isEnded = false,
): CutoffIntensityBadge {
    if (isEnded) {
        return {
            label: '已收官',
            ratio: ratio ?? null,
            badgeText: '已收官',
            bg: '#f3f4f6',
            border: '#d1d5db',
            text: '#4b5563',
            dot: '#9ca3af',
        };
    }
    if (ratio == null || !Number.isFinite(ratio) || ratio < 0) {
        return {
            label: '采样积累中',
            ratio: null,
            badgeText: '采样积累中',
            bg: '#f3f4f6',
            border: '#e5e7eb',
            text: '#6b7280',
            dot: '#9ca3af',
        };
    }
    const rStr = `${ratio.toFixed(2)}x`;
    if (ratio < 0.45) {
        return {
            label: '低谷休整',
            ratio,
            badgeText: `低谷休整 ${rStr}`,
            bg: '#eff6ff',
            border: '#bfdbfe',
            text: '#1d4ed8',
            dot: '#3b82f6',
        };
    }
    if (ratio < 0.95) {
        return {
            label: '平稳巡航',
            ratio,
            badgeText: `平稳巡航 ${rStr}`,
            bg: '#e8f8ee',
            border: '#b7ebc6',
            text: '#15803d',
            dot: '#22c55e',
        };
    }
    if (ratio < 1.30) {
        return {
            label: '常态推进',
            ratio,
            badgeText: `常态推进 ${rStr}`,
            bg: '#ecfeff',
            border: '#a5f3fc',
            text: '#0e7490',
            dot: '#06b6d4',
        };
    }
    if (ratio < 1.75) {
        return {
            label: '升温加速',
            ratio,
            badgeText: `升温加速 ${rStr}`,
            bg: '#fff7ed',
            border: '#fed7aa',
            text: '#c2410c',
            dot: '#f97316',
        };
    }
    return {
        label: '激烈冲刺',
        ratio,
        badgeText: `激烈冲刺 ${rStr}`,
        bg: '#fff1f2',
        border: '#fecdd3',
        text: '#be123c',
        dot: '#f43f5e',
    };
}

/**
 * Compute single-tier longitudinal rhythm metrics:
 * - `peak1hSpeed` / `peak1hDeltaEp` / `peak1hTime`: highest 1-hour burst over [45m, 90m] windows
 * - `speedAll`: full-span mean speed (pt/h)
 * - `activeRate`: percentage (0..100) of adjacent sampling intervals with positive score change
 * - `speed1h`, `speed24h`, `refSpeed`, `intensityRatio`: current vs 24h/overall baseline speed
 */
export function computeCutoffRhythmMetrics(
    cutoffs: readonly CutoffSamplingPoint[] | undefined | null,
): CutoffRhythmMetrics {
    const empty: CutoffRhythmMetrics = {
        count: 0,
        latestEp: 0,
        latestTime: 0,
        speed1h: null,
        speed24h: null,
        speedAll: null,
        refSpeed: 0,
        activeRate: null,
        peak1hSpeed: null,
        peak1hDeltaEp: null,
        peak1hTime: null,
        intensityRatio: null,
    };
    if (!cutoffs || cutoffs.length === 0) {
        return empty;
    }

    const asc = cutoffs
        .filter(Boolean)
        .map((p) => ({ time: normalizeTs(p.time), ep: Number(p.ep ?? 0) }))
        .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.ep))
        .sort((a, b) => a.time - b.time);

    if (asc.length === 0) {
        return empty;
    }

    const first = asc[0];
    const last = asc[asc.length - 1];
    if (asc.length < 2) {
        return {
            ...empty,
            count: 1,
            latestEp: last.ep,
            latestTime: last.time,
        };
    }

    const spanMs = Math.max(0, last.time - first.time);
    const totalHours = spanMs / 3_600_000;
    const speedAll = totalHours > 0.01 ? Math.max(0, Math.round((last.ep - first.ep) / totalHours)) : null;

    let speed1h: number | null = null;
    {
        const refIdx = findNearestCutoffIndex(asc, last.time - 3_600_000);
        if (refIdx >= 0 && refIdx < asc.length - 1) {
            const dt = last.time - asc[refIdx].time;
            if (dt >= 45 * 60_000 && dt <= 90 * 60_000) {
                speed1h = Math.max(0, Math.round((last.ep - asc[refIdx].ep) / (dt / 3_600_000)));
            }
        }
        if (speed1h == null) {
            const fallback = computeCutoffSpeedByTime(asc);
            if (Number.isFinite(fallback) && fallback >= 0) {
                speed1h = fallback;
            }
        }
    }

    let speed24h: number | null = null;
    if (spanMs >= 3_600_000) {
        if (spanMs >= 20 * 3_600_000) {
            const ref24 = findNearestCutoffIndex(asc, last.time - 24 * 3_600_000);
            if (ref24 >= 0 && ref24 < asc.length - 1) {
                const dt24 = last.time - asc[ref24].time;
                if (dt24 >= 18 * 3_600_000 && dt24 <= 30 * 3_600_000) {
                    speed24h = Math.max(0, Math.round((last.ep - asc[ref24].ep) / (dt24 / 3_600_000)));
                }
            }
        }
        if (speed24h == null) {
            speed24h = speedAll;
        }
    }

    let riseCount = 0;
    for (let i = 1; i < asc.length; i++) {
        if (asc[i].ep > asc[i - 1].ep) {
            riseCount++;
        }
    }
    const activeRate = (riseCount / (asc.length - 1)) * 100;

    let peak1hSpeed: number | null = null;
    let peak1hDeltaEp: number | null = null;
    let peak1hTime: number | null = null;
    {
        let bestSpeed = -1;
        let bestDelta = 0;
        let bestTime = 0;
        for (let i = 1; i < asc.length; i++) {
            const refIdx = findNearestCutoffIndex(asc, asc[i].time - 3_600_000);
            if (refIdx < 0 || refIdx >= i) continue;
            const dt = asc[i].time - asc[refIdx].time;
            if (dt < 45 * 60_000 || dt > 90 * 60_000) continue;
            const delta = asc[i].ep - asc[refIdx].ep;
            if (delta <= 0) continue;
            const spd = Math.round(delta / (dt / 3_600_000));
            if (spd > bestSpeed || (spd === bestSpeed && delta > bestDelta)) {
                bestSpeed = spd;
                bestDelta = delta;
                bestTime = asc[i].time;
            }
        }
        if (bestSpeed > 0) {
            peak1hSpeed = bestSpeed;
            peak1hDeltaEp = bestDelta;
            peak1hTime = bestTime;
        } else if (spanMs >= 45 * 60_000) {
            const hourly = sampleCutoffHourlySpeed(asc);
            for (const pt of hourly) {
                if (pt.speed > bestSpeed) {
                    bestSpeed = pt.speed;
                    bestTime = pt.time;
                }
            }
            if (bestSpeed > 0) {
                peak1hSpeed = bestSpeed;
                peak1hTime = bestTime;
            }
        }
    }

    const baseForRatio = speed24h != null && speed24h > 0 ? speed24h : speedAll;
    const intensityRatio =
        speed1h != null && baseForRatio != null && baseForRatio > 0 ? speed1h / baseForRatio : null;

    const refSpeed =
        (speed1h != null && speed1h > 0 ? speed1h : null) ??
        (speed24h != null && speed24h > 0 ? speed24h : null) ??
        (speedAll != null && speedAll > 0 ? speedAll : 0);

    return {
        count: asc.length,
        latestEp: last.ep,
        latestTime: last.time,
        speed1h,
        speed24h,
        speedAll,
        refSpeed,
        activeRate,
        peak1hSpeed,
        peak1hDeltaEp,
        peak1hTime,
        intensityRatio,
    };
}

export function formatCompactWan(value: number, roundInteger = false): string {
    if (!Number.isFinite(value)) return '-';
    const abs = Math.abs(value);
    if (abs >= 10_000) {
        const wan = abs / 10_000;
        if (roundInteger || wan >= 1000) {
            return `${Math.round(wan)}w`;
        }
        return `${wan.toFixed(1).replace(/\.0$/, '')}w`;
    }
    return Math.round(abs).toLocaleString('en-US');
}

export function formatCompactSpeedPerHour(speed: number | null | undefined, roundWan = false): string {
    if (speed == null || !Number.isFinite(speed) || speed < 0) return '-';
    if (speed === 0) return '0/h';
    if (speed >= 10_000) {
        const wan = speed / 10_000;
        if (roundWan || wan >= 100) {
            return `${Math.round(wan)}w/h`;
        }
        return `${wan.toFixed(1).replace(/\.0$/, '')}w/h`;
    }
    return `${Math.round(speed).toLocaleString('en-US')}/h`;
}

export function formatActiveRate(rate: number | null | undefined, roundInteger = false): string {
    if (rate == null || !Number.isFinite(rate) || rate < 0) return '-';
    const clamped = Math.min(100, Math.max(0, rate));
    if (roundInteger || clamped >= 99.95) {
        return `${Math.round(clamped)}%`;
    }
    return `${clamped.toFixed(1).replace(/\.0$/, '')}%`;
}

export function formatGapHours(hours: number | null | undefined): string {
    if (hours == null || !Number.isFinite(hours) || hours <= 0) return '';
    if (hours >= 999) return '>999h';
    if (hours < 0.1) return '<0.1h';
    return `${hours.toFixed(1).replace(/\.0$/, '')}h`;
}
