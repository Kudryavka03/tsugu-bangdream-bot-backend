"""Resolve missing CN dates from the JP order while keeping server calendars separate."""
from __future__ import annotations

from collections import Counter

HOUR = 3600_000
DAY = 24 * HOUR
# Elapsed time from the actual opening, independent of CN day boundaries.
FORECAST_DELAY = DAY


def field(raw, name, server):
    values = raw.get(name)
    return values[server] if isinstance(values, list) and len(values) > server else None


def timestamp(raw, name, server):
    value = field(raw, name, server)
    if isinstance(value, (str, int)) and str(value).isdecimal() and int(value)>10**12:
        return int(value)
    return None


def window(raw, server=3):
    start,end = (timestamp(raw,k,server) for k in ('startAt','endAt'))
    return (start,end) if start and end and end>start else None


def provisional(records, confirmed, now):
    """Yield only imminent/live windows and a short post-event reconciliation window.

    confirmed maps event IDs to official CN (start,end) values. Compute the gap
    from local calendar dates, not elapsed JP milliseconds. Previously played
    out-of-order events must not be scheduled a second time.
    """
    jp = {eid:window(raw,0) for eid,raw in records.items() if 0<eid<1000}
    past = sorted((s,e,k) for k,(s,e) in confirmed.items() if s<=now and jp.get(k))
    if not past:
        return
    cn_start,cn_end,anchor = past[-1]
    jp_start,jp_end = jp[anchor]
    def typical(i):
        return Counter((p[i]+8*HOUR)%DAY for p in reversed(past[-6:])).most_common(1)[0][0]
    open_at,close_at = typical(0),typical(1)
    candidates = sorted((w[0],w[1],eid) for eid,w in jp.items()
                        if w and w[0]>jp_start and eid not in confirmed)
    jp_day = lambda t:(t+9*HOUR)//DAY
    for start,end,eid in candidates:
        if start>now:
            break
        cn_day = (cn_end+8*HOUR)//DAY
        gap = max(1,jp_day(start)-jp_day(jp_end))
        span = jp_day(end)-jp_day(start)
        raw = records[eid]
        cn_start = timestamp(raw,'startAt',3) or (cn_day+gap)*DAY-8*HOUR+open_at
        cn_end = timestamp(raw,'endAt',3) or (((cn_start+8*HOUR)//DAY+span)*DAY-8*HOUR+close_at)
        jp_end = end
        if cn_start>now+2*DAY:
            break
        if cn_start>=cn_end or cn_end<now-2*DAY:
            continue
        if any(s<cn_end and e>cn_start for s,e in confirmed.values()):
            continue
        yield eid,(cn_start,cn_end)


def prefer_current(events, now):
    return max((e for e in events if e['start']<=now<e['end']),
               key=lambda e:(not e.get('schedule_estimated'),e['start']),default=None)
