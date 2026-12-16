"""Create comparable snapshots at wall-clock checkpoints for every tier."""
from __future__ import annotations

from collections import defaultdict
import hashlib
import json
from math import isfinite, log, nan

import numpy as np

import campaigns
import context_cn
import demand
import event_meta
import pace
from collect import DATA, H, events
from series_data import build, load_series

MIN_HOURS = 6
MAX_AGE_MIN = 90


def checkpoints(event):
    start, end = event['start'],event['end']
    times = {start+h*H for h in (6,9,12,18,24,30,36,42,48)}
    times.update(range(start+54*H,end,12*H))
    times.update(start + (end-start)*i//4 for i in (1,2,3))
    times.update(end-int(h*H) for h in (48,36,24,18,12,9,6,4,3,2,1,.5,.25))
    return sorted(t for t in times if start+MIN_HOURS*H <= t < end)


def shared(event, catalog, series, at):
    result = context_cn.features(event,catalog,at)
    result.update(campaigns.features(event,at))
    result.update(event_meta.features(event,catalog,at))
    result['duration_h'] = (event['end']-event['start'])/H
    # Deep-rank PT and score ratios measure the extent of participation,
    # not the future participant count. An unobserved rank stays unknown.
    field = {}
    for t in (20,100,500,1000,2000,5000,10000,30000,50000):
        score = nan
        if t in series:
            ts,pts = series[t]
            idx = ts.searchsorted(at,side='right') - 1
            if idx >= 0 and at-ts[idx] <= 45*60000:
                score = float(pts[idx])
        field[t] = score
    for a,b in ((20,100),(500,2000),(2000,10000),(10000,30000),(10000,50000)):
        result[f'field_{b}_vs_{a}'] = field[b]/field[a] if field[a] > 0 else nan
    result['field_10000_pt'] = field[10000]
    return result


def snapshot(event, series, tier, at, common, signals=None):
    f = pace.features(series,tier,event['start'],event['end'],at)
    if not f or not f['pt'] or f['age_min'] > MAX_AGE_MIN or f['elapsed_h'] < MIN_HOURS:
        return None
    if not isfinite(f['mean_speed']) or f['mean_speed'] <= 0:
        return None
    f.update(common)
    if signals is not None:
        f.update(demand.features(signals,event,tier,f))
    f['tier'] = tier
    f['front'] = int(tier <= 20)
    f['voice_boundary'] = int(tier in event['voice_tiers']) if 'voice_tiers' in event else nan
    f['voice_distance'] = min((abs(log(tier/b)) for b in event.get('voice_tiers',[]) if b),default=nan)
    f['tier_vs_players'] = tier/common['cn_players_median5'] if common['cn_players_median5'] else nan
    f['to_reward_cap'] = f['pt']/common['meta_reward_max_pt'] if common['meta_reward_max_pt']>0 else nan
    f['progress_obs'] = (f['elapsed_h']-f['age_min']/60)/f['duration_h']
    if not 0 < f['progress_obs'] < 1:
        return None
    return f


def matrix(rows, columns):
    return np.asarray([[r.get(name,nan) for name in columns] for r in rows],dtype=np.float64)


def signature(series,labels):
    """Stable cross-platform digest, ignoring provenance-only changes."""
    digest = hashlib.sha256()
    for tier,final in sorted(labels.items()):
        digest.update(f"{tier}/{final}/".encode())
        for vector in series[tier]:
            digest.update(vector.astype('<i8',copy=False).tobytes())
    return digest.hexdigest()


def prepare():
    catalog = events()
    labels = defaultdict(dict)
    for r in build(catalog):
        if r['final_pt'] and r['samples'] >= 6:
            labels[r['event']][r['tier']] = r['final_pt']
    features, rows = [], []
    history,signatures = [],{}
    for e in catalog:
        eid = e['id']
        if not labels[eid]:
            continue
        data = load_series(eid)
        signatures[str(eid)] = signature(data,labels[eid])
        for at in checkpoints(e):
            common = shared(e,catalog,data,at)
            signals = demand.context(e,data,at,history)
            for tier,final in labels[eid].items():
                f = snapshot(e,data,tier,at,common,signals)
                if f is None:
                    continue
                features.append(f)
                rows.append((eid,tier,at,final))
        history.append(demand.archive(e,data))
    if not rows:
        raise ValueError('No usable labeled snapshots. Run collect.py first.')
    columns = sorted({k for f in features for k in f})
    records = np.array(rows,dtype=np.int64)
    dataset = dict(X=matrix(features,columns),columns=np.array(columns),
                   signatures=np.array(json.dumps(signatures)),
                   history=np.array(json.dumps(history,allow_nan=False)),
                   eid=records[:,0],tier=records[:,1],at=records[:,2],final=records[:,3])
    np.savez_compressed(DATA/'training.npz',**dataset)
    print('Training matrix',dataset['X'].shape,'closed events',len(set(dataset['eid'])),flush=True)
    return dataset


if __name__ == '__main__':
    prepare()
