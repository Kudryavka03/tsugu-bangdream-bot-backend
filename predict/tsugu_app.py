"""Add Tsugu's scheduled CN forecasts to bangdream-predict's FastAPI app."""
import logging
import os
from asyncio import to_thread
from contextlib import asynccontextmanager
from pathlib import Path
from threading import Lock
from time import monotonic, time_ns
from typing import NamedTuple

from fastapi import Query, Request
from fastapi.responses import JSONResponse

from data import raw
from data.constants import is_supported_tier, step_length
from data.curve_history import read_observations
from model.conditional_curve import DEFAULT_MODEL_PATH
from service.app import app, lifespan as native_lifespan
from service.conditional_forecasts import ConditionalForecasts, latest_slice


logger = logging.getLogger(__name__)
MIN_ELAPSED = 24 * 60 * 60_000
MAX_AGE = 75 * 60_000
FORECAST_TTL = 30 * 60_000
NO_STORE = {'Cache-Control': 'no-store'}


class _IssueKey(NamedTuple):
    event_id: int
    start: int
    end: int

    def eligible(self, now: int) -> bool:
        return self.start > 0 and self.start + MIN_ELAPSED <= now < self.end


def _published_window(event_id: int):
    # Tsugu uses the published CN schedule, not the model's adjusted play window.
    event = raw.get_event_data().get(str(event_id))
    if not event:
        return None
    try:
        return _IssueKey(event_id, int(event['startAt'][3]), int(event['endAt'][3]))
    except (KeyError, IndexError, TypeError, ValueError):
        return None


def _valid_times(result, start: int, end: int, now: int) -> bool:
    issued = result['issued_at_ms']
    anchor = result['anchor_at_ms']
    return (start + MIN_ELAPSED <= issued <= now < end
            and start <= anchor <= issued and now - anchor <= MAX_AGE)


class ScheduledForecasts(ConditionalForecasts):
    """Run downloads and inference in the native updater thread, never in /api/predict."""

    def __init__(self, model_path, *, cache_root='service/cache_data'):
        super().__init__(model_path, cache_root=cache_root, update_interval=FORECAST_TTL // 1000)
        self._cache: dict[_IssueKey, dict[int, dict]] = {}
        self._cache_lock = Lock()

    def cached(self, key: _IssueKey, tier: int):
        with self._cache_lock:
            return self._cache.get(key, {}).get(tier)

    def _periodic(self):
        # ConditionalForecasts.start() starts exactly one worker. Run immediately,
        # then count from the start of each round, skipping any missed ticks.
        while not self.stop_event.is_set():
            started = monotonic()
            try:
                self._refresh_active()
            except Exception:
                logger.exception('Could not refresh the CN event calendar')
            elapsed = monotonic() - started
            self.stop_event.wait(self.interval - elapsed % self.interval)

    def _refresh_active(self):
        raw._cache_metadata(force=True)
        now = time_ns() // 1_000_000
        active = raw.get_active_events(3, current_time_ms=now)
        with self._cache_lock:
            self._cache = {k: v for k, v in self._cache.items() if k.event_id in active and now < k.end}
        for event_id in active:
            if self.stop_event.is_set():
                break
            try:
                self._refresh_event(event_id)
            except Exception:
                logger.exception('Could not refresh CN forecasts for event %s', event_id)

    def _refresh_event(self, event_id: int):
        key = _published_window(event_id)
        if not key:
            return
        with self._event_lock(event_id):
            # The native cooldown starts at download *completion*. A fixed-rate
            # tick must still fetch new data even if the last download was slow.
            self.last_fetch.pop(event_id, None)
            self._refresh_cutoffs(event_id, active=True)
            now = time_ns() // 1_000_000
            if self.stop_event.is_set() or not key.eligible(now):
                return
            event = self.predictor.calendar(event_id)
            start = event['start_at']
            if not start + MIN_ELAPSED <= now < event['end_at']:
                return
            if event['grid_ms'][-1] not in (key.end, key.end + 1000):
                raise ValueError('Forecast grid does not match the published end time')
            series = read_observations(raw.config.raw_dir, event, require_complete=False)
            last_issue = min((now - start) // step_length, len(event['grid_ms']) - 2)
            history = self._history(event, series, last_issue)
            result = self.predictor.predict_at(event, series, now)

        if result is None or not any(result['anchor_mask']) or len(result['pred_cutoff']) == 0:
            return
        if len(result['pred_cutoff']) != len(event['grid_ms']) - result['t0'] - 1:
            raise ValueError('Forecast does not cover the remaining event grid')
        if not _valid_times(result, key.start, key.end, time_ns() // 1_000_000):
            return
        # Build the complete batch before swapping it in. Readers never take the
        # event lock or wait on downloads, history reconstruction or inference.
        batch = {}
        for column, tier in enumerate(event['ranks'].tolist()):
            latest = latest_slice(result, event, column)
            if latest is not None:
                batch[tier] = dict(event_id=event_id, server=3, tier=tier,
                                   history=history.get(str(tier), []), latest_slice=latest)
        if batch and not self.stop_event.is_set():
            with self._cache_lock:
                self._cache[key] = batch
            logger.info('Published CN event %s: %s tiers, asOf=%s', event_id, len(batch), now)


@asynccontextmanager
async def _lifespan(application):
    model_path = Path(os.environ.get('MODEL_PATH') or DEFAULT_MODEL_PATH)
    if model_path.suffix != '.npz':
        async with native_lifespan(application) as state:
            yield state
        return

    forecasts = ScheduledForecasts(model_path)
    application.state.forecasts = forecasts
    forecasts.start()
    try:
        yield
    finally:
        forecasts.stop()
        await to_thread(forecasts.thread.join, timeout=5)


app.router.lifespan_context = _lifespan


def unavailable(status: int) -> JSONResponse:
    return JSONResponse({'result': False}, status_code=status, headers=NO_STORE)


@app.get('/api/predict')
def tsugu_predict(request: Request, server: int, tier: int, event_id: int = Query(alias='id')):
    if any(len(request.query_params.getlist(k)) != 1 for k in ('server', 'id', 'tier')):
        return unavailable(400)
    if server != 3 or not is_supported_tier(server, event_id, tier):
        return unavailable(404)

    try:
        key = _published_window(event_id)
    except (OSError, ValueError):  # The startup refresh may still be writing the first snapshot.
        return unavailable(503)
    now = time_ns() // 1_000_000
    if not key or not key.eligible(now):
        return unavailable(404)

    forecasts = request.app.state.forecasts
    if isinstance(forecasts, ScheduledForecasts):
        payload = forecasts.cached(key, tier)
    else:  # Legacy models retain their native API.
        try:
            payload = forecasts.get_predictions(event_id, server, tier)
        except (OSError, ValueError):
            return unavailable(503)
    latest = payload and payload.get('latest_slice')
    if not latest or not latest.get('prefix_curve'):
        return unavailable(404)

    now = time_ns() // 1_000_000
    start, end = key.start, key.end
    issued = latest['issued_at_ms']
    anchor = latest['anchor_at_ms']
    prediction = latest['total_sum_hat']
    if not _valid_times(latest, start, end, now):
        return unavailable(503)
    if isinstance(forecasts, ScheduledForecasts) and now - issued >= FORECAST_TTL:
        return unavailable(503)

    # The model grid can finish at 23:00:00 instead of the published 22:59:59.
    # Clip already elapsed steps and copy the endpoint without modifying upstream data.
    future = [p for p in latest['prefix_curve'] if p['time'] > now]
    if not future or future[-1]['time'] not in (end, end + 1000) or future[-1]['ep'] != prediction:
        return unavailable(503)
    future[-1] = {'time': end, 'ep': prediction}

    # Keep one estimate per half hour. The current live issue supersedes its replay.
    slot = issued - (issued - start) % step_length
    history = [dict(p, replay=True) for p in payload['history'] if p['time'] < slot]
    history.append({'time': issued, 'ep': prediction})
    return JSONResponse({
        'result': True, 'server': payload['server'], 'tier': payload['tier'],
        'id': payload['event_id'], 'eventId': payload['event_id'],
        'startAt': start, 'endAt': end, 'asOf': issued, 'observedUntil': anchor,
        'prediction': prediction, 'cutoffs': future, 'history': history,
    }, headers=NO_STORE)
