"""Add Tsugu's forecast endpoint to bangdream-predict's existing FastAPI app."""
from time import time_ns

from fastapi import Query, Request
from fastapi.responses import JSONResponse

from data import raw
from data.constants import step_length
from service.app import app


TIERS = {20, 50, 100, 500, 1000, 1500, 2000}
MIN_ELAPSED = 24 * 60 * 60_000
MAX_AGE = 75 * 60_000
NO_STORE = {'Cache-Control': 'no-store'}


def unavailable(status: int) -> JSONResponse:
    return JSONResponse({'result': False}, status_code=status, headers=NO_STORE)


@app.get('/api/predict')
def tsugu_predict(request: Request, server: int, tier: int, event_id: int = Query(alias='id')):
    if any(len(request.query_params.getlist(k)) != 1 for k in ('server', 'id', 'tier')):
        return unavailable(400)
    if server != 3 or tier not in TIERS:
        return unavailable(404)

    # Tsugu uses the published schedule, not the model's adjusted play window.
    try:
        event = raw.get_event_data().get(str(event_id))
    except (OSError, ValueError):  # The startup refresh may still be writing the first snapshot.
        return unavailable(503)
    if not event:
        return unavailable(404)
    try:
        start = int(event['startAt'][server])
        end = int(event['endAt'][server])
    except (KeyError, IndexError, TypeError, ValueError):
        return unavailable(404)
    now = time_ns() // 1_000_000
    if start <= 0 or not start + MIN_ELAPSED <= now < end:
        return unavailable(404)

    payload = request.app.state.forecasts.get_predictions(event_id, server, tier)
    latest = payload and payload.get('latest_slice')
    if not latest or not latest.get('prefix_curve'):
        return unavailable(404)

    now = time_ns() // 1_000_000
    issued = latest['issued_at_ms']
    anchor = latest['anchor_at_ms']
    prediction = latest['total_sum_hat']
    if not start + MIN_ELAPSED <= issued <= now < end:
        return unavailable(503)
    if not start <= anchor <= issued or now - anchor > MAX_AGE:
        return unavailable(503)

    # The model grid can finish at 23:00:00 instead of the published 22:59:59.
    # Clip already elapsed steps and copy the endpoint without modifying upstream data.
    future = [p for p in latest['prefix_curve'] if p['time'] > issued]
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
