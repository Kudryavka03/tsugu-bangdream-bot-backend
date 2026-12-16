"""One-shot CN event ingestion. Optional retraining never uses an open event."""
from __future__ import annotations

import argparse
import io
import json
import subprocess
import sys
from collections import defaultdict
from pathlib import Path
from tempfile import TemporaryDirectory

import joblib
import numpy as np
import requests

import campaigns
import collect
import context_cn
import event_meta
import features
import reference_data
import schedule_cn
import series_data as sd

ROOT = Path(__file__).resolve().parent
DATA = ROOT / 'data'
STATE = DATA / 'feed_state.json'
REPORT = DATA / 'feed_report.json'
MODEL = ROOT / 'outputs/model.joblib'
MINUTE = 60_000
H = collect.H
DELAY = 30 * MINUTE


def save(path, obj):
    collect.write_file(path, json.dumps(obj, ensure_ascii=False, indent=2).encode('utf8'))


def refresh_players():
    response = requests.get(context_cn.UPSTREAM, timeout=20)
    response.raise_for_status()
    context_cn.refresh_participants(io.BytesIO(response.content))
    collect.write_file(context_cn.WORKBOOK, response.content)


def refresh_metadata(state, now, args, warnings):
    # The catalogue loaders validate and atomically replace their local copies.
    # Keep each refresh independent: a missing workbook must not block the tracker.
    due = state.setdefault('next_metadata', {})
    def events():
        remote = DATA / 'events_remote.json'
        previous = remote.stat().st_mtime_ns if remote.exists() else None
        event_meta.refresh_stamps()
        event_meta.build(download=max(args.history+2, 5))
        if not remote.exists() or previous == remote.stat().st_mtime_ns:
            raise ValueError('排期未更新，沿用本地目录')

    def references():
        reference_data.load(ROOT.parent/'cache/bestdori.com/api',DATA,refresh=True)
    for key, action, interval in [('references',references,6*H),
                                  ('events', events, H//2), ('campaigns', lambda: campaigns.build(True), 6*H),
                                  ('participants', refresh_players, 6*H)]:
        if not args.force and now < due.get(key,0):
            continue
        try:
            action()
            due[key] = (now//interval+1)*interval
        except Exception as exc:
            warnings.append(f'{key} 更新失败，保留已有记录。{exc}')
            due[key] = now+15*MINUTE


def select(catalog, now, depth, ids=None):
    started = sorted((e for e in catalog if e['start']<=now), key=lambda e:e['start'], reverse=True)
    if ids:
        chosen = [e for e in started if e['id'] in ids]
        missing = sorted(set(ids)-{e['id'] for e in chosen})
        if missing:
            raise ValueError(f'国服未开场或无排期的活动 {missing}')
        return chosen
    active = [e for e in started if e['end']>now]
    if any(not e.get('schedule_estimated') for e in active):
        active = [e for e in active if not e.get('schedule_estimated')]
    closed = sorted((e for e in started if e['end']<=now),key=lambda e:e['end'],reverse=True)
    return active + closed[:depth]


def baseline(path):
    """Prefer the deployed artifact. Legacy bundles only have their training archive."""
    result = defaultdict(dict)
    if MODEL.is_file():
        bundle = joblib.load(MODEL)
        labels = bundle.get('trained_labels')
        if labels is not None:
            for (eid,tier),score in labels.items():
                result[int(eid)][int(tier)] = int(score)
            return result,bundle.get('signatures',{})
    if path.exists():
        with np.load(path, allow_pickle=False) as d:
            for event,tier,score in zip(d['eid'],d['tier'],d['final']):
                result[int(event)][int(tier)] = int(score)
    return result,{}


def due_for(event,row,last,now):
    end = event['end']
    if now<end:
        period = MINUTE if row else 10*MINUTE
        return last<event['start'] or now-last>=period
    if last<end and now<end+DELAY:
        return not row or not row['final_pt']
    # Recheck all supported sources after 30 min, then once more after 24 h.
    # The latter also catches delayed T10 snapshots and post-close removals.
    if last and (last<end+DELAY<=now or last<end+24*H<=now):
        return True
    if end+DELAY<=now<end+48*H:
        checkpoint = end+(24*H if now>=end+24*H else DELAY)
        if last<checkpoint:
            return True
    if not row or not row['final_pt'] or row['samples']<6:
        interval = 15*MINUTE if now<end+2*H else H if now<end+48*H else 24*H
        return now-last>=interval
    return False


def inspect(event,tiers,now):
    arrays,rows = sd.assemble(event,now)
    labels,missing,flags,stale = {},[],{},[]
    for tier in sorted(tiers):
        row = rows.get(tier)
        if row and row['flags']:
            flags[tier] = row['flags']
        if not row or row['samples']<6 or (event['end']<=now and not row['final_pt']):
            missing.append(tier)
        elif event['end']>now and now-arrays[tier][-1,0]>features.MAX_AGE_MIN*MINUTE:
            stale.append(tier)
        elif row['final_pt']:
            labels[tier] = row['final_pt']
    return rows, dict(labels=labels,missing=missing,flags=flags,stale=stale,
                      fingerprint=features.signature(sd.series(arrays),labels))


def plan(selected,state,now,force):
    tiers = defaultdict(list)
    for event,tier,_,_ in collect.plan(selected,len(selected),len(selected)):
        tiers[event['id']].append(tier)
    jobs, before = [],{}
    for e in selected:
        eid = e['id']
        rows, before[eid] = inspect(e,tiers[eid],now)
        for tier in tiers[eid]:
            last = state.get('checked',{}).get(f'{eid}/{tier}',0)
            if force or due_for(e,rows.get(tier),last,now):
                jobs.append((e,tier,force or now>=e['end'],True))
    return jobs,tiers,before


def command(*argv):
    subprocess.run([sys.executable,'-B','-X','utf8',*argv],cwd=ROOT,check=True)


def score_settled():
    import journal
    return journal.score_settled()


def retrain():
    # model.py replaces its model atomically, but the derived training archive
    # and metrics are written earlier. Restore them if a later step fails.
    paths = [DATA/'training.npz', DATA/'coverage.csv', MODEL,
             ROOT/'outputs/backtest.csv',ROOT/'outputs/metrics.json']
    with TemporaryDirectory(dir=ROOT) as temp:
        backup = {path:Path(temp)/path.name for path in paths if path.exists()}
        for path,copy in backup.items():
            copy.write_bytes(path.read_bytes())
        try:
            command('model.py')
            if not MODEL.exists() or not (DATA/'training.npz').exists():
                raise RuntimeError('训练未生成模型或训练矩阵')
        except BaseException:
            for path in paths:
                if path in backup:
                    backup[path].replace(path)
                else:
                    path.unlink(missing_ok=True)
            raise


def run(args):
    now = collect.now_ms()
    state = json.loads(STATE.read_bytes()) if STATE.exists() else {}
    notes = []
    if not args.offline:
        refresh_metadata(state,now,args,notes)
    catalog = collect.events()
    now = collect.now_ms()
    selected = select(catalog,now,args.history,args.events)
    jobs,tiers,before = plan(selected,state,now,args.force)
    stats = {}
    if jobs and not args.offline:
        stats = dict(collect.sync(jobs,args.workers))
        for e,tier,_,_ in jobs:
            state.setdefault('checked',{})[f"{e['id']}/{tier}"] = now
        if any(not k.endswith(('_ok','_empty')) for k in stats):
            notes.append('有来源请求失败，请检查 data/requests.jsonl。')
    after = collect.now_ms()
    known,signatures = baseline(DATA/'training.npz')
    report = dict(time=sd.iso(after), offline=args.offline, jobs=len(jobs), requests=stats,
                  events={}, warnings=notes, trained=False, forecast=None)
    dirty = state.setdefault('pending',{})
    seen = state.setdefault('trained',{})
    ready = {}
    for event in selected:
        eid,key = event['id'],str(event['id'])
        entry = before[eid] if args.offline or not jobs else inspect(event,tiers[eid],after)[1]
        status = 'open' if after<event['end'] else 'waiting' if after<event['end']+DELAY else 'closed'
        report['events'][key] = dict(status=status,schedule_estimated=bool(event.get('schedule_estimated')),**entry)
        if event.get('schedule_estimated'):
            notes.append(f"#{eid} 国服排期待确认，参考日服顺序和时长，仅使用国服实测，不参与训练。")
        if status!='closed' or event.get('schedule_estimated') or not entry['labels']:
            continue
        ready[key] = entry['fingerprint']
        if key in signatures:
            changed = signatures[key]!=ready[key]
        else:
            changed = seen.get(key,before[eid]['fingerprint'])!=ready[key] or known.get(eid)!=entry['labels']
        if changed or not MODEL.exists():
            dirty[key] = ready[key]
        else:
            dirty.pop(key,None)

    # The trainer scans all raw files, so defer globally even for --events.
    defer = any(0<=after-e['end']<DELAY for e in catalog)
    report['pending'] = sorted(map(int,dirty))
    report['waiting_for_settlement'] = defer
    if args.offline:
        return report
    save(STATE,state)
    save(REPORT,report)
    report['live_accuracy'] = score_settled().get('all')
    if args.train and dirty and not defer:
        retrain()
        seen.update(dirty)
        seen.update(ready)
        dirty.clear()
        report.update(trained=True,pending=[])
        save(STATE,state)
        save(REPORT,report)

    if args.forecast:
        active = schedule_cn.prefer_current(selected,after)
        if not active:
            notes.append('所选范围内没有正在进行的国服活动。')
        elif after<active['start']+schedule_cn.FORECAST_DELAY:
            notes.append('开场未满 24 小时，本轮只采集。')
        elif not MODEL.is_file():
            notes.append('本地暂无模型，请先训练。')
        else:
            row = report['events'][str(active['id'])]
            if set(tiers[active['id']]) - set(row['stale']) - set(row['missing']):
                command('forecast.py','--event',str(active['id']))
                report['forecast'] = active['id']
            else:
                notes.append('没有足够新鲜的档线，本轮跳过预测。')
    save(REPORT,report)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--offline',action='store_true',help='只读检查，不联网也不写文件')
    parser.add_argument('--history',type=int,default=3,help='回补最近 N 期已结束活动，默认 3')
    parser.add_argument('--events',nargs='+',type=int,help='仅处理指定的已开场活动 ID')
    parser.add_argument('--force',action='store_true',help='无视缓存时间，逐档刷新所有支持的源')
    parser.add_argument('--workers',type=int,choices=range(1,7),default=4)
    parser.add_argument('--train',action='store_true',help='结榜满 30 分钟，有有效训练数据变化时重训')
    parser.add_argument('--forecast',action='store_true',help='开场满 24 小时后开始预测')
    args = parser.parse_args()
    if args.history<0 or (args.offline and (args.train or args.forecast)):
        parser.error('--history 不能为负，--offline 不可与 --train、--forecast 混用')
    try:
        report = run(args)
    except (ValueError,RuntimeError,OSError,subprocess.CalledProcessError) as exc:
        parser.exit(1,f'{exc}\n')
    print(report['time'],'待采集档数' if args.offline else '本次采集档数',report['jobs'])
    for eid,row in report['events'].items():
        print(f"#{eid} {row['status']}  有效结算 {len(row['labels'])}  缺失或不足 {row['missing']}  过期 {row['stale']}  需核对 {row['flags']}")
    for warning in report['warnings']:
        print(warning)
    if report.get('live_accuracy',{}):
        score = report['live_accuracy']
        if score['n']:
            print('已核验实盘',score['events'],'期，平均绝对百分比误差',score['mape_pct'],'%')
    if report['trained']:
        print('已重新训练。')
    elif report['waiting_for_settlement']:
        print('结榜不足 30 分钟，请稍后复查。')
    elif report['pending']:
        print('有新增或修订的结算记录，请运行 python feed.py --train。', report['pending'])
    else:
        print('所选范围内尚无新增有效结算记录。')


if __name__=='__main__':
    main()
