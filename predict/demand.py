"""Prefix-only heat indices and historical competition for an ordinary voice stamp."""
from __future__ import annotations

from math import exp, log, nan
from statistics import median

from collect import H

ANCHORS = (100,500,1000,2000,5000,10000)
CHECKS = ('24h','48h','half')


def checkpoints(event):
    start = event['start']
    return dict(zip(CHECKS,(start+24*H,start+48*H,(start+event['end'])//2)))


def ordinary(event):
    ranked = [s for s in event.get('ordinary_stamps',[]) if s.get('tier')]
    return ranked[0] if len(ranked)==1 else None


def mean_at(series,tier,start,at):
    if tier not in series:
        return None
    ts,pts = series[tier]
    i = int(ts.searchsorted(at,side='right'))-1
    if i<0 or not start<ts[i]<=at or at-ts[i]>90*60000 or pts[i]<=0:
        return None
    return float(pts[i])*H/(int(ts[i])-start)


def observed(event,series,at):
    speeds = {}
    for key,t in checkpoints(event).items():
        if t>at or t>=event['end']:
            continue
        speeds[key] = {str(k):v for k in series if (v:=mean_at(series,k,event['start'],t))}
    return speeds


def archive(event,series):
    """Only use in-event scores. Even the retrospective stamp signal needs no settlement."""
    close = event['end']-H
    stamp = ordinary(event)
    ratio = None
    if stamp and stamp['tier'] in (1000,1500):
        a = mean_at(series,stamp['tier'],event['start'],close)
        b = mean_at(series,2000,event['start'],close)
        if a and b:
            ratio = a/b
    return dict(id=event['id'],end=event['end'],mode=event['type'],era=event.get('t1500'),
                speeds=observed(event,series,event['end']),ratio=ratio,
                character=stamp['character'] if stamp else None,
                reward=stamp['tier'] if stamp else None)


def stamp_index(event,history):
    """Shrink the same character's past boundary premiums toward the reward-era median."""
    stamp = ordinary(event)
    if not stamp:
        return None,0
    samples = []
    for tier in (1000,1500):
        pool = [row for row in history if row['reward']==tier and row['ratio']]
        if len(pool)<4:
            continue
        center = median(row['ratio'] for row in pool)
        samples.extend(log(row['ratio']/center) for row in pool if row['character']==stamp['character'])
    return (exp(sum(samples)/(3+len(samples))) if samples else None),len(samples)


def context(event,series,at,history):
    past = [r for r in history if r['id']!=event['id'] and r['end']<event['start']]
    stamp,n = stamp_index(event,past)
    same = [r for r in past if r['mode']==event['type']]
    same_era = [r for r in same if r['era']==event.get('t1500')]
    prior = same_era if len(same_era)>=3 else same
    prior = sorted(prior,key=lambda r:r['end'])[-10:]
    heat = {}
    for key,current in observed(event,series,at).items():
        relative = {}
        for tier,speed in current.items():
            others = [r['speeds'][key][tier] for r in prior if tier in r['speeds'].get(key,{})]
            if len(others)>=3:
                relative[int(tier)] = speed/median(others)
        anchors = [relative[t] for t in ANCHORS if t in relative]
        heat[key] = dict(index=median(anchors) if len(anchors)>=3 else None,
                         tiers=relative,anchors=len(anchors))
    return dict(heat=heat,history=[r['id'] for r in prior],stamp_index=stamp,stamp_events=n)


def features(context,event,tier,common):
    """An index of 1 means median pace of earlier events at the same checkpoint."""
    f = {}
    for key in CHECKS:
        block = context['heat'].get(key,{})
        f['heat_field_'+key] = block.get('index') or nan
        f['heat_tier_'+key] = block.get('tiers',{}).get(tier,nan)
    f['heat_shift'] = f['heat_field_48h']/f['heat_field_24h']
    f['heat_vs_field_half'] = f['heat_tier_half']/f['heat_field_half']
    stamp = ordinary(event)
    f['stamp_rank_match'] = float(bool(stamp and tier==stamp['tier']))
    f['stamp_demand'] = context['stamp_index'] or nan
    f['stamp_history'] = context['stamp_events']
    f['stamp_at_boundary'] = f['stamp_demand'] if f['stamp_rank_match'] else nan
    f['month_end_hours_left'] = common['cn_month_last48_left']*common['remaining_h']
    return f
