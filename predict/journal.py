"""Keep live forecasts separate from model inputs and retrospective replays."""
from __future__ import annotations

from collections import defaultdict
import json
from pathlib import Path

import collect
import series_data as sd

OUTPUT = collect.ROOT/'outputs'


def save_live(folder: Path,report,at):
    """Unique millisecond key, separate from the mutable 'latest' file."""
    path = folder/'snapshots'/f'{at}.json'
    path.parent.mkdir(parents=True,exist_ok=True)
    payload = json.dumps({**report,'issued_ms':at,'kind':'live'},
                         ensure_ascii=False,allow_nan=False,separators=(',',':')).encode('utf8')
    try:
        with path.open('xb') as handle:
            handle.write(payload)
    except FileExistsError:
        if path.read_bytes()!=payload:
            raise ValueError(f'Conflicting live forecast at {at}')
    return path


def hourly_snapshots(event,folder):
    # Score the latest forecast per hour, and per 15 min in the final hour.
    # Aggregating here prevents frequent manual refreshes from dominating.
    slots = {}
    for path in sorted((folder/'snapshots').glob('*.json')):
        if not path.stem.isdecimal():
            continue
        at = int(path.stem)
        if not event['start']<=at<event['end']:
            continue
        left = event['end']-at
        slot = ('min',left//900000) if left<collect.H else ('hour',left//collect.H)
        slots[slot] = path
    return list(slots.values())


def scored_rows(event,paths,labels):
    for path in paths:
        record = json.loads(path.read_bytes())
        if record.get('kind')!='live' or record.get('eventId')!=event['id']:
            continue
        at = int(path.stem)
        if record['issued_ms']!=at or at>=event['end'] or at<event['start']:
            continue
        for p in record['forecasts']:
            actual = labels.get(p['tier'],{}).get('final_pt')
            if not actual:
                continue
            yield dict(event=event['id'],tier=p['tier'],as_of=sd.iso(at),
                       left_h=round((event['end']-at)/collect.H,4),
                       model=record['model_id'],current_pt=p['current_pt'],prediction=p['prediction'],
                       actual=actual,ape_pct=round(100*abs(p['prediction']/actual-1),4),
                       covered=int(p['low']<=actual<=p['high']))


def summary(rows):
    if not rows:
        return {'n':0,'events':0,'mape_pct':None,'interval_coverage_pct':None}
    return {'n':len(rows),'events':len({r['event'] for r in rows}),
            'mape_pct':round(sum(r['ape_pct'] for r in rows)/len(rows),3),
            'interval_coverage_pct':round(100*sum(r['covered'] for r in rows)/len(rows),2)}


def score_settled():
    now = collect.now_ms()
    results = []
    for e in collect.events():
        if now < e['end']+collect.H//2:
            continue
        paths = hourly_snapshots(e,OUTPUT/str(e['id']))
        if paths:
            _,labels = sd.assemble(e,now)
            results.extend(scored_rows(e,paths,labels))
    report = {'time':sd.iso(now),'all':summary(results)}
    for key in ('event','tier','model'):
        groups = defaultdict(list)
        for row in results:
            groups[row[key]].append(row)
        report[key] = {str(k):summary(rows) for k,rows in groups.items()}
    if results:
        sd.write_csv(OUTPUT/'live_accuracy.csv',results)
    else:
        collect.write_file(OUTPUT/'live_accuracy.csv',
            b'event,tier,as_of,left_h,model,current_pt,prediction,actual,ape_pct,covered\n')
    collect.write_file(OUTPUT/'live_accuracy.json',json.dumps(report,indent=2).encode())
    return report


if __name__=='__main__':
    print(score_settled()['all'])
