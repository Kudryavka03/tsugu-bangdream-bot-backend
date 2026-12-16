"""Optional path to the endpoint. Only earlier completed event profiles are used."""
from __future__ import annotations

import numpy as np

from collect import H


def position(hours_left,duration):
    """Align the final 24h exactly and scale only the earlier portion."""
    h = np.asarray(hours_left)
    surge = min(24.,duration*.5)
    return np.where(h<=surge,1-.2*h/surge,.8*(duration-h)/(duration-surge))


def profiles(dataset,catalog):
    names = list(dataset['columns'])
    event_map = {e['id']:e for e in catalog}
    result = {}
    for eid in np.unique(dataset['eid']):
        ev = event_map[eid]
        mask = dataset['eid']==eid
        hours = (ev['end']-ev['start'])/H
        for tier in np.unique(dataset['tier'][mask]):
            idx = mask & (dataset['tier']==tier)
            x = dataset['X'][idx]
            fraction = x[:,names.index('pt')]/dataset['final'][idx]
            p = position((1-x[:,names.index('progress_obs')])*hours,hours)
            if len(p)<8 or p[-1]<.97 or p[0]>.35:
                continue
            coords = np.r_[0.,p,1.]
            scores = np.maximum.accumulate(np.r_[0.,np.clip(fraction,0.,1.),1.])
            result.setdefault(int(tier),[]).append((ev['type'],ev.get('t1500'),coords,scores))
    return result


def project(bundle,event,tier,last_time,last_pt,target):
    """Interpolate a median historical share, pinned at last actual and target."""
    if target<last_pt or last_time>=event['end']:
        raise ValueError('Invalid curve bounds')
    times = np.r_[np.arange(last_time,event['end'],H//2,dtype=np.int64),event['end']]
    coord = position((event['end']-times)/H,(event['end']-event['start'])/H)
    available = bundle.get('profiles',{}).get(tier,[])
    same_rule = [p for p in available if p[1]==event.get('t1500')]
    if len(same_rule)>=4:
        available = same_rule
    same_mode = [p for p in available if p[0]==event['type']]
    if len(same_mode)>=4:
        available = same_mode
    parts = []
    for _,_,x,y in available[-18:]:
        score = np.interp(coord,x,y)
        if score[0]<.99999:
            parts.append((score-score[0])/(1-score[0]))
    fraction = (np.median(parts,axis=0) if parts else
                (times-last_time)/(event['end']-last_time))
    pt = np.rint(last_pt+(target-last_pt)*fraction).astype(np.int64)
    return [{'time':int(t),'ep':int(y)} for t,y in zip(times[1:],pt[1:])],len(parts)
