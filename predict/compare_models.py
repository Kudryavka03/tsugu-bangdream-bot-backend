"""Paired rolling-origin comparison; run on an existing training.npz."""
import json
import numpy as np
from threadpoolctl import threadpool_limits

import model
from collect import events, write_file


def compare(d,catalog,block=7,folds=7):
    d = model.select_signals(d)
    known = set(d['eid'])
    ordered = sorted([e for e in catalog if e['id'] in known],key=lambda e:e['start'])
    if len(ordered)<block*folds+12:
        raise ValueError('Not enough past events for this number of folds')
    parts = []
    for fold in range(folds,0,-1):
        i = len(ordered)-fold*block
        test = ordered[i:i+block]
        train = [e['id'] for e in ordered if e['end']<test[0]['start']]
        test_ids = [e['id'] for e in test]
        bundle = model.fit(d,np.isin(d['eid'],train),estimator='blend')
        mask = np.isin(d['eid'],test_ids)
        x = d['X'][mask]
        left = model.values(x,bundle['columns'],'remaining_h')
        elapsed = model.values(x,bundle['columns'],'elapsed_h')
        tier = d['tier'][mask]
        section = {'all':left>=0,'24h_after_start':elapsed==24,'48h_after_start':elapsed==48,
                   'half':np.abs(left-elapsed)<1e-6,'before_last_day':left>24,
                   'last_day':left<=24,'last_2h':left<=2,'last_15min':left<=.25,
                   'top':tier<=20,'main':np.isin(tier,[500,1000,1500])}
        row = {'test_events':test_ids,'training_events':len(train),'n':len(x)}
        for estimator in ('legacy','blend'):
            moments = zip(d['eid'][mask],d['at'][mask])
            pred = model.predict(dict(bundle,estimator=estimator),x,moments)
            errors = np.abs(np.rint(pred)/d['final'][mask]-1)*100
            row[estimator] = {key:round(float(errors[m].mean()),4) if m.any() else None
                              for key,m in section.items()}
        parts.append(row)
        print(test_ids,row['legacy']['all'],'->',row['blend']['all'],flush=True)
    result = {'folds':parts}
    for key,rows in [('development',parts[:-1]),('all_folds',parts)]:
        result[key] = {est:{k:round(float(np.mean([r[est][k] for r in rows if r[est][k] is not None])),4)
                            for k in section if any(r[est][k] is not None for r in rows)}
                       for est in ('legacy','blend')}
    return result


if __name__=='__main__':
    with threadpool_limits(limits=4):
        result = compare(model.load_dataset(),events())
    print(result['all_folds'])
    write_file(model.OUTPUT/'model_comparison.json',json.dumps(result,indent=2).encode())
