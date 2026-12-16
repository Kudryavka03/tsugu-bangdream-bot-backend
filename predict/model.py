"""Shared log-residual model and a chronological development backtest."""
from __future__ import annotations

import argparse
import json
from collections import Counter, defaultdict

import joblib
import numpy as np
import sklearn
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.isotonic import isotonic_regression
from threadpoolctl import threadpool_limits

import features
from curve import profiles
from collect import DATA, ROOT, events, write_file
from series_data import write_csv, iso

OUTPUT = ROOT / 'outputs'
MODEL = OUTPUT / 'model.joblib'


def group(tier):
    return 'top' if tier<=20 else 'front' if tier<=400 else 'middle' if tier<=2000 else 'tail'


def phase(p,h):
    if h <= 2:
        return 'last2h'
    if h <= 12:
        return 'last12h'
    if h <= 36:
        return 'last36h'
    return 'early' if p < .25 else 'middle' if p < .60 else 'late'


def values(x, columns, name):
    return x[:,columns.index(name)]


def offset(x,columns):
    progress = values(x,columns,'progress_obs')
    baseline = values(x,columns,'pt')/progress
    scale = np.sqrt(np.maximum(.025,1-progress))
    return baseline,scale


def rank_gaps(dataset,mask):
    """Learn a conservative minimum log gap per adjacent pair and reward era."""
    events = defaultdict(dict)
    era = values(dataset['X'],list(dataset['columns']),'meta_t1500')
    for eid,t,pt,flag in zip(dataset['eid'][mask],dataset['tier'][mask],
                             dataset['final'][mask],era[mask]):
        if np.isfinite(flag):
            events[eid,int(flag)][int(t)] = int(pt)
    samples = defaultdict(list)
    for (_,flag),scores in events.items():
        ordered = sorted(scores)
        for a,b in zip(ordered,ordered[1:]):
            samples[flag,a,b].append(np.log(scores[a]/scores[b]))
    return {k:max(0.,float(np.quantile(v,.25))) for k,v in samples.items() if len(v)>=5}


def compact_indices(columns):
    """Limit one learner's reliance on individual events and correlated metadata."""
    keep = ('meta_mode_', 'meta_t1500', 'cn_rest_', 'cn_night_', 'cn_month_last48_',
            'cn_hour_', 'cn_holiday_')
    return np.array([i for i,c in enumerate(columns)
                     if not c.startswith(('meta_', 'game_', 'cn_', 'field_')) or c.startswith(keep)])


def gain_target(pt,progress,final):
    """Log of 1 + remaining average pace / observed average pace."""
    remaining = pt * ((1-progress)/progress)
    return np.log1p(np.maximum(0.,final-pt)/remaining)


def learner(loss='squared_error',iterations=185):
    return HistGradientBoostingRegressor(loss=loss, max_iter=iterations, learning_rate=.065,
             max_leaf_nodes=17,min_samples_leaf=36,l2_regularization=3.,
             early_stopping=False,random_state=44)


def fit(dataset,mask,estimator='blend'):
    x = dataset['X'][mask]
    columns = list(dataset['columns'])
    baseline,scale = offset(x,columns)
    target = np.log(dataset['final'][mask]/baseline)/scale
    # Give shorter/rarer tiers a voice without over-weighting sparse archives.
    counts = Counter(zip(dataset['eid'][mask],dataset['tier'][mask]))
    weights = np.array([1/np.sqrt(counts[e,t]) for e,t in zip(dataset['eid'][mask],dataset['tier'][mask])])
    weights /= weights.mean()
    model = learner()
    model.fit(x,np.clip(target,-2.5,2.5),sample_weight=weights)
    bundle = dict(model=model,columns=columns,version=sklearn.__version__,gaps=rank_gaps(dataset,mask),
                event_ids=[int(e) for e in dict.fromkeys(dataset['eid'][mask])],
                tier_counts=dict(Counter(int(t) for _,t in counts)))
    bundle['estimator'] = estimator
    if estimator == 'blend':
        target = gain_target(values(x,columns,'pt'),values(x,columns,'progress_obs'),dataset['final'][mask])
        compact = compact_indices(columns)
        bundle['compact'] = compact
        bundle['median_gain'] = learner('absolute_error',150).fit(x,np.minimum(target,4.5))
        bundle['mean_gain'] = learner().fit(x[:,compact],np.minimum(target,np.log1p(500)),sample_weight=weights)
    elif estimator != 'legacy':
        raise ValueError('Unknown estimator')
    return bundle


def blend_final(observed,baseline,left_h,original,median_log,mean_log):
    # One half is the robust full-feature estimate. The compact estimate
    # gradually takes over the old model's share during the last day.
    legacy = np.clip(left_h/24.,0,1)/3
    remaining = baseline-observed
    median = observed+remaining*np.maximum(np.expm1(median_log),0)
    mean = observed+remaining*np.maximum(np.expm1(mean_log),0)
    return np.exp(legacy*np.log(original)+.5*np.log(median)+(.5-legacy)*np.log(mean))


def reconcile(predictions,tiers,observed,gaps=None,era=0,hours=0):
    """Project log PT onto a descending rank curve within one snapshot."""
    order = np.argsort(tiers)
    ranked = predictions[order]
    # At closing time, trust observed gaps. Earlier, avoid a large block
    # of identical estimates merely because independent fits cross.
    t = tiers[order]
    spacing = np.zeros(len(t))
    if gaps and np.isfinite(era):
        mins = [gaps.get((int(era),a,b),0.) for a,b in zip(t,t[1:])]
        spacing[1:] = np.cumsum(mins)*min(1.,hours/24.)
    adjusted = np.log(ranked)+spacing
    if np.any(np.diff(adjusted)>0):
        ranked = np.exp(isotonic_regression(adjusted,increasing=False)-spacing)
    corrected = predictions.copy()
    corrected[order] = np.maximum.accumulate(np.maximum(ranked,observed[order])[::-1])[::-1]
    return corrected


def predict(bundle,x,keys=None):
    columns = bundle['columns']
    baseline,scale = offset(x,columns)
    pred = baseline*np.exp(bundle['model'].predict(x)*scale)
    # Point estimate assumes no further ranking removals. The interval does not.
    tiers = values(x,columns,'tier')
    observed = values(x,columns,'pt')
    era = values(x,columns,'meta_t1500')
    left = values(x,columns,'remaining_h')
    if bundle.get('estimator')=='blend':
        pred = blend_final(observed,baseline,left,pred,bundle['median_gain'].predict(x),
                           bundle['mean_gain'].predict(x[:,bundle['compact']]))
    if keys is None:
        return reconcile(pred,tiers,observed,bundle['gaps'],era[0],left[0])
    groups = {}
    for i,key in enumerate(keys):
        groups.setdefault(key,[]).append(i)
    for idx in groups.values():
        pred[idx] = reconcile(pred[idx],tiers[idx],observed[idx],bundle['gaps'],era[idx[0]],left[idx[0]])
    return pred


def buckets(x,columns):
    def bucket(t,boundary):
        if t>=30000:
            return 'deep'
        if boundary==1:
            return 'voice'
        return group(t)
    return [(bucket(t,b),phase(p,h)) for t,b,p,h in zip(values(x,columns,'tier'),
            values(x,columns,'voice_boundary'),values(x,columns,'progress'),values(x,columns,'remaining_h'))]


def calibrate(bundle,d,mask):
    x = d['X'][mask]
    moments = zip(d['eid'][mask],d['at'][mask])
    errors = np.abs(np.log(predict(bundle,x,moments)/d['final'][mask]))
    keys = buckets(x,bundle['columns'])
    widths = {}
    for g,p in set(keys):
        selected = np.array([k==(g,p) for k in keys])
        if selected.sum() >= 18 and len(np.unique(d['eid'][mask][selected])) >= 4:
            widths[g,p] = float(np.quantile(errors[selected],.80,method='higher'))
    for p in {phase_name for _,phase_name in keys}:
        widths['*',p] = float(np.quantile(errors[[k[1]==p for k in keys]],.80,method='higher'))
    widths['*','*'] = float(np.quantile(errors,.8,method='higher'))
    return widths


def forecast(bundle,x,keys=None):
    middle = predict(bundle,x,keys)
    w = bundle['widths']
    delta = np.array([w.get((g,p),w.get(('*',p),w['*','*'])) for g,p in buckets(x,bundle['columns'])])
    return np.column_stack((middle,middle*np.exp(-delta),middle*np.exp(delta)))


def metrics(rows):
    error = np.array([(r['prediction']-r['actual'])/r['actual'] for r in rows])
    return dict(n=len(rows),events=len({r['event'] for r in rows}),
                mape_pct=round(float(np.mean(np.abs(error)))*100,2),
                median_ape_pct=round(float(np.median(np.abs(error)))*100,2),
                bias_pct=round(float(np.mean(error))*100,2),
                linear_mape_pct=round(float(np.mean([abs(r['linear']/r['actual']-1) for r in rows]))*100,2),
                interval_coverage_pct=round(float(np.mean([r['low']<=r['actual']<=r['high'] for r in rows]))*100,2))


def evaluate(bundle,d,mask,catalog):
    x = d['X'][mask]
    predictions = forecast(bundle,x,zip(d['eid'][mask],d['at'][mask]))
    base,_ = offset(x,bundle['columns'])
    lookup = {e['id']:e for e in catalog}
    keys = buckets(x,bundle['columns'])
    records = []
    for i,(eid,tier,at,final) in enumerate(zip(d['eid'][mask],d['tier'][mask],d['at'][mask],d['final'][mask])):
        pred,lo,hi = np.rint(predictions[i]).astype(int)
        e = lookup[eid]
        records.append(dict(event=int(eid),tier=int(tier),mode=e['type'],group=group(tier),phase=keys[i][1],
                       half=bool(at==(e['start']+e['end'])//2),
                       month_end_ahead=bool(x[i,bundle['columns'].index('cn_month_last48_left')]>0),
                       at=iso(at),elapsed_h=round((at-e['start'])/3600000,4),left_h=round((e['end']-at)/3600000,4),
                       prediction=int(pred),low=int(lo),high=int(hi),actual=int(final),linear=round(base[i])))
    summary = {'all':metrics(records)}
    for key in ('event','tier','phase','group'):
        summary[key] = {str(v):metrics([r for r in records if r[key]==v]) for v in sorted({r[key] for r in records})}
    summary['checkpoint'] = {}
    for key,hours in [('elapsed_h',(6,12,24,48)),('left_h',(24,12,6,1,.25))]:
        for h in hours:
            subset = [r for r in records if r[key]==h]
            if subset:
                summary['checkpoint'][key+'_'+str(h)] = metrics(subset)
    half = [r for r in records if r['half']]
    if half:
        summary['checkpoint']['half'] = metrics(half)
        summary['half_by_tier'] = {str(t):metrics([r for r in half if r['tier']==t])
                                   for t in sorted({r['tier'] for r in half})}
        summary['half_by_month'] = {}
        for status,key in ((True,'overlap'),(False,'other')):
            subset = [r for r in half if r['month_end_ahead']==status]
            if subset:
                summary['half_by_month'][key] = {**metrics(subset),'ids':sorted({r['event'] for r in subset})}
    return records,summary


def split(d,catalog,holdout=7,calibration=8):
    if holdout < 1 or calibration < 4:
        raise ValueError('Need at least 1 test and 4 calibration events.')
    eligible = set(d['eid'])
    evts = [e for e in sorted(catalog,key=lambda e:e['start']) if e['id'] in eligible]
    # The unit is a whole event, never an individual timestamp or tier.
    test = evts[-holdout:]
    earlier = [e for e in evts if e['end'] < test[0]['start']] if test else []
    cal = earlier[-calibration:]
    train = [e for e in earlier if e['end'] < cal[0]['start']] if cal else []
    if len(train) < 12 or len(cal)<calibration or len(test)<holdout:
        raise ValueError('Insufficient completed events. Collect longer history before training.')
    return tuple([e['id'] for e in subset] for subset in (train,cal,test))


def select_signals(dataset,variant='with_stamp'):
    # Keep matched-period indices available in the report. The rolling
    # comparison does not support using them as extra tree inputs by default.
    names = dataset['columns']
    heat = np.array([name.startswith('heat_') or name=='month_end_hours_left' for name in names])
    stamp = np.array([name.startswith('stamp_') for name in names])
    keep = {'base':~(heat|stamp),'with_stamp':~heat,'with_both':np.ones(len(names),dtype=bool)}[variant]
    return {**dataset,'X':dataset['X'][:,keep],'columns':names[keep]}


def train(d,catalog,holdout=7,calibration=8,signals='with_stamp',estimator='blend'):
    d = select_signals(d,signals)
    train_ids,cal_ids,test_ids = split(d,catalog,holdout,calibration)
    a,b,c = [np.isin(d['eid'],part) for part in (train_ids,cal_ids,test_ids)]
    print('Calibration events:',cal_ids,'test events:',test_ids,flush=True)
    with threadpool_limits(limits=4):
        first = fit(d,a,estimator)
        widths = calibrate(first,d,b)
        # Freeze the interval widths before touching test labels.
        evaluation = fit(d,a|b,estimator)
        evaluation['widths'] = widths
        rows,report = evaluate(evaluation,d,c,catalog)
        report['fit_events'] = train_ids
        report['calibration_events'] = cal_ids
        report['test_events'] = test_ids
        report['rows'] = int(len(d['eid']))
        report['features'] = int(d['X'].shape[1])
        report['signals'] = signals
        report['estimator'] = estimator
        print('Holdout',report['all'],flush=True)
        write_csv(OUTPUT/'backtest.csv',rows)
        write_file(OUTPUT/'metrics.json',json.dumps(report,indent=2).encode())
        # This artifact may only be used for the next, unseen event.
        deploy = fit(d,np.ones(len(d['eid']),dtype=bool),estimator)
        deploy['trained_labels'] = {(int(e),int(t)):int(pt)
                                    for e,t,pt in zip(d['eid'],d['tier'],d['final'])}
        deploy['signatures'] = json.loads(str(d['signatures'])) if 'signatures' in d else {}
        deploy['widths'] = widths
        deploy['signals'] = signals
        deploy['profiles'] = profiles(d,catalog)
        deploy['history'] = json.loads(str(d['history'])) if 'history' in d else []
        deploy['latest_end'] = max(e['end'] for e in catalog if e['id'] in deploy['event_ids'])
        tmp = MODEL.with_suffix('.part')
        joblib.dump(deploy,tmp,compress=3)
        tmp.replace(MODEL)
    print('Refit:',len(deploy['event_ids']),'events, per-tier counts',deploy['tier_counts'],flush=True)
    return deploy


def load_dataset(path=DATA/'training.npz'):
    with np.load(path,allow_pickle=False) as data:
        return dict(data)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--reuse',action='store_true',help='reuse training.npz instead of rebuilding from source snapshots')
    p.add_argument('--holdout',type=int,default=7)
    p.add_argument('--calibration',type=int,default=8)
    p.add_argument('--signals',choices=('base','with_stamp','with_both'),default='with_stamp')
    p.add_argument('--estimator',choices=('legacy','blend'),default='blend')
    a = p.parse_args()
    train(load_dataset() if a.reuse else features.prepare(),events(),a.holdout,a.calibration,a.signals,a.estimator)


if __name__ == '__main__':
    main()
