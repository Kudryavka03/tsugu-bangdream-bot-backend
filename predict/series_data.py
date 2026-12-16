"""Causal fusion and settlement labels. No interpolation across missing segments."""
from __future__ import annotations

import csv
import io
from collections import Counter
from datetime import datetime, timedelta, timezone

import numpy as np

from collect import DATA, H, TIERS, URL, events, now_ms, read_raw, write_file

CN = timezone(timedelta(hours=8))
SOURCES = tuple(URL)
MERGED = DATA / 'merged'


def iso(ts):
    return datetime.fromtimestamp(ts/1000, CN).isoformat(timespec='seconds')


def merge(streams, start, end, asof):
    """Select the best source at equal times, ignoring recent lower-res echoes.

    Crucially, a new point never rewrites an earlier point. Truncating the
    input streams at time t gives the same prefix as truncating the output.
    """
    live = []
    for priority, source in enumerate(SOURCES):
        live.extend((t, priority, pt) for t,pt,final in streams.get(source, ())
                    if start <= t <= asof and t < end and pt > 0 and not final)
    live.sort()
    kept = []
    last = [-10**15] * len(SOURCES)
    for t,priority,pt in live:
        if kept and t == kept[-1][0]:
            continue
        if priority and t - max(last[:priority]) < 75_000:
            continue
        # Preserve genuine rollbacks (e.g. bans) instead of a future-aware
        # correction or a running maximum. Speed features ignore negative gains.
        last[priority] = t
        kept.append((t,pt,priority))
    return np.asarray(kept,dtype=np.int64).reshape(-1,3)


def settlement(streams, end, tier, last_pt, asof):
    """Close labels stay outside the feature arrays. No nearest pre-end fallback."""
    if end > asof:
        return None, 'open', ''
    choices, issues = [], []
    for source in SOURCES:
        eligible = [(t,v,flag) for t,v,flag in streams.get(source,())
                    if end <= t <= min(asof,end+(48 if tier==10 else 2)*H) and v > 0]
        if not eligible:
            continue
        # HHWX sometimes includes the provisional 23:00 score plus the
        # adjusted score at 23:15. Reject grossly corrupt adjudications.
        t,pt,flag = max(eligible,key=lambda p:(p[2],p[0]))
        if last_pt and pt < last_pt * (0.45 if tier <= 20 else 0.80):
            issues.append(source+'_suspect_drop')
            continue
        if last_pt and pt < .97 * last_pt:
            issues.append(source+'_rollback')
        if t-end > 2*H and len(eligible) < 2:
            issues.append(source+'_unconfirmed_late')
            continue
        choices.append((source,pt,flag))
    if not choices:
        return None, 'missing', ','.join(issues)
    votes = Counter(pt for _,pt,_ in choices)
    source,pt,flag = max(choices,key=lambda x:(votes[x[1]],x[2],x[0]=='star',x[0]=='best'))
    if len(votes) > 1:
        issues.append('disagree')
        if max(votes) > 1.05 * min(votes) and votes[pt] < 2 and not flag:
            return None,'conflict',','.join(issues)
    return pt,source+('_final' if flag else '_close'),','.join(issues)


def assemble(event, asof=None):
    """Return merged rows per tier and an auditable summary at the given cutoff."""
    if asof is None:
        asof = now_ms()
    arrays, summary = {}, {}
    for tier in TIERS:
        streams = {s:read_raw(event['id'],tier,s) for s in SOURCES}
        if not any(streams.values()):
            continue
        a = merge(streams,event['start'],event['end'],asof)
        n = len(a)
        if event.get('schedule_estimated'):
            final,status,flags = None,'unconfirmed','schedule_estimated'
        else:
            final,status,flags = settlement(streams,event['end'],tier,int(a[-1,1]) if n else 0,asof)
        if n:
            arrays[tier] = a
        gaps = np.diff(a[:,0])/60000
        summary[tier] = dict(event=event['id'],mode=event['type'],start=iso(event['start']),
                             end=iso(event['end']),tier=tier,samples=n,
                             **{s:int(np.sum(a[:,2]==i)) for i,s in enumerate(SOURCES)},
                             last=iso(a[-1,0]) if n else '',last_pt=int(a[-1,1]) if n else '',
                             cadence_min=round(float(np.median(gaps)),2) if len(gaps) else '',
                             max_gap_min=round(float(gaps.max()),2) if len(gaps) else '',
                             rollbacks=int(np.sum(np.diff(a[:,1])<0)),final_pt=final,
                             label_source=status,flags=flags)
    return arrays,summary


def series(arrays):
    return {t:(a[:,0],a[:,1]) for t,a in arrays.items()}


def write_csv(file, rows):
    if not rows:
        raise ValueError(f'No rows to write to {file}')
    buf = io.StringIO(newline='')
    writer = csv.DictWriter(buf,fieldnames=list(rows[0]))
    writer.writeheader()
    writer.writerows(rows)
    write_file(file,buf.getvalue().encode('utf-8-sig'))


def build(catalog=None):
    catalog = catalog or events()
    cutoff = now_ms()
    coverage = []
    for e in catalog:
        arrays,summary = assemble(e,cutoff)
        if not summary:
            continue
        coverage.extend(summary.values())
        buf = io.BytesIO()
        np.savez_compressed(buf, **{str(k):a for k,a in arrays.items()})
        write_file(MERGED/f"{e['id']}.npz",buf.getvalue())
    write_csv(DATA/'coverage.csv',coverage)
    print('Events',len({r['event'] for r in coverage}),'series',len(coverage),
          'observations',sum(r['samples'] for r in coverage),
          'close labels',sum(bool(r['final_pt']) for r in coverage),
          'multi-source series',sum(sum(r[s]>0 for s in SOURCES)>1 for r in coverage),flush=True)
    return coverage


def load_series(eid):
    with np.load(MERGED/f'{eid}.npz', allow_pickle=False) as archive:
        return series({int(t):archive[t] for t in archive.files})


if __name__ == '__main__':
    build()
