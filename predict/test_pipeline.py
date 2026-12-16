import unittest
from unittest.mock import patch
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np

import collect
import curve
import features
import forecast
import model
import series_data as sd


H = collect.H
START = 1797224400000
END = START + 168*H
EVENT = dict(id=350,start=START,end=END,type='versus')


class SourceTests(unittest.TestCase):
    def test_t10_requires_ten_distinct_players_per_snapshot(self):
        points = [{'time':t,'uid':i,'value':234-i} for t in (1,2) for i in range(1,10)]
        points.extend([points[0],{'time':2,'uid':10,'value':999}])
        self.assertEqual(collect.normalize({'points':points},10),[[2,225,0]])

    def test_gap_filling_and_prefix_causality(self):
        streams = {'best':[[START,1,0],[START+H,50,0],[START+2*H,60,0],[END,120,0]],
                   'hhwx':[[START+2*H,70,0],[END+900000,119,1]],
                   'star':[[START,2,0],[START+3*H,80,0],[END,119,0]]}
        full = sd.merge(streams,START,END,END+H)
        self.assertEqual(full[:,1].tolist(),[2,50,70,80])
        self.assertEqual(full[:,2].tolist(),[0,2,1,0])
        for t in (START,START+H,START+2*H,END):
            early = sd.merge(streams,START,END,t)
            np.testing.assert_array_equal(early,full[full[:,0]<=t])
        self.assertEqual(sd.settlement(streams,END,1000,80,END+H)[0],119)
        self.assertIsNone(sd.settlement(streams,END,1000,80,END-1)[0])

    def test_missing_adjustments_and_conflict(self):
        bad = {'hhwx':[[END-1000,3704491,0],[END+1000,3743674,0],[END+901000,5489,1]]}
        self.assertIsNone(sd.settlement(bad,END,1000,3704491,END+H)[0])
        self.assertIsNone(sd.settlement({'star':[[END-60000,4,0]]},END,100,4,END+H)[0])
        self.assertIsNone(sd.settlement({'star':[[END,120,0]],'best':[[END+1,170,0]]},
                                        END,100,100,END+H)[0])
        # A real post-settlement removal can lower a front-rank score.
        self.assertEqual(sd.settlement({'star':[[END,90000000,0]]},END,10,120000000,END+1)[0],90000000)

    def test_refresh_and_sparse_source_fallback(self):
        dense = [[t,i+1,0] for i,t in enumerate(range(START,END+1,H//2))]
        def read(e,t,s):
            return dense if s=='star' else []
        with patch.object(collect,'read_raw',side_effect=read), patch.object(collect,'now_ms',return_value=END+H), \
             patch.object(collect,'download',return_value='ok') as download:
            collect.sync_one((EVENT,1000,False,False))
            download.assert_not_called()
            collect.sync_one((EVENT,1000,False,True))
            download.assert_called_once_with('star',350,1000)
        with patch.object(collect,'read_raw',return_value=[]),patch.object(collect,'download',return_value='empty'):
            self.assertEqual([s for s,_ in collect.sync_one((EVENT,1000,False,True))[2]],['star','hhwx','best'])

    def test_stale_response_cannot_wipe_history(self):
        with TemporaryDirectory(dir=collect.ROOT) as tmp, patch.object(collect,'RAW',Path(tmp)):
            for points in [[(START,1),(START+H,2)],[(START,1)],[]]:
                collect.store(350,1000,'best',{'cutoffs':[dict(time=t,ep=p) for t,p in points]})
            self.assertEqual(collect.read_raw(350,1000,'best'),[[START,1,0],[START+H,2,0]])


class ForecastTests(unittest.TestCase):
    def test_issue_time_is_at_least_one_full_day_after_opening(self):
        bundle = dict(event_ids=[],latest_end=START-1)
        with self.assertRaisesRegex(ValueError,'24 小时'):
            forecast.validate(bundle,EVENT,START+24*H-1)
        forecast.validate(bundle,EVENT,START+24*H)

    def test_split_respects_start_order(self):
        catalog = [dict(id=100-i,start=START+i*2*H,end=START+i*2*H+H) for i in range(30)]
        d = {'eid':np.array([e['id'] for e in catalog])}
        a,b,c = model.split(d,list(reversed(catalog)))
        self.assertEqual(c,[77,76,75,74,73,72,71])
        self.assertEqual(len(set(a+b+c)),30)
        self.assertTrue(min(a)>max(b)>max(c))
        with self.assertRaises(ValueError):
            forecast.validate(dict(event_ids=[350],latest_end=START-1),EVENT,START+12*H)

    def test_monotonic_with_scrambled_ranks(self):
        pred = np.array([2e6,1.2e6,1.6e6])
        tiers = np.array([500,1000,1500])
        observed = np.array([1.9e6,1.5e6,1.3e6])
        p = np.array([2,0,1])
        ranked = model.reconcile(pred[p],tiers[p],observed[p])[np.argsort(p)]
        self.assertTrue(np.all(np.diff(ranked)<=0))
        self.assertTrue(np.all(ranked>=observed))

    def test_profile_anchors_and_fallback(self):
        profile = ('versus',1,np.array([0.,.5,1.]),np.array([0.,.3,1.]))
        for bundle in ({},{'profiles':{1000:[profile]}}):
            path,n = curve.project(bundle,EVENT,1000,END-H-1,110,300)
            self.assertEqual(path[-1],{'time':END,'ep':300})
            self.assertTrue(all(110<=p['ep']<=300 for p in path))
            self.assertEqual(n,int(bool(bundle)))

    def test_real_time_cutoff_independence(self):
        e = collect.events()[-1]
        at = e['start'] + 12*H
        ts = np.arange(e['start'],at+5*H,H//2)
        for score in (10_000,1_000_000):
            pts = np.where(ts>at,score,np.arange(1,len(ts)+1)*100)
            data = {1000:(ts,pts),500:(ts,pts*2)}
            f = features.snapshot(e,data,1000,at,features.shared(e,[e],data,at))
            if score == 10_000:
                old = f
            else:
                self.assertEqual(set(f),set(old))
                np.testing.assert_allclose(list(old.values()),list(f.values()),equal_nan=True)
        self.assertIsNone(features.snapshot(e,data,1000,at+8*H,{}))


if __name__=='__main__':
    unittest.main()
