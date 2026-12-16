"""Retrospective within-mode pace ordering. No model predictions are used."""
from collections import defaultdict
from itertools import combinations
import json
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
HOUR = 3_600_000
CHECKPOINTS = ('24h', '48h', 'half')


def samples(dataset, catalog):
    """Use the same events for all three checkpoints, no nearest-time substitution."""
    x = dataset['X']
    columns = list(dataset['columns'])
    speed, month, pt, progress = (x[:, columns.index(name)] for name in
        ('mean_speed', 'cn_month_last48_left', 'pt', 'progress_obs'))
    index = defaultdict(dict)
    for i, (eid, tier, at) in enumerate(zip(dataset['eid'], dataset['tier'], dataset['at'])):
        index[int(tier), int(eid)][int(at)] = i
    events = {ev['id']: ev for ev in catalog}
    for (tier, eid), times in sorted(index.items()):
        event = events[eid]
        start, end = event['start'], event['end']
        checks = (start + 24 * HOUR, start + 48 * HOUR, (start + end) // 2)
        if (event.get('t1500') not in (0, 1) or checks[1] >= end
                or not all(t in times for t in checks)):
            continue
        rows = [times[t] for t in checks]
        mid = rows[-1]
        current = speed[rows]
        final = float(dataset['final'][mid])
        if (not np.all(np.isfinite(current) & (current > 0)) or not np.isfinite(month[mid])
                or not np.isfinite(final) or final <= 0 or not np.isfinite(pt[mid])
                or not 0 < progress[mid] <= .5):
            continue
        duration = (end - start) / HOUR
        # The final label enters only the two retrospective comparison targets.
        yield dict(id=eid, tier=tier, mode=event['type'], era=event['t1500'],
                   start=start, end=end, speeds=current, month_end=bool(month[mid] > 0),
                   final_speed=final/duration,
                   remaining_speed=(final-pt[mid])/(duration*(1-progress[mid])))


def agreement(pairs):
    """Exclude any tied comparison from all three checkpoint denominators."""
    wins = np.zeros(3, dtype=int)
    used, remaining_wins, remaining_pairs = set(), 0, 0
    n = 0
    for a,b in pairs:
        diff = a['speeds'] - b['speeds']
        final = a['final_speed'] - b['final_speed']
        if not final or np.any(diff == 0):
            continue
        used.update((a['id'], b['id']))
        wins += diff * final > 0
        n += 1
        remaining = a['remaining_speed'] - b['remaining_speed']
        if remaining:
            remaining_wins += int(diff[-1] * remaining > 0)
            remaining_pairs += 1
    return {
        'events': len(used), 'pairs': n, 'ties_excluded': len(pairs)-n,
        'final': {name: {'correct': int(k), 'pct': round(100*int(k)/n, 2) if n else None}
                  for name,k in zip(CHECKPOINTS, wins)},
        'half_vs_remaining': {'correct': remaining_wins, 'pairs': remaining_pairs,
                              'pct': round(100*remaining_wins/remaining_pairs, 2)
                              if remaining_pairs else None},
    }


def report(dataset, catalog):
    by_tier = defaultdict(list)
    for row in samples(dataset, catalog):
        by_tier[row['tier']].append(row)
    result = {}
    for tier, rows in sorted(by_tier.items()):
        pairs = [(a,b) for a,b in combinations(rows,2)
                 if a['mode'] == b['mode'] and a['era'] == b['era']
                 and max(a['start'], b['start']) > min(a['end'], b['end'])]
        result[str(tier)] = {
            'eligible_events': len(rows),
            'month_end_event_ids': [row['id'] for row in rows if row['month_end']],
            'all': agreement(pairs),
            'month_end': {name: agreement([(a,b) for a,b in pairs
                           if int(a['month_end'])+int(b['month_end']) == count])
                          for count,name in enumerate(('neither', 'one', 'both'))},
        }
    return {
        'method': '同档、同玩法、同 T1500 规则且时间不重叠。每对活动均有开场 24h、48h 和半程的有效样本。'
                  '比较截至各时点的累计平均时速大小顺序与最终 PT 除以总时长的顺序。'
                  '任一时点或最终时速相等时整对剔除。half_vs_remaining 只比较半程与其后时速的顺序。',
        'month_end': '两期活动中有几期在半程之后覆盖国服月榜最后 48 小时。',
        'limits': '同一期可能出现在多组配对中。一致率只描述相对强弱，不能等同于结榜 PT 预测精度或月末因果效应。',
        'tiers': result,
    }


def main():
    catalog = json.loads((ROOT/'events.json').read_bytes())
    with np.load(ROOT/'data/training.npz', allow_pickle=False) as data:
        result = report(data, catalog)
    target = ROOT/'outputs/heat_check.json'
    target.parent.mkdir(exist_ok=True)
    target.write_text(json.dumps(result, indent=2, ensure_ascii=False, allow_nan=False)+'\n', encoding='utf8')
    print('tier    events pairs   24h%   48h%  half%')
    for tier, row in result['tiers'].items():
        s = row['all']
        rates = ' '.join(str(v['pct'] if v['pct'] is not None else '-').rjust(6) for v in s['final'].values())
        print(f"T{tier:<6} {s['events']:>5} {s['pairs']:>5} {rates}")


if __name__ == '__main__':
    main()
