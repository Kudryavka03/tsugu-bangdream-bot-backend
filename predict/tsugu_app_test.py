"""Run from bangdream-predict with its parent on PYTHONPATH. No live downloads."""
import os
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from copy import deepcopy
from tempfile import TemporaryDirectory
from threading import Event
from unittest.mock import Mock, patch

import numpy as np
from fastapi.testclient import TestClient

from data.constants import tier_list_for_event
from predict import tsugu_app
from service.app import app


STEP = 1_800_000
START = 1_800_000_000_000
NOW = START + 60 * STEP + 12_000
END = START + 64 * STEP - 1000
URL = '/api/predict?server=3&id=332&tier=1000'


class TsuguForecastTests(unittest.TestCase):
    def setUp(self):
        event = {'startAt': [None] * 3 + [str(START)], 'endAt': [None] * 3 + [str(END)]}
        self.calendar = self.enterContext(patch.object(tsugu_app.raw, 'get_event_data', return_value={'332': event}))
        self.clock = self.enterContext(patch.object(tsugu_app, 'time_ns', return_value=NOW * 1_000_000))
        self.latest = {
            'issued_at_ms': NOW, 'anchor_at_ms': NOW - STEP - 12_000, 'total_sum_hat': 990,
            'prefix_curve': [{'time': NOW - 12_000, 'ep': 510}, {'time': NOW + STEP - 12_000, 'ep': 600},
                             {'time': END + 1000, 'ep': 990}],
        }
        self.payload = {
            'event_id': 332, 'server': 3, 'tier': 1000, 'latest_slice': self.latest,
            'history': [{'time': NOW - STEP - 12_000, 'ep': 1010, 't0': 55},
                        {'time': NOW - 12_000, 'ep': 975, 't0': 56}],
        }
        # Only the lifecycle test starts the worker, with its downloads stubbed.
        forecasts = Mock()
        self.get = forecasts.get_predictions
        self.get.return_value = self.payload
        self.enterContext(patch.object(app.state, 'forecasts', forecasts, create=True))
        self.client = TestClient(tsugu_app.app)
        self.addCleanup(self.client.close)

    def test_shares_model_without_changing_native_response(self):
        original = deepcopy(self.payload)
        res = self.client.get(URL)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.headers['Cache-Control'], 'no-store')
        self.get.assert_called_once_with(332, 3, 1000)
        self.assertEqual(res.json(), {
            'result': True, 'id': 332, 'eventId': 332, 'server': 3, 'tier': 1000,
            'startAt': START, 'endAt': END, 'asOf': NOW, 'observedUntil': NOW - STEP - 12_000,
            'prediction': 990,
            'history': [{'time': NOW - STEP - 12_000, 'ep': 1010, 't0': 55, 'replay': True},
                        {'time': NOW, 'ep': 990}],
            'cutoffs': [{'time': NOW + STEP - 12_000, 'ep': 600}, {'time': END, 'ep': 990}],
        })
        self.assertEqual(self.client.get('/predictions/332?server=3&tier=1000').json(), original)
        self.assertEqual(self.client.get('/health').json()['status'], 'ok')

    def test_exact_end_and_first_live_issue(self):
        self.latest['prefix_curve'][-1]['time'] = END
        self.payload['history'] = []
        result = self.client.get(URL).json()
        self.assertEqual(result['history'], [{'time': NOW, 'ep': 990}])
        self.assertEqual(result['cutoffs'][-1], {'time': END, 'ep': 990})

    def test_all_native_tiers_are_eligible_and_missing_tiers_do_not_borrow_predictions(self):
        for tier in tier_list_for_event(3, 332):
            with self.subTest(tier=tier):
                self.get.return_value = dict(self.payload, tier=tier)
                res = self.client.get(URL.replace('1000', str(tier)))
                self.assertEqual(res.status_code, 200)
                self.assertEqual(res.json()['tier'], tier)
                self.get.assert_called_with(332, 3, tier)
        self.get.return_value = None
        self.assertEqual(self.client.get(URL.replace('1000', '50000')).status_code, 404)

    def _joint_model(self):
        event = {'start_at': START, 'end_at': END + 1000, 'ranks': np.array([30, 5000, 50000]),
                 'grid_ms': np.arange(START, END + 1001, STEP)}
        cache_root = self.enterContext(TemporaryDirectory())
        with patch('service.conditional_forecasts.ConditionalPredictor') as model:
            model.return_value.model_hash = 'test'
            model.return_value.model.metadata = {'version': 'test'}
            forecasts = tsugu_app.ScheduledForecasts('test.npz', cache_root=cache_root)
        forecasts.predictor.calendar.return_value = event
        forecasts._history = Mock(return_value={
            str(tier): [{'time': NOW - STEP, 'ep': ep}] for tier, ep in [(30, 1200), (5000, 500)]
        })
        forecasts.predictor.predict_at.side_effect = self._infer
        self.enterContext(patch.object(app.state, 'forecasts', forecasts))
        self.metadata = self.enterContext(patch.object(tsugu_app.raw, '_cache_metadata'))
        self.active = self.enterContext(patch.object(tsugu_app.raw, 'get_active_events', return_value=[332]))
        self.download = self.enterContext(patch.object(tsugu_app.raw, 'download_cutoffs'))
        self.enterContext(patch.object(tsugu_app, 'read_observations', return_value={}))
        return forecasts

    @staticmethod
    def _infer(calendar, series, now):
        cut = (now - START) // STEP
        curve = np.array([[1000, 350, 0], [1100, 370, 0], [1200, 410, 0], [1300, 450, 0]])
        return dict(t0=cut, anchor_mask=[True, True, False], anchor=[900, 300, 0], pred_cutoff=curve[cut - 60:],
                    issued_at_ms=now, anchor_at_ms=START + cut * STEP, model_sha256='test')

    def test_lifespan_publishes_on_start_and_every_30_minutes_without_requests(self):
        forecasts = self._joint_model()
        published = Event()
        delays = []
        wait_for_shutdown = forecasts.stop_event.wait

        def advance(seconds):
            delays.append(seconds)
            if len(delays) == 1:
                self.clock.return_value = (NOW + STEP) * 1_000_000
                return False
            published.set()
            return wait_for_shutdown(timeout=5)

        self.enterContext(patch.object(forecasts.stop_event, 'wait', side_effect=advance))
        self.enterContext(patch.object(tsugu_app, 'monotonic', side_effect=[0, 12, 1800, 1804]))
        with ExitStack() as stack:
            with patch.dict(os.environ, MODEL_PATH='test.npz'), patch.object(tsugu_app, 'ScheduledForecasts', return_value=forecasts):
                client = stack.enter_context(TestClient(app))
            self.assertTrue(published.wait(timeout=5))
            self.assertEqual(delays, [1788, 1796])
            self.assertEqual(self.metadata.call_count, 2)
            self.metadata.assert_called_with(force=True)
            self.active.assert_called_with(3, current_time_ms=NOW + STEP)
            self.assertEqual(self.download.call_count, 2)
            self.download.assert_called_with(event_list=[332], server_list=[3], force=True, max_workers=4, prefer_tracker=True)
            self.assertEqual([c.args[2] for c in forecasts.predictor.predict_at.call_args_list], [NOW, NOW + STEP])
            self.assertEqual(client.get(URL.replace('1000', '30')).json()['asOf'], NOW + STEP)
            self.assertEqual(client.get('/health').json()['model'], 'test')
            self.assertEqual(forecasts.predictor.predict_at.call_count, 2)
        self.assertTrue(forecasts.stop_event.is_set())
        self.assertFalse(forecasts.thread.is_alive())

    def test_requests_never_start_inference_and_tiers_keep_their_own_values_and_histories(self):
        forecasts = self._joint_model()
        self.assertEqual(self.client.get(URL.replace('1000', '30')).status_code, 404)
        self.download.assert_not_called()
        forecasts.predictor.predict_at.assert_not_called()
        forecasts._refresh_active()
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(self.client.get, [URL.replace('1000', str(t)) for t in (30, 5000)]))
        self.assertEqual(forecasts.predictor.predict_at.call_count, 1)
        self.assertEqual(forecasts._history.call_count, 1)
        for res, tier, expected in zip(results, (30, 5000), ([1200, 1300], [500, 450])):
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.json()['tier'], tier)
            self.assertEqual([p['ep'] for p in res.json()['history']], expected)
            self.assertEqual(res.json()['cutoffs'][-1], {'time': END, 'ep': expected[-1]})
        self.assertEqual(self.client.get(URL.replace('1000', '50000')).status_code, 404)
        self.assertEqual(forecasts.predictor.predict_at.call_count, 1)

    def test_slow_refresh_does_not_block_queries_or_publish_partial_results(self):
        forecasts = self._joint_model()
        forecasts._refresh_active()
        started, release = Event(), Event()
        later = NOW + STEP - 1000
        self.clock.return_value = later * 1_000_000

        def infer(*args):
            started.set()
            self.assertTrue(release.wait(timeout=5))
            return self._infer(*args)

        forecasts.predictor.predict_at.side_effect = infer
        with ThreadPoolExecutor(max_workers=2) as pool:
            refresh = pool.submit(forecasts._refresh_active)
            try:
                self.assertTrue(started.wait(timeout=5))
                for tier in (30, 5000):
                    hit = pool.submit(self.client.get, URL.replace('1000', str(tier))).result(timeout=2)
                    self.assertEqual(hit.json()['asOf'], NOW)
            finally:
                release.set()
            refresh.result(timeout=5)
        for tier in (30, 5000):
            self.assertEqual(self.client.get(URL.replace('1000', str(tier))).json()['asOf'], later)

    def test_all_tiers_share_fixed_30_minutes_without_reissuing_or_showing_elapsed_points(self):
        forecasts = self._joint_model()
        forecasts._refresh_active()
        first = self.client.get(URL.replace('1000', '30')).json()
        self.assertEqual(first['prediction'], 1300)
        self.assertEqual(first['cutoffs'][0]['time'], START + 61 * STEP)

        self.clock.return_value = (NOW + 30 * 60_000 - 1) * 1_000_000
        hit = self.client.get(URL.replace('1000', '5000')).json()
        self.assertEqual(hit['asOf'], NOW)
        self.assertEqual(hit['observedUntil'], first['observedUntil'])
        self.assertEqual(hit['history'][-1], {'time': NOW, 'ep': 450})
        self.assertEqual(hit['cutoffs'][0], {'time': START + 62 * STEP, 'ep': 370})
        self.assertEqual(hit['cutoffs'][-1], {'time': END, 'ep': 450})
        self.assertEqual(forecasts.predictor.predict_at.call_count, 1)
        self.assertEqual(self.download.call_count, 1)
        self.assertEqual(forecasts._history.call_count, 1)

        self.clock.return_value = (NOW + 30 * 60_000) * 1_000_000
        self.assertEqual(self.client.get(URL.replace('1000', '30')).status_code, 503)
        self.assertEqual(forecasts.predictor.predict_at.call_count, 1)
        forecasts._refresh_active()
        refreshed = self.client.get(URL.replace('1000', '30')).json()
        self.assertEqual(refreshed['asOf'], NOW + STEP)
        self.assertEqual(self.client.get(URL.replace('1000', '5000')).json()['asOf'], NOW + STEP)
        self.assertEqual(forecasts.predictor.predict_at.call_count, 2)

    def test_failed_empty_or_invalid_issues_are_not_published_and_next_tick_recovers(self):
        forecasts = self._joint_model()
        valid = self._infer(None, None, NOW)
        forecasts.predictor.predict_at.side_effect = [
            OSError('temporary failure'), None, dict(valid, anchor_mask=[False] * 3),
            dict(valid, anchor_at_ms=NOW - 75 * 60_000 - 1), dict(valid, pred_cutoff=valid['pred_cutoff'][:-1]), valid,
        ]
        url = URL.replace('1000', '30')
        with self.assertLogs(tsugu_app.logger, 'ERROR'):
            for _ in range(5):
                forecasts._refresh_active()
                self.assertEqual(self.client.get(url).status_code, 404)
        forecasts._refresh_active()
        self.assertEqual(self.client.get(url).status_code, 200)
        self.assertEqual(forecasts.predictor.predict_at.call_count, 6)

    def test_stale_observations_are_rejected_without_foreground_refresh(self):
        forecasts = self._joint_model()
        later = NOW + 15 * 60_000
        forecasts.predictor.predict_at.side_effect = [
            dict(self._infer(None, None, NOW), anchor_at_ms=START + 58 * STEP),
            self._infer(None, None, later),
        ]
        url = URL.replace('1000', '30')
        forecasts._refresh_active()
        self.assertEqual(self.client.get(url).json()['asOf'], NOW)
        self.clock.return_value = later * 1_000_000
        self.assertEqual(self.client.get(url).status_code, 503)
        self.assertEqual(forecasts.predictor.predict_at.call_count, 1)
        forecasts._refresh_active()
        self.assertEqual(self.client.get(url).json()['asOf'], later)
        self.assertEqual(forecasts.predictor.predict_at.call_count, 2)

    def test_no_event_or_first_day_only_downloads_data_for_active_events(self):
        forecasts = self._joint_model()
        self.active.return_value = []
        forecasts._refresh_active()
        self.download.assert_not_called()
        self.active.return_value = [332]
        self.clock.return_value = (START + 48 * STEP - 1) * 1_000_000
        forecasts._refresh_active()
        self.clock.return_value = (START + 48 * STEP + 1) * 1_000_000
        forecasts.predictor.calendar.return_value['start_at'] = START + 2 * STEP
        forecasts._refresh_active()
        self.assertEqual(self.download.call_count, 2)
        forecasts._history.assert_not_called()
        forecasts.predictor.predict_at.assert_not_called()

    def test_cache_is_scoped_to_event_schedule_and_model_and_never_outlives_event(self):
        forecasts = self._joint_model()
        url = URL.replace('1000', '30')
        self.clock.return_value = (END - 10_000) * 1_000_000
        self.calendar.return_value['333'] = deepcopy(self.calendar.return_value['332'])
        forecasts._refresh_active()
        self.assertEqual(self.client.get(url).json()['eventId'], 332)
        self.assertEqual(self.client.get(url.replace('332', '333')).status_code, 404)
        self.calendar.return_value['332']['startAt'][3] = str(START - STEP)
        self.assertEqual(self.client.get(url).status_code, 404)
        forecasts._refresh_active()
        self.assertEqual(self.client.get(url).json()['startAt'], START - STEP)
        self.assertEqual(forecasts.predictor.predict_at.call_count, 2)
        replacement = self._joint_model()
        self.assertEqual(self.client.get(url).status_code, 404)
        replacement._refresh_active()
        self.assertEqual(self.client.get(url).status_code, 200)
        self.clock.return_value = END * 1_000_000
        self.assertEqual(self.client.get(url).status_code, 404)
        self.assertEqual(replacement.predictor.predict_at.call_count, 1)

    def test_rejects_ineligible_queries_before_inference(self):
        for url in (URL.replace('server=3', 'server=0'), URL.replace('332', '331'),
                    URL.replace('1000', '40000'), URL.replace('1000', '999'), URL + '&tier=20'):
            with self.subTest(url=url):
                self.assertIn(self.client.get(url).status_code, (400, 404))
        for now in (START + 48 * STEP - 1, END):
            self.clock.return_value = now * 1_000_000
            self.assertEqual(self.client.get(URL).status_code, 404)
        self.calendar.side_effect = FileNotFoundError
        self.assertEqual(self.client.get(URL).status_code, 503)
        self.get.assert_not_called()

    def test_unavailable_stale_and_inconsistent_forecasts(self):
        for latest in (None, dict(self.latest, prefix_curve=[])):
            self.payload['latest_slice'] = latest
            self.assertEqual(self.client.get(URL).status_code, 404)
        for changes in ({'anchor_at_ms': NOW - 75 * 60_000 - 1}, {'issued_at_ms': NOW + 1},
                        {'prefix_curve': [{'time': END + 2000, 'ep': 990}]}, {'total_sum_hat': 980}):
            with self.subTest(changes=changes):
                self.payload['latest_slice'] = dict(self.latest, **changes)
                res = self.client.get(URL)
                self.assertEqual(res.status_code, 503)
                self.assertEqual(res.json(), {'result': False})
