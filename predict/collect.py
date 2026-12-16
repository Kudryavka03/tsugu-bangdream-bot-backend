"""Collect CN PT observations. Only [time, score, final_flag] is persisted."""
from __future__ import annotations

import argparse
import collections
import concurrent.futures
import gzip
import json
import os
from pathlib import Path
import threading
import time

import requests

ROOT = Path(__file__).resolve().parent
DATA = ROOT / 'data'
RAW = DATA / 'raw'
URL = {'star': 'https://grp-speed-backend.starfreedomx.top/api',
       'hhwx': 'https://hhwx.org/api/bandori', 'best': 'https://bestdori.com/api'}
TIERS = (10, 20, 30, 40, 50, 100, 200, 300, 400, 500, 1000, 1500, 2000,
         3000, 4000, 5000, 10000, 20000, 30000, 40000, 50000)
CORE = (1000, 500, 1500, 2000, 20, 100, 5000, 10000, 10, 50, 30000)
H = 3600000
FIRST_T1500 = 1779760800000  # CN #311, before #310 by actual start time


def events():
    return sorted(json.loads((ROOT / 'events.json').read_text('utf8')), key=lambda e: e['start'])


def now_ms():
    return time.time_ns() // 1000000


def write_file(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f'{path.name}.{os.getpid()}.{threading.get_ident()}.part')
    tmp.write_bytes(payload)
    tmp.replace(path)


def raw_file(event, tier, source):
    return RAW / str(event) / str(tier) / (source + '.json.gz')


def read_raw(event, tier, source):
    path = raw_file(event, tier, source)
    if not path.exists():
        return []
    return json.loads(gzip.decompress(path.read_bytes()))


def normalize(data, tier):
    if not isinstance(data,dict) or data.get('result') is False:
        return []
    if tier == 10:
        snapshots = collections.defaultdict(dict)
        for p in data.get('points') or []:
            if p.get('uid') is not None:
                snapshots[int(p['time'])][int(p['uid'])] = int(p['value'])
        return [[t, sorted(scores.values(), reverse=True)[9], 0]
                for t, scores in sorted(snapshots.items()) if len(scores) >= 10]
    points = {}
    for p in data.get('cutoffs') or []:
        t, ep = int(p['time']), int(p['ep'])
        if 0 < t < 10**11:
            t *= 1000
        if ep > 0 and t > 0:
            points[t] = [t, ep, int(p.get('isFinal') is True)]
    return sorted(points.values())


def store(event, tier, source, data):
    points = normalize(data, tier)
    if not points:
        return 0
    existing = read_raw(event, tier, source)
    # A shortened response must not erase the old prefix.
    merged = {p[0]: p for p in existing}
    for p in points:
        if p[0] not in merged or p[2] >= merged[p[0]][2]:
            merged[p[0]] = p
    out = sorted(merged.values())
    if out != existing:
        write_file(raw_file(event, tier, source),
                   gzip.compress(json.dumps(out, separators=(',', ':')).encode(), compresslevel=3, mtime=0))
    return len(out)


def import_cache(cache):
    counts = collections.Counter()
    def copy(path, source, eid, tier):
        if not path.is_file():
            return
        try:
            if store(eid, tier, source, json.loads(path.read_bytes())):
                counts[source] += 1
        except (OSError, ValueError, KeyError, TypeError) as error:
            print('Skip', path, error)
    import re
    for source, base in URL.items():
        hostpath = base.split('://')[1]
        for prefix in (['hhwx.org/api', hostpath] if source == 'hhwx' else [hostpath]):
            for p in (cache / prefix / 'tracker/data').glob('_server=3&event=*&tier=*/data.json'):
                m = re.fullmatch(r'_server=3&event=(\d+)&tier=(\d+)', p.parent.name)
                if m and int(m[2]) != 10:
                    copy(p, source, int(m[1]), int(m[2]))
            if source != 'hhwx':
                for p in (cache / prefix / 'eventtop/data').glob('_server=3&event=*&mid=0&interval=*/data.json'):
                    m = re.fullmatch(r'_server=3&event=(\d+)&mid=0&interval=\d+', p.parent.name)
                    if m:
                        copy(p, source, int(m[1]), 10)
    for p in cache.glob('cutoff-speed-preview-*/**/*-*.json'):
        m = re.fullmatch(r'(\d+)-(\d+)\.json', p.name)
        if m:
            copy(p, 'star', int(m[1]), int(m[2]))
    print('Imported nonempty files', dict(counts), flush=True)


def endpoint(source, event, tier):
    if tier == 10:
        return f'{URL[source]}/eventtop/data?server=3&event={event}&mid=0&interval=1800000'
    return f'{URL[source]}/tracker/data?server=3&event={event}&tier={tier}'


_locks = {s: threading.Lock() for s in URL}
_next = collections.defaultdict(float)
_session = threading.local()


def download(source, eid, tier):
    if not hasattr(_session, 'http'):
        _session.http = requests.Session()
    for attempt in range(2):
        with _locks[source]:
            time.sleep(max(0., _next[source] - time.monotonic()))
            _next[source] = time.monotonic() + .55
        try:
            r = _session.http.get(endpoint(source, eid, tier), timeout=(5, 14))
            if r.status_code == 429:
                with _locks[source]:
                    retry = r.headers.get('Retry-After', '')
                    _next[source] = time.monotonic() + (max(5, int(retry)) if retry.isdigit() else 20)
                return 'rate_limit'
            if r.status_code in (404, 422):
                return 'empty'
            r.raise_for_status()
            n = store(eid, tier, source, r.json())
            return 'ok' if n else 'empty'
        except (requests.RequestException, ValueError, TypeError, KeyError, AttributeError) as exc:
            if attempt:
                return type(exc).__name__
            time.sleep(1.5)


def sources_for(e, tier):
    if tier == 10:
        return ['star','best']
    # Older StarView archives often mirror the sparse Bestdori stream.
    return ['star','hhwx','best'] if e['start'] >= 1780272000000 else ['hhwx','best','star']


def enough(streams, e, now):
    times = sorted({p[0] for values in streams.values() for p in values
                    if e['start'] <= p[0] <= min(now, e['end'] + 2*H)})
    if not times or times[0] > e['start'] + 6*H:
        return False
    if now > e['end']:
        if not any(e['end'] <= t <= e['end'] + 2*H for t in times):
            return False
        for stream in streams.values():
            if stream and stream[-1][2]:
                prior = next((p[1] for p in reversed(stream) if p[0] < e['end']),0)
                if stream[-1][1] < .8 * prior:
                    return False
    elif now - times[-1] > 150000:
        return False
    return all(b-a < 45*60000 for a,b in zip(times,times[1:]))


def sync_one(job):
    e,tier,all_sources,refresh = job
    eid,now = e['id'],now_ms()
    sources = sources_for(e,tier)
    streams = {s:read_raw(eid,tier,s) for s in sources}
    result = []
    for i,s in enumerate(sources):
        last = streams[s][-1][0] if streams[s] else 0
        pending = (s=='hhwx' and e['end'] <= last < e['end']+900000
                   and not streams[s][-1][2] and now >= e['end']+900000)
        if not pending and not all_sources and enough(streams,e,now):
            if i or (not refresh and streams[s]):
                continue
        if last and not refresh:
            if (last >= e['end'] and not pending) or now-last < 60000:
                continue
        status = download(s,eid,tier)
        result.append((s,status))
        if status == 'ok':
            streams[s] = read_raw(eid,tier,s)
    return eid,tier,result


def sync(jobs, workers=5):
    stats = collections.Counter()
    DATA.mkdir(exist_ok=True)
    with (DATA/'requests.jsonl').open('a',encoding='utf8') as fp, concurrent.futures.ThreadPoolExecutor(workers) as pool:
        pending = [pool.submit(sync_one, job) for job in jobs]
        for i, future in enumerate(concurrent.futures.as_completed(pending),1):
            eid,tier,results = future.result()
            for source,status in results:
                stats[source+'_'+status] += 1
            if results:
                print(json.dumps([now_ms(),eid,tier,results]),file=fp,flush=True)
            if i%25 == 0 or i == len(jobs):
                print(f'{i}/{len(jobs)}',dict(stats),flush=True)
    return stats


def plan(evts, recent, history, tiers=None, all_sources=False, refresh=False):
    history = [e for e in evts if e['start'] <= now_ms()][-history:]
    for i,e in enumerate(reversed(history)):
        targets = tiers or (CORE + tuple(x for x in TIERS if x not in CORE) if i < recent else CORE)
        for t in targets:
            if t == 1500 and e['start'] < FIRST_T1500:
                continue
            yield e,t,all_sources,refresh


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--import-cache', type=Path)
    p.add_argument('--recent',type=int,default=28,help='all tiers for N most recent events')
    p.add_argument('--history',type=int,default=90,help='total events including recent (older events use core tiers)')
    p.add_argument('--events',type=int,nargs='+')
    p.add_argument('--tiers',type=int,nargs='+',choices=TIERS)
    p.add_argument('--all-sources',action='store_true')
    p.add_argument('--refresh',action='store_true')
    p.add_argument('--offline',action='store_true')
    p.add_argument('--workers',type=int,choices=range(1,7),default=5)
    args = p.parse_args()
    if args.recent < 0 or args.history <= 0:
        p.error('--history must be positive and --recent nonnegative')
    if args.import_cache:
        import_cache(args.import_cache)
    if not args.offline:
        evts = [e for e in events() if not args.events or e['id'] in args.events]
        sync(list(plan(evts, args.recent, args.history, args.tiers, args.all_sources, args.refresh)),args.workers)


if __name__ == '__main__':
    main()
