"""Run from bangdream-predict with its parent on PYTHONPATH. No live downloads."""
import unittest
from copy import deepcopy
from unittest.mock import Mock, patch

from fastapi.testclient import TestClient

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
        # Don't enter TestClient's lifespan: production starts a background downloader.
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

    def test_rejects_ineligible_queries_before_inference(self):
        for url in (URL.replace('server=3', 'server=0'), URL.replace('332', '331'),
                    URL.replace('1000', '5000'), URL + '&tier=20'):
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
