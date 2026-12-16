"""Causal live PT features. Times are Unix milliseconds, speeds are PT/hour.

Each input pair contains sorted, cleaned observation times and cumulative PT.
The arrays may include the rest of the event during replay. All lookups start
from a prefix ending no later than the prediction timestamp.
"""
from __future__ import annotations

from math import log, nan

import numpy as np

Series = dict[int, tuple[np.ndarray, np.ndarray]]
MINUTE = 60_000
HOUR = 60 * MINUTE
_WINDOWS = (("5m", 5), ("15m", 15), ("30m", 30), ("1h", 60), ("3h", 180),
            ("6h", 360), ("12h", 720), ("24h", 1440))
# Extra endpoints for adjacent windows and yesterday's matching clock slots.
_LAGS = tuple(sorted({m for _, m in _WINDOWS} | {120, 1260, 1500, 1620, 2880}))
_OFFSETS = np.asarray(_LAGS, dtype=np.int64) * MINUTE


def _ratio(a: float, b: float) -> float:
    return a / b if b > 0 else nan


def _speed(a: tuple[int, float], b: tuple[int, float]) -> float:
    delta = b[0] - a[0]
    if delta <= 0 or b[1] < a[1]:
        return nan
    return (b[1] - a[1]) * HOUR / delta


def _anchors(times: np.ndarray, scores: np.ndarray) -> dict[int, tuple[int, float]]:
    """Find actual observations near each lag without filling short gaps.

    A 30-minute feed can supply a 30-minute speed but never a 5-minute
    speed. Allow jitter and compute with the actual elapsed time.
    """
    now = int(times[-1])
    targets = now - _OFFSETS
    indices = times.searchsorted(targets, side="left")
    anchors = {0: (now, float(scores[-1]))}
    for minutes, target, pos in zip(_LAGS, targets.tolist(), indices.tolist()):
        if pos and target - int(times[pos - 1]) <= int(times[pos]) - target:
            pos -= 1
        t = int(times[pos])
        tolerance = min(20 * MINUTE, minutes * MINUTE // 4)
        anchors[minutes] = (t, float(scores[pos]) if abs(t - target) <= tolerance else nan)
    return anchors


def _activity(times: np.ndarray, scores: np.ndarray) -> dict[str, float]:
    """Separate observed stalls from gaps in collection, even for early ranks."""
    out = dict.fromkeys(("pace_cadence_min", "pace_gap_max_6h_min", "pace_flat_6h_min",
                         "pace_rising_fraction_1h", "pace_biggest_jump_share_1h"), nan)
    now = int(times[-1])
    # Bound the scan to recent observations even for a month-long replay.
    left = max(0, int(times.searchsorted(now - 6 * HOUR, side="right")) - 1)
    if left >= len(times) - 1:
        return out
    t = times[left:]
    dt = np.diff(t)
    dp = np.diff(scores[left:].astype(np.float64, copy=False))
    out["pace_cadence_min"] = float(np.median(dt[-15:])) / MINUTE
    out["pace_gap_max_6h_min"] = float(dt.max()) / MINUTE
    # A missing block cannot certify a plateau. Break on a material gap
    # relative to the feed's cadence, with 45 minutes as the upper limit.
    max_gap = min(45, max(5, 1.75 * out["pace_cadence_min"])) * MINUTE
    breaks = np.flatnonzero((dp != 0) | (dt > max_gap))
    anchor = int(breaks[-1]) + 1 if breaks.size else 0
    out["pace_flat_6h_min"] = min(360.0, (now - int(t[anchor])) / MINUTE)
    # Require enough observations for a high-frequency burst statistic.
    jumps = dp[(t[:-1] >= now - HOUR - MINUTE // 2) & (dt <= 5 * MINUTE)]
    if len(jumps) >= 10:
        out["pace_rising_fraction_1h"] = float(np.count_nonzero(jumps > 0)) / len(jumps)
        out["pace_biggest_jump_share_1h"] = _ratio(float(jumps.max()), float(jumps.sum()))
    return out


def _competition(series: Series, tier: int, start: int, now: int, pt: float,
                 speed3: float, mean: float) -> dict[str, float]:
    """Compare ranks at the target tier's latest sample, never a later one."""
    peers = {}
    seen_1500 = tier == 1500
    for rank, (times, scores) in series.items():
        if rank == tier or rank <= 0:
            continue
        index = int(times.searchsorted(now, side="right")) - 1
        if index < 0:
            continue
        t = int(times[index])
        if t < start:
            continue
        if rank == 1500:
            seen_1500 = True
        if now - t <= 45 * MINUTE and scores[index] > 0:
            peers[rank] = (t, float(scores[index]))
    out = {"pace_t1500_seen": float(seen_1500)}
    upper = max((r for r in peers if tier / 4 <= r < tier), default=None)
    lower = min((r for r in peers if tier < r <= tier * 4), default=None)
    for side, rank in (("upper", upper), ("lower", lower)):
        key = "pace_" + side
        out[key + "_rank_ratio"] = out[key + "_pt_ratio"] = nan
        out[key + "_elasticity"] = out[key + "_pressure_3h"] = nan
        if rank is None or pt <= 0:
            continue
        t, score = peers[rank]
        out[key + "_rank_ratio"] = rank / tier
        out[key + "_pt_ratio"] = score / pt
        out[key + "_elasticity"] = log(score / pt) / log(tier / rank)
        times, scores = series[rank]
        i = int(times.searchsorted(t - 3 * HOUR, side="right")) - 1
        if i >= 0 and int(times[i]) >= start and t - int(times[i]) <= 3 * HOUR + 35 * MINUTE:
            peer_speed = _speed((int(times[i]), float(scores[i])), (t, score))
            # Compare growth relative to each rank's current score.
            out[key + "_pressure_3h"] = _ratio(peer_speed * pt / score - speed3, mean)
    peers[tier] = (now, pt)
    for a, b in ((500, 1000), (1000, 1500)):
        out[f"pace_gap_{a}_{b}"] = (
            _ratio(peers[a][1] - peers[b][1], peers[b][1]) if a in peers and b in peers else nan
        )
    return out


def features(series: Series, tier: int, start: int, end: int, asof: int) -> dict[str, float]:
    """Return an empty mapping if the requested tier has no in-event observation.

    Window speeds use the last observed point as their common endpoint.
    age_min reports its delay. Remaining time and progress use the requested
    forecast time, clipped to the event end. Unsupported windows return NaN.
    """
    if tier not in series or tier <= 0 or end <= start or asof < start:
        return {}
    cutoff = min(int(asof), int(end))
    times, scores = series[tier]
    left = int(times.searchsorted(start))
    right = int(times.searchsorted(cutoff, side="right"))
    if left >= right:
        return {}
    times, scores = times[left:right], scores[left:right]
    anchors = _anchors(times, scores)
    now, pt = anchors[0]
    mean = _ratio(pt * HOUR, now - start)
    out = {
        "pt": pt, "age_min": (cutoff - now) / MINUTE,
        "elapsed_h": (cutoff - start) / HOUR, "remaining_h": (end - cutoff) / HOUR,
        "progress": (cutoff - start) / (end - start), "mean_speed": mean,
        "pace_observed_h": (now - int(times[0])) / HOUR,
    }
    for name, minutes in _WINDOWS:
        speed = _speed(anchors[minutes], anchors[0])
        out["speed_" + name] = speed
        out["speed_ratio_" + name] = _ratio(speed, mean)
        if 2 * minutes in anchors:
            previous = _speed(anchors[2 * minutes], anchors[minutes])
            out["accel_" + name] = _ratio(speed - previous, mean)

    for name, m in (("1h", 60), ("3h", 180)):
        yesterday = _speed(anchors[1440 + m], anchors[1440])
        out["pace_yesterday_" + name] = _ratio(yesterday, mean)
        out["pace_day_change_" + name] = _ratio(out["speed_" + name] - yesterday, mean)
    # Historical analogue of the upcoming three hours, already observed.
    out["pace_next_3h_yesterday"] = _ratio(_speed(anchors[1440], anchors[1260]), mean)
    out["pace_surge_15m"] = _ratio(out["speed_15m"], out["speed_3h"])
    out["pace_surge_1h"] = _ratio(out["speed_1h"], out["speed_6h"])
    out["pace_last_hour_gain_fraction"] = _ratio(out["speed_1h"], pt)
    out.update(_activity(times, scores))
    out.update(_competition(series, tier, start, now, pt, out["speed_3h"], mean))
    return out
