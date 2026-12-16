"""Refit identical chronological folds with and without the new signal blocks."""
import json

import numpy as np
from threadpoolctl import threadpool_limits

import model
from collect import events, write_file


def compare(data,catalog,block=7,folds=3):
    ids = set(data['eid'])
    eligible = [e for e in sorted(catalog,key=lambda v:v['start']) if e['id'] in ids]
    variants = ('base','with_stamp','with_both')
    result = []
    if len(eligible)<folds*block+12:
        raise ValueError("Not enough completed events.")
    for fold in range(folds,0,-1):
        i = len(eligible)-fold*block
        holdout = eligible[i:i+block]
        before = [e['id'] for e in eligible if e['end']<holdout[0]['start']]
        train = np.isin(data['eid'],before)
        ids = [e['id'] for e in holdout]
        test = np.isin(data['eid'],ids)
        half = np.isin(data['at'][test],[(e['start']+e['end'])//2 for e in holdout])
        row = {'ids':ids,'train_count':len(before),'n':int(test.sum())}
        for name in variants:
            d = model.select_signals(data,name)
            bundle = model.fit(d,train,estimator='legacy')
            pred = model.predict(bundle,d['X'][test],zip(d['eid'][test],d['at'][test]))
            err = np.abs(np.rint(pred)/d['final'][test]-1)*100
            subsets = {'all':np.ones(len(err),dtype=bool),'half':half,
                       'ordinary_voice':(model.values(d['X'][test],list(d['columns']),'voice_boundary')==1)
                       & np.isin(d['tier'][test],(1000,1500))}
            row[name] = {k:round(float(err[m].mean()),3) if np.any(m) else None for k,m in subsets.items()}
        result.append(row)
        print(row,flush=True)
    return result


if __name__=='__main__':
    with threadpool_limits(limits=4):
        rows = compare(model.load_dataset(),events())
    write_file(model.OUTPUT/'signal_comparison.json',json.dumps(rows,indent=2).encode())
