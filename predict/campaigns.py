"""CN in-game promotions known by prediction time, from Bestdori catalogues.

Only the scheduled start counts as evidence of publication. Multiple promotions
in the same category contribute their union, not a sum of duplicate durations.
"""
from __future__ import annotations

import argparse
from bisect import bisect_right
from functools import lru_cache
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parent
TABLE = ROOT / 'campaigns.json'
TAGS = {
    'anniversary': r'周年|anniversary',
    'collab': r'联动|合作纪念|コラボ|collab',
    'anime': r'动画|剧场版|劇場版|アニメ|anime',
    'festival': r'庆典|黄金周|夏之律动|新春|春节|圣诞|元旦|クリスマス|ゴールデンウィーク|正月',
}
KEYS = (*TAGS, 'free10', 'fes', 'limited')
SOURCES = ('loginCampaigns', 'gacha')


def cn(entry, field):
    values = entry.get(field)
    return values[3] if isinstance(values, list) and len(values)>3 else None


def classify(entry, source):
    key = 'caption' if source == 'loginCampaigns' else 'gachaName'
    title = cn(entry,key) or (entry.get(key) or [None])[0] or ''
    tags = [key for key, pattern in TAGS.items() if re.search(pattern, title, re.I)]
    if source == 'gacha':
        kind = entry.get('type')
        if kind == 'free' and re.search(r'(?:10|十)\s*[连連]', title):
            tags.append('free10')
        if kind in ('dreamfes', 'kirafes'):
            tags.append('fes')
        if kind == 'limited':
            tags.append('limited')
    return tags


def extract(source, raw):
    result = []
    for key, entry in raw.items():
        start, end = int(cn(entry, 'publishedAt') or 0), int(cn(entry, 'closedAt') or 0)
        if not 10**12 < start < end:
            continue
        tags = classify(entry, source)
        if tags:
            result.append([start, end, source, int(key), tags])
    return sorted(result)


def _save(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix('.json.part')
    tmp.write_bytes(content)
    tmp.replace(path)


def build(refresh=False):
    indexed = {s:{} for s in SOURCES}
    if TABLE.exists():
        for record in json.loads(TABLE.read_bytes())['records']:
            indexed[record[2]][record[3]] = record
    for source in SOURCES:
        filename = f'{source}/all.5.json'
        saved = ROOT/'data'/f'{source}_remote.json'
        for local in (ROOT.parent/'cache/bestdori.com/api'/filename, saved):
            if local.exists():
                rows = extract(source, json.loads(local.read_bytes()))
                indexed[source].update({row[3]:row for row in rows})
        if refresh:
            import requests
            try:
                r = requests.get('https://bestdori.com/api/'+filename,timeout=15)
                r.raise_for_status()
                payload = r.content
                rows = extract(source, json.loads(payload))
                if not rows or not indexed[source].keys() <= {row[3] for row in rows}:
                    raise ValueError('incomplete CN catalogue')
                _save(saved, payload)
                indexed[source] = {r[3]:r for r in rows}
            except (OSError, ValueError, TypeError, AttributeError) as exc:
                print('Keeping local records:',source,exc,file=sys.stderr)
        if not indexed[source]:
            raise ValueError(f'No records for {source}. Use --refresh.')
    records = sorted(r for group in indexed.values() for r in group.values())
    output = {'source':'https://bestdori.com/api/{catalogue}/all.5.json',
              'columns':['publishedAt[3]','closedAt[3]','catalogue','id','tags'],
              'records':records}
    _save(TABLE,json.dumps(output,separators=(',',':')).encode())
    _read.cache_clear()
    return {name:len(items) for name,items in indexed.items()}


@lru_cache(maxsize=1)
def _read():
    rows = json.loads(TABLE.read_bytes())['records']
    return [r[0] for r in rows], rows


def _coverage(spans, start, end):
    if end <= start:
        return 0.
    # Spans arrive ordered by publication. Merge overlaps by moving a cursor.
    total, cursor = 0, start
    for left,right in spans:
        total += max(0,min(end,right)-max(cursor,left))
        cursor = max(cursor,right)
    return total/(end-start)


def features(event, asof):
    """Fraction of elapsed and remaining event time covered by known promotions."""
    start, end = event['start'], event['end']
    if not start <= asof <= end or end<=start:
        raise ValueError('Timestamp outside the prediction event')
    published, records = _read()
    windows = {k:[] for k in KEYS}
    for i in range(bisect_right(published,asof)):
        left,right,_,_,tags = records[i]
        if right<=start:
            continue
        for tag in tags:
            windows[tag].append((left,right))
    data = {f'game_{k}_past':_coverage(windows[k],start,asof) for k in KEYS}
    data.update({f'game_{k}_left':_coverage(windows[k],asof,end) for k in ('free10','fes')})
    return data


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--refresh', action='store_true',help='Fetch updated Bestdori catalogues')
    print(build(parser.parse_args().refresh))
