"""Estimate CN closing PT from live or local streams, independently of the bot."""
from __future__ import annotations

import argparse
import hashlib
from io import BytesIO
from datetime import datetime
import json
import math

import joblib
import numpy as np
from threadpoolctl import threadpool_limits

import collect
import demand
import event_meta
import features
import journal
import reference_data
import schedule_cn
import model
import series_data as sd
from curve import project


def parse_time(value):
    stamp = datetime.fromisoformat(value.replace('Z','+00:00'))
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=sd.CN)
    return int(stamp.timestamp()*1000)


def validate(bundle,event,at):
    if event['id'] in bundle['event_ids'] or event['start'] <= bundle['latest_end']:
        raise ValueError('目标活动落在模型训练期内，请用 outputs/backtest.csv 查看留出回测。')
    if not event['start']<=at<event['end']:
        raise ValueError('预测时间不在该期国服活动内。')
    if at < event['start']+schedule_cn.FORECAST_DELAY:
        raise ValueError('开场未满 24 小时，暂不预测。')


def run(bundle,event,catalog,arrays,at):
    validate(bundle,event,at)
    series = sd.series(arrays)
    common = features.shared(event,catalog,series,at)
    signals = demand.context(event,series,at,bundle.get('history',[]))
    selected, missing = {},{}
    for tier in collect.TIERS:
        if tier==1500 and event['start']<collect.FIRST_T1500:
            continue
        f = features.snapshot(event,series,tier,at,common,signals)
        if not f:
            missing[tier] = '无实测数据或最后采样距预测时点超过 90 分钟'
        elif not bundle['tier_counts'].get(tier):
            missing[tier] = '该档没有训练样本'
        else:
            selected[tier] = f
    if not selected:
        raise ValueError('无有效档线，检查预测时间、区服排期或使用 --live 刷新。')
    x = features.matrix(selected.values(),bundle['columns'])
    with threadpool_limits(limits=4):
        result = np.rint(model.forecast(bundle,x)).astype(np.int64)
    records, curves = [],{}
    for (tier,f),(pred,low,high) in zip(selected.items(),result):
        data = arrays[tier]
        obs = data[data[:,0]<=at]
        last_time,pt,source = map(int,obs[-1])
        future,used = project(bundle,event,tier,last_time,pt,int(pred))
        warnings = []
        if tier<=20:
            warnings.append('前排高波动，有停涨、控分及清榜风险')
        if f['age_min']>35:
            warnings.append('最近数据偏旧')
        if bundle['tier_counts'][tier]<12:
            warnings.append('该档训练期数少于 12')
        if not used:
            warnings.append('缺少同期轨迹，终点间用直线连接')
        speed = f['speed_1h']
        record = dict(tier=tier,observed_at=sd.iso(last_time),current_pt=pt,
                      source=sd.SOURCES[source],speed_1h=round(speed) if math.isfinite(speed) else None,
                      prediction=int(pred),low=int(low),high=int(high),
                      training_events=bundle['tier_counts'][tier],profile_events=used,
                      warnings='；'.join(warnings))
        records.append(record)
        for k in demand.CHECKS:
            v = f['heat_tier_'+k]
            record['heat_'+k] = round(v,4) if math.isfinite(v) else None
        curves[tier] = dict(result=True,server=3,eventId=event['id'],tier=tier,asOf=at,
                            observedUntil=last_time,observedCount=len(obs),endAt=event['end'],
                            prediction=int(pred),cutoffs=[{'time':int(t),'ep':int(p)} for t,p,_ in obs]+future)
    context = dict(model_signals=bundle.get('signals','base'),
                   ordinary_stamps=event.get('ordinary_stamps',[]),
                   stamp_names=event.get('stamp_names',[]),
                   stamp_demand_index=signals['stamp_index'],
                   stamp_history_events=signals['stamp_events'],
                   heat_reference_events=signals['history'],
                   heat={k:v['index'] for k,v in signals['heat'].items()},
                   month_end_hours_left=round(common['cn_month_last48_left']*(event['end']-at)/collect.H,2))
    return records,curves,missing,context


def write_results(folder,event,at,records,curves,missing,context,*,model_id,live):
    report = dict(eventId=event['id'],name=event['name'],server=3,mode=event['type'],
                  model_id=model_id,
                  asOf=sd.iso(at),endAt=sd.iso(event['end']),interval='empirical_80pct',
                  forecasts=records,unavailable=missing,context=context)
    if live:
        journal.save_live(folder,report,at)
    for tier,curve in curves.items():
        collect.write_file(folder/f'ycx{tier}-3.json',json.dumps(curve,separators=(',',':')).encode())
    sd.write_csv(folder/'forecast.csv',records)
    collect.write_file(folder/'forecast.json',json.dumps(report,ensure_ascii=False,indent=2,allow_nan=False).encode('utf8'))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--event',type=int,help='CN event ID, default active event')
    p.add_argument('--tier',type=int,choices=collect.TIERS,help='limit console output only')
    p.add_argument('--all-sources',action='store_true',help='refresh every supported source with --live')
    mode = p.add_mutually_exclusive_group()
    mode.add_argument('--live',action='store_true',help='update observations from upstream')
    mode.add_argument('--at',type=parse_time,help='ISO cutoff, China time if UTC offset omitted')
    args = p.parse_args()
    now = collect.now_ms()
    at = args.at if args.at is not None else now
    if at>now:
        p.error('预测起点不能晚于当前时间。')
    if args.all_sources and not args.live:
        p.error('--all-sources 需与 --live 同时使用。')
    catalog = collect.events()
    if args.live and not any(e['start']<=at<e['end'] for e in catalog):
        reference_data.load(collect.ROOT.parent/'cache/bestdori.com/api',collect.DATA,refresh=True)
        event_meta.refresh_stamps()
        catalog = event_meta.build(download=1)
    matches = [e for e in catalog if e['start']<=at<e['end'] and
               (args.event is None or args.event==e['id'])]
    if not matches:
        p.error('国服在此时间找不到匹配活动，请检查排期或执行 python event_meta.py --refresh --download 1。')
    event = schedule_cn.prefer_current(matches,at)
    if not model.MODEL.exists():
        p.error('缺少训练结果，请先运行 python model.py。')
    # Load only a trusted artifact trained by model.py in this directory.
    artifact = model.MODEL.read_bytes()
    bundle = joblib.load(BytesIO(artifact))
    model_id = bundle.get('estimator','legacy')+'-'+hashlib.sha256(artifact).hexdigest()[:16]
    try:
        validate(bundle,event,at)
        if args.live:
            collect.sync(list(collect.plan([event],1,1,all_sources=args.all_sources,refresh=True)))
            at = collect.now_ms()
        arrays,_ = sd.assemble(event,at)
        records,curves,missing,context = run(bundle,event,catalog,arrays,at)
    except ValueError as exc:
        p.error(str(exc))
    folder = model.OUTPUT/str(event['id'])
    if args.at is not None:
        folder = folder/'replay'/str(at)
    write_results(folder,event,at,records,curves,missing,context,model_id=model_id,live=args.at is None)
    print(event['id'],event['name'],sd.iso(at),'->',sd.iso(event['end']))
    print('普通表情', ' / '.join(context['stamp_names']) or '未知',
          '  同角色历史样本',context['stamp_history_events'],
          '  剩余月末窗口', context['month_end_hours_left'],'小时')
    for k,label in zip(demand.CHECKS,('开场24小时','开场48小时','半程')):
        value = context['heat'].get(k)
        if value is not None:
            print(label, '综合时速相对历史同期',f'{value:.1%}')
    print('Tier       Current      Forecast         Low80        High80  Source')
    for row in records:
        if args.tier and args.tier!=row['tier']:
            continue
        print(f"T{row['tier']:<6} {row['current_pt']:>11,} {row['prediction']:>13,} "
              f"{row['low']:>13,} {row['high']:>13,}  {row['source']}  {row['warnings']}")
    print(folder/'forecast.json')
    if args.tier and args.tier not in curves:
        p.error(missing.get(args.tier,'该活动未开放此档位。'))
    if missing and not args.tier:
        print('Unavailable',sorted(missing))


if __name__ == '__main__':
    main()
