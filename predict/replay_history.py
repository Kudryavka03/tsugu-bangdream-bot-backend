"""Reconstruct half-hour closing predictions, without writing live snapshots."""
from __future__ import annotations

import joblib
import numpy as np
from threadpoolctl import threadpool_limits

import collect
import demand
import features
import forecast
import model
import schedule_cn
import series_data as sd


def generate(event: dict, asof: int, server: int = 3) -> dict[int, list[dict]]:
    """Use only observations available by each checkpoint, never the final score.

    Returned values are estimates with the current model, not recorded forecasts.
    All trained tiers participate in rank reconciliation at each checkpoint.
    """
    from board import STEP, TIERS

    if type(server) is not int or server != 3 or event.get('server', 3) != server:
        return {}
    first = event['start'] + schedule_cn.FORECAST_DELAY
    last = min(asof, event['end'] - 1, collect.now_ms())
    if first > last:
        return {}
    bundle = joblib.load(model.MODEL)
    forecast.validate(bundle, event, first)
    catalog = collect.events()
    observations, _ = sd.assemble(event, last)
    series = sd.series(observations)
    result = {tier: [] for tier in TIERS}
    if not any(tier in series for tier in TIERS):
        return result

    rows, keys, ranks = [], [], []
    for at in range(first, last + 1, STEP):
        # Slice views of the same arrays, so peers and aggregate fields cannot
        # see later data even if a new feature forgets to filter by timestamp.
        visible = {}
        for tier, (times, scores) in series.items():
            stop = times.searchsorted(at, side='right')
            if stop:
                visible[tier] = times[:stop], scores[:stop]
        if not visible:
            continue
        common = features.shared(event, catalog, visible, at)
        signals = demand.context(event, visible, at, bundle.get('history', []))
        for tier in collect.TIERS:
            if tier not in visible or not bundle['tier_counts'].get(tier):
                continue
            if tier == 1500 and event['start'] < collect.FIRST_T1500:
                continue
            row = features.snapshot(event, visible, tier, at, common, signals)
            if row:
                rows.append(row)
                keys.append((event['id'], at))
                ranks.append(tier)
    if rows:
        x = features.matrix(rows, bundle['columns'])
        with threadpool_limits(limits=2):
            closing = model.forecast(bundle, x, keys=keys)[:, 0]
        for (_, at), tier, ep in zip(keys, ranks, closing):
            if tier in result and np.isfinite(ep) and ep > 0:
                result[tier].append(dict(time=at, ep=round(float(ep)), replay=True))
    return result
