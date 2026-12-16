"""Exercise the read-only service on an ephemeral loopback port with a fake clock."""
from __future__ import annotations

import asyncio
import unittest
from contextlib import ExitStack
from unittest.mock import AsyncMock, patch

from aiohttp.test_utils import TestClient, TestServer

import board
import server


STEP = 30 * 60_000
NOW = 1_800_000_000_000
EVENT = dict(id=432, start=NOW-48*STEP, end=NOW+10*STEP, name='测试活动', type='versus')
TIERS = [20, 50, 100, 500, 1000, 1500, 2000]


def sample(at=NOW):
    rows = []
    for tier in TIERS:
        current = 10_000-tier
        future = [dict(time=t, ep=current+i*100)
                  for i,t in enumerate(range(at+STEP, EVENT['end']+1, STEP), 1)]
        pred = future[-1]['ep']
        rows.append(dict(tier=tier, low=pred-100, high=pred+200, current=current,
                         prediction=pred, observedUntil=at, speed1h=200, source='star',
                         actual=[dict(time=at,ep=current)],cutoffs=future,
                         history=[dict(time=at,ep=pred)]))
    return dict(result=True, server=3, id=432, eventId=432, name=EVENT['name'],
                startAt=EVENT['start'], endAt=EVENT['end'], mode=EVENT['type'],
                asOf=at, tiers=rows, unavailable=[])


class FakeService(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        mock = lambda module, name, **options: stack.enter_context(patch.object(module,name,**options))
        self.clock = mock(server.collect, 'now_ms', return_value=NOW)
        self.events = mock(server.collect, 'events', return_value=[EVENT])
        self.data = sample()
        self.load = mock(board, 'load', return_value=self.data)
        self.build = mock(board, 'build', return_value=self.data)
        self.fetch = mock(server, 'feed_once')
        self.art = mock(server, 'artwork')
        self.write = mock(board, 'write_file', side_effect=AssertionError('unexpected disk write'))


class ReadOnlyApiTests(FakeService):
    async def asyncSetUp(self):
        self.service = server.Service(offline=True)
        app = server.make_app(self.service)
        self.client = TestClient(TestServer(app, host='127.0.0.1'))
        self.addAsyncCleanup(self.client.close)
        await self.client.start_server()

    async def get(self, path, status=200):
        async with self.client.get(path) as response:
            self.assertEqual(response.status, status, path)
            self.assertIn('no-store', response.headers['Cache-Control'])
            result = await response.json()
            self.assertIs(result['result'], status==200)
            return result

    async def test_current_board_and_bot_curves(self):
        current = await self.get('/api/current?server=3')
        self.assertEqual(current['event']['id'],432)
        self.assertEqual(current['tiers'],TIERS)
        self.assertEqual(current['status'],'ready')
        self.assertTrue(current['offline'])
        self.assertEqual(await self.get('/api/board?server=3&id=432'), self.data)
        for row in self.data['tiers']:
            tier = row['tier']
            data = await self.get(f'/api/predict?server=3&id=432&tier={tier}')
            self.assertEqual((data['server'],data['id'],data['eventId'],data['tier']),(3,432,432,tier))
            self.assertEqual(data['startAt'],EVENT['start'])
            self.assertEqual(data['endAt'],EVENT['end'])
            self.assertEqual(data['prediction'],row['prediction'])
            self.assertNotIn('actual',data)
            self.assertEqual(data['cutoffs'],row['cutoffs'])
            self.assertEqual(data['history'],row['history'])
        compat = await self.get('/api/tracker/data?server=3&event=432&tier=1000')
        self.assertEqual(compat, await self.get('/api/predict?server=3&eventId=432&tier=1000'))
        self.fetch.assert_not_called()
        self.write.assert_not_called()

    async def test_never_serve_outside_the_current_event(self):
        with patch.object(board,'tsugu') as lookup:
            for now in (EVENT['start']-1, EVENT['end'], EVENT['end']+1):
                self.clock.return_value = now
                current = await self.get('/api/current?server=3')
                self.assertEqual(current['status'],'idle')
                self.assertIsNone(current['event'])
                for path in ('board','predict','artwork'):
                    await self.get(f'/api/{path}?server=3&id=432&tier=1000',404)
            self.clock.return_value = EVENT['start']
            self.assertEqual((await self.get('/api/current?server=3'))['status'],'early')
            await self.get('/api/predict?server=3&id=432&tier=1000',503)
            lookup.assert_not_called()
        self.clock.return_value = NOW+board.MAX_AGE_MS
        await self.get('/api/predict?server=3&id=432&tier=1000')
        self.clock.return_value += 1
        await self.get('/api/predict?server=3&id=432&tier=1000',503)
        self.clock.return_value = NOW
        self.service.published = dict(self.data,endAt=EVENT['end']+1)
        await self.get('/api/board?server=3&id=432',503)
        self.service.catalog = [dict(EVENT,id=433)]
        await self.get('/api/predict?server=3&id=432&tier=1000',404)
        await self.get('/api/predict?server=3&id=433&tier=1000',503)

    async def test_only_issues_from_hour_24_are_served(self):
        self.clock.return_value = NOW-1
        self.service.published = sample(NOW-1)
        self.assertEqual((await self.get('/api/current?server=3'))['status'],'early')
        for path in ('board','predict','tracker/data'):
            await self.get(f'/api/{path}?server=3&id=432&tier=500',503)
        self.clock.return_value = NOW
        await self.get('/api/predict?server=3&id=432&tier=500',503)
        self.service.published = self.data
        self.assertEqual((await self.get('/api/current?server=3'))['status'],'ready')
        await self.get('/api/predict?server=3&id=432&tier=500')

    async def test_parameters_and_methods(self):
        path = '/api/predict?server=3&id=432&tier=1000'
        for extra in ('&server=3','&tier=20','&id=432','&eventId=431','&event=432'):
            await self.get(path+extra,400)
        for query in ('id=432&tier=20','server=3&tier=20','server=3&id=432',
                      'server=3&id=xxx&tier=20','server=3&id=432&tier=1.5'):
            await self.get('/api/predict?'+query,400)
        for query in ('server=0&id=432&tier=20','server=3&id=433&tier=20',
                      'server=3&id=432&tier=10','server=3&id=432&tier=3000'):
            await self.get('/api/predict?'+query,404)
        async with self.client.post(path) as r:
            self.assertEqual(r.status,405)
        for url in ('/outputs/model.joblib','/data/training.npz','/server.py'):
            async with self.client.get(url) as r:
                self.assertEqual(r.status,404)
        self.fetch.assert_not_called()
        self.write.assert_not_called()

    async def test_offline_and_missing_tier(self):
        await self.service.tick()
        self.fetch.assert_not_called()
        self.art.assert_not_called()
        self.write.assert_not_called()
        self.service.published = dict(self.data,tiers=self.data['tiers'][:-1],unavailable=[2000])
        await self.get('/api/predict?server=3&id=432&tier=2000',404)
        await self.get('/api/predict?server=3&id=432&tier=1500')


class PeriodicTests(FakeService):
    def test_half_hour_boundaries(self):
        self.assertEqual(server.STEP,STEP)
        self.assertEqual(server.next_tick(NOW-1),NOW)
        self.assertEqual(server.next_tick(NOW),NOW+STEP)
        self.assertEqual(server.next_tick(NOW+STEP-1),NOW+STEP)
        self.assertEqual(server.next_tick(NOW+STEP),NOW+2*STEP)

    async def test_first_day_collects_without_loading_or_building_predictions(self):
        svc = server.Service()
        self.clock.return_value = NOW-1
        svc.load_initial()
        await svc.tick()
        self.fetch.assert_called_once()
        self.load.assert_not_called()
        self.build.assert_not_called()
        self.clock.return_value = NOW
        await svc.tick()
        self.build.assert_called_once()
        self.assertEqual(svc.status(NOW)['status'],'ready')

    async def test_failure_keeps_valid_data_and_recovers(self):
        svc = server.Service()
        svc.published = self.data
        self.clock.return_value += STEP
        self.fetch.side_effect = OSError('test upstream unavailable')
        with self.assertLogs(server.LOG,level='ERROR'):
            await svc.tick()
        self.assertTrue(svc.failed)
        self.assertFalse(svc.refreshing)
        self.assertIs(svc.snapshot(EVENT,NOW+STEP),self.data)
        self.fetch.side_effect = None
        self.build.return_value = sample(NOW+STEP)
        await svc.tick()
        self.assertFalse(svc.failed)
        self.assertEqual(svc.status(NOW+STEP)['asOf'],NOW+STEP)
        self.clock.return_value = EVENT['end']
        await svc.tick()
        self.assertIsNone(svc.published)
        self.build.assert_called_once()

    async def test_restart_same_slot_and_retry_deadline(self):
        svc = server.Service()
        svc.published = self.data
        self.clock.return_value = NOW+1
        # Stop the loop at the first sleep without a real timer or network.
        with patch.object(server.asyncio,'sleep',new=AsyncMock(side_effect=asyncio.CancelledError)):
            with self.assertRaises(asyncio.CancelledError):
                await svc.schedule()
            self.assertEqual(svc.due,NOW+STEP)
            self.fetch.assert_not_called()
            self.clock.return_value = NOW+STEP
            self.fetch.side_effect = RuntimeError('test outage')
            with self.assertLogs(server.LOG,level='ERROR'), self.assertRaises(asyncio.CancelledError):
                await svc.schedule()
            self.fetch.assert_called_once()
            self.assertEqual(svc.due,NOW+STEP+5*60_000)


if __name__=='__main__':
    unittest.main()
