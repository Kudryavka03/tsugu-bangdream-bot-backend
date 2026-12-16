"""Produce an atomic CN forecast board from a single completed forecast run."""
from __future__ import annotations

from datetime import datetime
import json
import logging
from pathlib import Path

from collect import write_file
from schedule_cn import FORECAST_DELAY

OUTPUT = Path(__file__).resolve().parent / 'outputs'
TIERS = (20, 50, 100, 500, 1000, 1500, 2000)
MAX_AGE_MS = 75 * 60_000
STEP = 30 * 60_000


def _positive(x):
    return type(x) is int and 0 < x < 2**53


def _key(server, eid):
    return _positive(server) and server == 3 and _positive(eid)


def _check(ok, message):
    if not ok:
        raise ValueError(message)


def _same_time(value, ms):
    # forecast.json stores ISO strings rounded down to seconds. The curves
    # identify the exact run in milliseconds, even for runs in the same second.
    if type(value) is int:
        return value == ms
    t = datetime.fromisoformat(value.replace('Z', '+00:00'))
    return t.utcoffset() is not None and int(t.timestamp()) == ms // 1000


def _matches(row, server, eid):
    return (_key(row.get('server'), row.get('eventId')) and row['server'] == server
            and row['eventId'] == eid and row.get('id', eid) == eid)


def is_active(start, end, at, now):
    return (all(_positive(v) for v in (start,end,at,now))
            and start + FORECAST_DELAY <= at <= now < end and now-at <= MAX_AGE_MS)


def _read(path):
    value = json.loads(path.read_bytes())
    _check(isinstance(value, dict), f'Unexpected JSON shape in {path.name}')
    return value


def _history(folder, event, at, rows):
    """Prefer actual issues, using strictly truncated replays to fill missing slots."""
    slots = {tier:{} for tier in rows}
    def slot(t):
        return (t-event['start'])//STEP
    first = event['start'] + FORECAST_DELAY
    if at >= first + STEP:
        try:
            import replay_history
            replay = replay_history.generate(event,at,server=3)
            for tier,points in replay.items():
                if tier in slots:
                    for p in points:
                        if first<=p['time']<at and _positive(p['ep']):
                            slots[tier][slot(p['time'])] = dict(time=p['time'],ep=p['ep'],replay=True)
        except Exception:
            # A missing archive or a newer model must not invalidate a published live result.
            logging.getLogger('tsugu.forecast').exception('Could not reconstruct forecast history')
    for path in sorted((folder/'snapshots').glob('*.json')):
        if not path.stem.isdecimal() or len(path.stem)>16:
            continue
        issued = int(path.stem)
        if not first <= issued < at:
            continue
        try:
            raw = _read(path)
            if not (_matches(raw,3,event['id']) and raw.get('kind')=='live'
                    and raw['issued_ms']==issued and _same_time(raw['asOf'],issued)
                    and _same_time(raw['endAt'],event['end'])):
                continue
            for row in raw['forecasts']:
                tier,ep = row.get('tier'), row.get('prediction')
                if type(tier) is int and tier in slots and _positive(ep):
                    slots[tier][slot(issued)] = {'time':issued,'ep':ep}
        except (OSError,ValueError,TypeError,AttributeError,KeyError,OverflowError):
            # A single damaged or in-flight journal file cannot block a new forecast.
            continue
    for tier,row in rows.items():
        slots[tier][slot(at)] = {'time':at,'ep':row['prediction']}
    return {t:[s[k] for k in sorted(s)] for t,s in slots.items()}


def _points(points, start, end, *, rising=False):
    if not isinstance(points,list) or not points:
        return False
    previous = start-1
    last = 0
    for p in points:
        if not (isinstance(p,dict) and _positive(p.get('time')) and _positive(p.get('ep'))
                and previous < p['time'] <= end and (not rising or p['ep'] >= last)):
            return False
        previous,last = p['time'],p['ep']
    return True


def _tier_row(folder,event,row,at,history):
    tier = row['tier']
    raw = _read(folder/f'ycx{tier}-3.json')
    _check(raw.get('result') is True and _matches(raw,3,event['id'])
           and _positive(raw.get('tier')) and raw['tier']==tier and raw['asOf']==at
           and raw['endAt']==event['end'] and raw['prediction']==row['prediction'],
           f'T{tier}: mixed forecast keys, run times or closing scores')
    points,n,until = raw['cutoffs'],raw['observedCount'],raw['observedUntil']
    _check(_positive(n) and _positive(until) and isinstance(points,list) and n<len(points)
           and until<=at and _same_time(row['observed_at'],until)
           and _points(points,event['start'],event['end'])
           and points[n-1]['time']==until and points[n-1]['ep']==row['current_pt'],
           f'T{tier}: invalid observation boundary')
    # Preserve the first observation and the final reading in each 5-minute bin.
    buckets = {p['time']//300_000:p for p in points[:n]}
    actual = list(buckets.values())
    if actual[0]['time'] != points[0]['time']:
        actual.insert(0,points[0])
    for prev,p in zip(points[n-1:],points[n:]):
        _check(p['time']==min(event['end'],prev['time']+STEP) and p['ep']>=prev['ep'],
               f'T{tier}: invalid forecast cadence or decreasing projection')
    return dict(tier=tier,current=row['current_pt'],observedUntil=until,
                prediction=row['prediction'],low=row['low'],high=row['high'],
                speed1h=row.get('speed_1h'),source=row['source'],actual=actual,
                cutoffs=[p for p in points[n:] if p['time']>at],history=history)


def _valid(board,server,eid):
    if not (isinstance(board,dict) and _matches(board,server,eid)
            and board.get('id')==eid and board.get('result') is True):
        return False
    start,end,at = board['startAt'],board['endAt'],board['asOf']
    if not is_active(start,end,at,at):
        return False
    tiers = board['tiers']
    if not isinstance(tiers,list) or not tiers:
        return False
    present = [r['tier'] for r in tiers]
    if (present != [t for t in TIERS if t in present] or
            board['unavailable'] != [t for t in TIERS if t not in present]):
        return False
    for r in tiers:
        until,ep,pred = r['observedUntil'],r['current'],r['prediction']
        if not (all(_positive(v) for v in (r['tier'],until,ep,pred,r['low'],r['high']))
                and (r['speed1h'] is None or type(r['speed1h']) is int)
                and isinstance(r['source'],str) and isinstance(board['name'],str)
                and isinstance(board['mode'],str) and start<=until<=at
                and r['low']<=pred<=r['high'] and ep<=pred
                and _points(r['actual'],start,until)
                and r['actual'][-1]=={'time':until,'ep':ep}
                and _points(r['cutoffs'],at+1,end,rising=True)
                and r['cutoffs'][0]['ep']>=ep and r['cutoffs'][-1]=={'time':end,'ep':pred}
                and _points(r['history'],start+FORECAST_DELAY,at) and r['history'][-1]=={'time':at,'ep':pred}):
            return False
    return True


def build(event,now_ms,server=3,*,publish=True,min_asof=0):
    """Publish only after all advertised files for this event validate together."""
    if not _key(server,event.get('id')) or event.get('server',server)!=server:
        raise ValueError('Unsupported server or event ID')
    eid = event['id']
    folder = OUTPUT / str(eid)
    try:
        summary = _read(folder/'forecast.json')
        _check(_matches(summary,server,eid) and _same_time(summary['endAt'],event['end'])
               and summary['mode']==event['type'], 'Wrong server, event or schedule')
        rows = {}
        for row in summary['forecasts']:
            tier = row['tier']
            if tier in TIERS:
                _check(_positive(tier) and tier not in rows, 'Duplicate or invalid tier')
                rows[tier] = row
        _check(rows,'No supported forecast available')
        first = next(iter(rows))
        at = _read(folder/f'ycx{first}-3.json')['asOf']
        _check(is_active(event['start'],event['end'],at,now_ms) and _same_time(summary['asOf'],at),
               'Stale, mismatched or inactive forecast')
        _check(at >= min_asof, 'Snapshot predates this update')
        history = _history(folder,event,at,rows)
        result = dict(result=True,server=server,id=eid,eventId=eid,name=event['name'],
                      startAt=event['start'],endAt=event['end'],mode=event['type'],asOf=at,
                      tiers=[_tier_row(folder,event,rows[t],at,history[t]) for t in TIERS if t in rows],
                      unavailable=[t for t in TIERS if t not in rows])
        _check(_valid(result,server,eid),'Invalid forecast board')
    except (KeyError,TypeError,AttributeError,IndexError,OverflowError) as exc:
        raise ValueError('Malformed forecast data') from exc
    if publish:
        path = OUTPUT/'service'/str(server)/f'{eid}.json'
        write_file(path,json.dumps(result,ensure_ascii=False,allow_nan=False,separators=(',',':')).encode())
    return result


def load(server,event_id):
    if not _key(server,event_id):
        return None
    try:
        obj = _read(OUTPUT/'service'/str(server)/f'{event_id}.json')
        # Older persisted boards may have valid current scores plus first-day estimates.
        first = obj['startAt'] + FORECAST_DELAY
        for row in obj['tiers']:
            row['history'] = [p for p in row['history'] if p['time'] >= first]
        return obj if _valid(obj,server,event_id) else None
    except (OSError,ValueError,TypeError,AttributeError,KeyError,IndexError,OverflowError):
        return None


def tsugu(board,tier,now_ms):
    """The bot owns the actual line. Supply projections and endpoint history only."""
    if not isinstance(board,dict) or type(tier) is not int or tier not in TIERS:
        return None
    try:
        eid = board['eventId']
        if not (is_active(board['startAt'],board['endAt'],board['asOf'],now_ms)
                and _valid(board,3,eid)):
            return None
        for row in board['tiers']:
            if row['tier']==tier:
                return dict(result=True,server=3,id=eid,eventId=eid,tier=tier,startAt=board['startAt'],
                            asOf=board['asOf'],observedUntil=row['observedUntil'],endAt=board['endAt'],
                            prediction=row['prediction'],low=row['low'],high=row['high'],
                            cutoffs=row['cutoffs'],history=row['history'])
    except (KeyError,TypeError,AttributeError,IndexError,OverflowError):
        return None
    return None
