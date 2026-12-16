"""Use miniature local snapshots. No network calls or real model updates."""
from argparse import Namespace
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import joblib
import numpy as np

import feed

H = feed.H
NOW = 1_800_000_000_000


def event(eid=332,end=NOW-2*H):
    return dict(id=eid,start=end-120*H,end=end,type='challenge')


def args(**kwargs):
    return Namespace(**dict(dict(offline=False,force=False,train=True,forecast=True,
                                 history=3,events=None,workers=2),**kwargs))


class FeedTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.root = Path(stack.enter_context(TemporaryDirectory(dir=feed.ROOT)))
        data = self.root/'data'
        data.mkdir()
        model = self.root/'outputs/model.joblib'
        model.parent.mkdir()
        stack.enter_context(patch.multiple(feed,ROOT=self.root,DATA=data,STATE=data/'state.json',
                                          REPORT=data/'feed_report.json',MODEL=model))
        stack.enter_context(patch.multiple(feed.collect,ROOT=self.root,DATA=data,RAW=data/'raw',
                                          TIERS=(1000,),CORE=(1000,)))
        stack.enter_context(patch.object(feed.sd,'TIERS',(1000,)))
        def mock(module,name,**kw):
            return stack.enter_context(patch.object(module,name,**kw))
        self.now = mock(feed.collect,'now_ms',return_value=NOW)
        self.sync = mock(feed.collect,'sync',return_value={'star_ok':1})
        self.score = mock(feed,'score_settled',return_value={})
        self.command = mock(feed,'command')
        self.metadata = mock(feed,'refresh_metadata')
        self.events = mock(feed.collect,'events',return_value=[event()])
        self.deploy(100000)

    def deploy(self,score):
        joblib.dump({'trained_labels':{(332,1000):score}},feed.MODEL)

    def raw(self,e=None,score=100000):
        e = e or event()
        points = [dict(time=e['start']+i*H,ep=i*800) for i in range(1,120) if e['start']+i*H<=NOW]
        if score:
            points.append(dict(time=e['end'],ep=score))
        feed.collect.store(e['id'],1000,'star',dict(cutoffs=points))

    def test_selector_and_delayed_sweep(self):
        events = [event(310),event(311,NOW-10*H),event(300,NOW+H),event(320,NOW+160*H)]
        self.assertEqual([e['id'] for e in feed.select(events,NOW,1)],[300,310])
        with self.assertRaises(ValueError):
            feed.select(events,NOW,3,[320])
        self.raw()
        feed.run(args())
        first = self.sync.call_args.args[0]
        self.assertEqual(first,[(event(),1000,True,True)])
        self.command.assert_not_called()
        feed.run(args())
        self.assertEqual(self.sync.call_count,1)
        self.now.return_value += 23*H
        feed.run(args())
        self.assertEqual(self.sync.call_count,2)
        self.assertEqual(self.score.call_count,3)

    def test_offline_read_only_and_no_pending_for_legacy(self):
        self.raw()
        joblib.dump({},feed.MODEL)
        np.savez(feed.DATA/'training.npz',eid=[332],tier=[1000],final=[100000])
        original = set(self.root.rglob('*'))
        report = feed.run(args(offline=True,train=False,forecast=False))
        self.assertEqual(report['pending'],[])
        self.assertEqual(original,set(self.root.rglob('*')))
        for call in (self.score,self.metadata,self.command,self.sync):
            call.assert_not_called()

    def test_first_day_collects_but_only_forecasts_at_24_hours(self):
        active = event(333,NOW+96*H)
        self.events.return_value = [active]
        self.raw(active,None)
        self.now.return_value = NOW-1
        feed.run(args())
        self.sync.assert_called_once()
        self.command.assert_not_called()
        self.now.return_value = NOW
        feed.run(args())
        self.command.assert_called_once_with('forecast.py','--event','333')

    def test_open_event_never_retrains(self):
        active = event(333,NOW+8*H)
        self.events.return_value = [active]
        self.raw(active,None)
        result = feed.run(args())
        self.assertFalse(result['trained'])
        self.command.assert_called_once_with('forecast.py','--event','333')
        self.assertEqual(self.sync.call_args.args[0],[(active,1000,False,True)])

    def test_wait_then_retrain_once_on_new_final(self):
        e = event(end=NOW-5*feed.MINUTE)
        self.raw(e,100300)
        self.events.return_value = [e]
        # NPZ newer than published model is insufficient evidence of successful retraining.
        np.savez(feed.DATA/'training.npz',eid=[332],tier=[1000],final=[100300])
        self.assertTrue(feed.run(args())['waiting_for_settlement'])
        self.command.assert_not_called()
        self.now.return_value += H
        self.command.side_effect = lambda _:self.deploy(100300)
        self.assertTrue(feed.run(args())['trained'])
        self.assertFalse(feed.run(args())['trained'])
        self.command.assert_called_once_with('model.py')

    def test_failure_restores_training_artifacts_and_keeps_pending(self):
        self.raw(score=101000)
        model = feed.MODEL.read_bytes()
        def fail(*_):
            feed.MODEL.write_bytes(b'partial')
            (feed.DATA/'training.npz').write_bytes(b'partial')
            raise RuntimeError('Training failed')
        self.command.side_effect = fail
        with self.assertRaisesRegex(RuntimeError,'failed'):
            feed.run(args())
        self.assertEqual(feed.MODEL.read_bytes(),model)
        self.assertFalse((feed.DATA/'training.npz').exists())
        report = feed.run(args(train=False))
        self.assertEqual(report['pending'],[332])

    def test_bad_label_is_not_a_new_example(self):
        self.raw(score=80)
        result = feed.run(args())
        r = result['events']['332']
        self.assertEqual(r['missing'],[1000])
        self.assertIn('suspect_drop',r['flags'][1000])
        self.assertFalse(result['trained'])

    def test_same_settlement_corrected_history_needs_refit_only_once(self):
        self.raw()
        def publish(*_):
            signature = feed.inspect(event(),[1000],NOW)[1]['fingerprint']
            joblib.dump({'trained_labels':{(332,1000):100000},
                         'signatures':{'332':signature}},feed.MODEL)
            np.savez(feed.DATA/'training.npz',eid=[332],tier=[1000],final=[100000])
        publish()
        self.assertFalse(feed.run(args())['trained'])
        point = {'time':event()['start']+3*H,'ep':2450}
        feed.collect.store(332,1000,'star',{'cutoffs':[point]})
        self.command.side_effect = publish
        self.assertTrue(feed.run(args())['trained'])
        self.assertFalse(feed.run(args())['trained'])
        self.command.assert_called_once_with('model.py')

    def test_bad_workbook_cannot_replace_the_previous_one(self):
        path = feed.DATA/'playernumber.xlsx'
        path.write_bytes(b'last good workbook')
        with patch.object(feed.context_cn,'WORKBOOK',path), \
             patch.object(feed.requests,'get') as get, \
             patch.object(feed.context_cn,'refresh_participants',side_effect=ValueError('invalid')):
            get.return_value.content = b'bad workbook'
            with self.assertRaises(ValueError):
                feed.refresh_players()
        self.assertEqual(path.read_bytes(),b'last good workbook')


if __name__=='__main__':
    unittest.main()
