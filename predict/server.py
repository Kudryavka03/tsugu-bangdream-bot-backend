"""Single-process HTTP host, read-only TS API and half-hour forecast worker."""
from __future__ import annotations

import argparse
import asyncio
import contextlib
import json
import logging
import os
from pathlib import Path
import re
import subprocess
import sys

from aiohttp import web
import requests

import board
import collect
import schedule_cn

ROOT = Path(__file__).resolve().parent
WEB = ROOT/'web'
ART = ROOT/'data/artwork'
STEP = 1_800_000
LOG = logging.getLogger('tsugu.forecast')
CN = 3


def next_tick(now):
    return (now//STEP+1)*STEP


def active(catalog, now):
    return schedule_cn.prefer_current(catalog,now)


def artwork(event):
    """Use the same public card resource as Tsugu; failure leaves a neutral banner."""
    eid = event['id']
    dest = ART/f'{eid}.png'
    if dest.exists():
        return
    api = ROOT.parent/'cache/bestdori.com/api'
    try:
        for index in (ROOT/'data/events_remote.json',api/'events/all.6.json'):
            if index.exists():
                raw = json.loads(index.read_bytes()).get(str(eid))
                if raw and raw.get('members'):
                    break
        else:
            return
        card = str(min(raw['members'],key=lambda m:m['seq'])['situationId'])
        if not card.isdecimal():
            return
        cards = api/'cards/all.5.json'
        refreshed = ROOT/'data/reference/cards/all.5.json'
        if refreshed.is_file():
            cards = refreshed
        entry = json.loads(cards.read_bytes()).get(card) if cards.exists() else None
        if not entry:
            response = requests.get(f'https://bestdori.com/api/cards/{card}.json',timeout=8)
            response.raise_for_status()
            entry = response.json()
        key = entry['resourceSetName']
        if not re.fullmatch(r'res\d+',key):
            return
        path = f'assets/jp/characters/resourceset/{key}_rip/card_after_training.png'
        local = api.parent/path
        if local.is_file():
            payload = local.read_bytes()
        else:
            response = requests.get('https://bestdori.com/'+path,timeout=10)
            response.raise_for_status()
            payload = response.content
        if payload.startswith(b'\x89PNG\r\n\x1a\n') and len(payload)<8_000_000:
            collect.write_file(dest,payload)
    except (KeyError,TypeError,OSError,ValueError) as exc:
        LOG.warning('Artwork unavailable for event %s: %s',eid,exc)


def feed_once():
    # Separate process: HTTP stays responsive during network calls and model training.
    subprocess.run([sys.executable,'-B','-X','utf8',str(ROOT/'feed.py'),'--train','--forecast'],
                   cwd=ROOT,check=True,timeout=1200,
                   creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))


class Service:
    def __init__(self,offline=False):
        self.offline = offline
        self.catalog = collect.events()
        self.published = None
        self.refreshing = False
        self.failed = False
        self.due = None
        self.last_run = None

    def snapshot(self,event,now):
        data = self.published
        if not event or not data:
            return None
        if (data['server']!=CN or data['id']!=event['id'] or data['startAt']!=event['start']
                or data['endAt']!=event['end']
                or not board.is_active(event['start'],event['end'],data['asOf'],now)):
            return None
        return data

    def load_initial(self):
        now = collect.now_ms()
        event = active(self.catalog,now)
        if event and now >= event['start'] + schedule_cn.FORECAST_DELAY:
            self.published = board.load(CN,event['id'])
            try:
                previous = self.snapshot(event,now)
                self.published = board.build(event,now,publish=not self.offline,
                                             min_asof=previous['asOf'] if previous else 0)
            except (ValueError,OSError) as exc:
                LOG.info('No new complete run to import: %s',exc)

    async def tick(self):
        if self.refreshing or self.offline:
            return
        self.refreshing = True
        self.failed = False
        try:
            await asyncio.to_thread(feed_once)
            self.catalog = await asyncio.to_thread(collect.events)
            now = collect.now_ms()
            event = active(self.catalog,now)
            if not event:
                self.published = None
            else:
                if now >= event['start']+schedule_cn.FORECAST_DELAY:
                    data = await asyncio.to_thread(board.build,event,now,min_asof=(now//STEP)*STEP)
                    if data['asOf']//STEP < now//STEP:
                        raise ValueError('No new prediction in current half hour')
                    self.published = data
                    LOG.info('Published server=%s id=%s tiers=%s',CN,event['id'],
                             [r['tier'] for r in data['tiers']])
                await asyncio.to_thread(artwork,event)
        except Exception:
            self.failed = True
            LOG.exception('Update failed. Keeping last valid snapshot.')
        finally:
            self.last_run = collect.now_ms()
            self.refreshing = False

    async def schedule(self):
        now = collect.now_ms()
        data = self.snapshot(active(self.catalog,now),now)
        # Restarting within a slot reuses the last complete publication.
        self.due = next_tick(now) if data and data['asOf']//STEP==now//STEP else now
        if data and self.due>now:
            await asyncio.to_thread(artwork,active(self.catalog,now))
        while True:
            now = collect.now_ms()
            if now < self.due:
                await asyncio.sleep(min(30,(self.due-now)/1000))
                continue
            self.due = next_tick(now)
            await self.tick()
            if self.failed:
                self.due = min(self.due,collect.now_ms()+5*60_000)

    def status(self,now):
        event = active(self.catalog,now)
        ready = self.snapshot(event,now)
        status = ('ready' if ready else 'idle' if not event else
                  'early' if now<event['start']+schedule_cn.FORECAST_DELAY else
                  'updating' if self.refreshing else 'unavailable')
        return dict(result=True,server=CN,now=now,status=status,refreshing=self.refreshing,
                    nextUpdate=self.due,offline=self.offline,failed=self.failed,lastRun=self.last_run,
                    asOf=ready['asOf'] if ready else None,tiers=list(board.TIERS),
                    event=dict(id=event['id'],name=event['name'],mode=event['type'],
                               scheduleEstimated=bool(event.get('schedule_estimated')),
                               startAt=event['start'],endAt=event['end']) if event else None)


SERVICE = web.AppKey('service',Service)


def reply(obj,status=200):
    res = web.json_response(obj,status=status,dumps=lambda data:json.dumps(
        data,ensure_ascii=False,allow_nan=False,separators=(',',':')))
    res.headers['Cache-Control'] = 'no-store'
    res.enable_compression()
    return res


def error(code,status=400):
    return reply(dict(result=False,error=code),status)


def integer(request,*names):
    raw = [value for name in names for value in request.query.getall(name,[])]
    if len(raw)!=1 or not re.fullmatch('[0-9]{1,9}',raw[0]):
        raise ValueError
    return int(raw[0])


async def api(request):
    service = request.app[SERVICE]
    now = collect.now_ms()
    if request.path=='/api/health':
        return reply(service.status(now))
    try:
        server = integer(request,'server')
        if server!=CN:
            return error('unsupported_server',404)
        if request.path=='/api/current':
            return reply(service.status(now))
        eid = integer(request,'id','event','eventId')
        tier = integer(request,'tier') if request.path in ('/api/predict','/api/tracker/data') else None
    except ValueError:
        return error('invalid_parameters')
    event = active(service.catalog,now)
    if not event or eid!=event['id']:
        return error('not_current',404)
    if request.path=='/api/artwork':
        path = ART/f'{eid}.png'
        if not path.is_file():
            return error('no_artwork',404)
        return web.FileResponse(path,headers={'Cache-Control':'public,max-age=3600'})
    if tier is not None and tier not in board.TIERS:
        return error('unsupported_tier',404)
    data = service.snapshot(event,now)
    if not data:
        return error('no_fresh_forecast',503)
    if tier is None:
        return reply(data)
    prediction = board.tsugu(data,tier,now)
    return reply(prediction) if prediction else error('no_tier_data',404)


@web.middleware
async def headers(request,handler):
    response = await handler(request)
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers['Referrer-Policy'] = 'no-referrer'
    response.headers['Content-Security-Policy'] = ("default-src 'self'; object-src 'none'; "
        "base-uri 'none'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'")
    return response


async def files(request):
    # Never expose the working directory, raw snapshots or the joblib model.
    name = 'index.html' if request.path=='/' else request.path[1:]
    if not (WEB/name).is_file():
        raise web.HTTPNotFound()
    return web.FileResponse(WEB/name,headers={'Cache-Control':'no-cache'})


def make_app(service=None):
    app = web.Application(middlewares=[headers])
    service = service or Service()
    app[SERVICE] = service
    for route in ('/api/health','/api/current','/api/board','/api/predict','/api/tracker/data','/api/artwork'):
        app.router.add_get(route,api)
    for route in ('/','/index.html','/app.js','/style.css','/logo.svg'):
        app.router.add_get(route,files)
    async def lifecycle(app):
        await asyncio.to_thread(service.load_initial)
        task = None if service.offline else asyncio.create_task(service.schedule())
        yield
        if task:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
    app.cleanup_ctx.append(lifecycle)
    return app


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host',default=os.getenv('PREDICT_HOST','0.0.0.0'))
    parser.add_argument('--port',type=int,default=int(os.getenv('PREDICT_PORT','80')))
    parser.add_argument('--offline',action='store_true',help='serve cached snapshots without starting the worker')
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO,format='%(asctime)s %(levelname)s %(message)s')
    web.run_app(make_app(Service(args.offline)),host=args.host,port=args.port,access_log=None)
