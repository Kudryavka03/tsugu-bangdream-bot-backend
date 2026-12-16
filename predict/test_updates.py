from pathlib import Path
from tempfile import TemporaryDirectory
import json
import unittest
from unittest.mock import patch

import numpy as np

import collect
import forecast
import journal
import model

H = collect.H
START = 1797224400000
END = START + 168*H
EVENT = dict(id=332,name='test',type='versus',start=START,end=END)


class IncrementTests(unittest.TestCase):
    def test_target_inverts_from_observed_time(self):
        progress = np.array([.1,.8,.99,.999])
        pt = np.array([5.,150.,300.,310.])
        final = np.array([130.,232.,323.,309.])
        target = model.gain_target(pt,progress,final)
        result = model.blend_final(pt,pt/progress,np.zeros(4),np.full(4,10000.),target,target)
        np.testing.assert_allclose(result,np.maximum(final,pt))
        self.assertTrue(np.isfinite(result).all())

    def test_original_weight_fades_and_close_gain_uses_only_remaining_duration(self):
        times = np.array([72.,24.,12.,1.,.01])
        pts = np.full(len(times),100.)
        baseline = 100+times
        estimates = model.blend_final(pts,baseline,times,np.full(len(times),200.),
                                      np.log(2),np.log(2))
        self.assertTrue(np.all(np.diff(estimates)<0))
        self.assertLess(estimates[-1],100.1)
        self.assertGreater(estimates[-1],100)

    def test_different_feature_sets(self):
        names = ['meta_banner_id','cn_players_age_days','cn_night_left','tier','stamp_history','speed_1h']
        self.assertEqual(list(model.compact_indices(names)),[2,3,4,5])


class JournalTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory(dir=collect.ROOT)
        self.addCleanup(tmp.cleanup)
        self.output = Path(tmp.name)
        self.folder = self.output/'332'
        self.entry = dict(tier=1000,current_pt=700,prediction=900,low=800,high=1050)

    def write(self,at,live=True):
        dest = self.folder if live else self.folder/'replay'/str(at)
        forecast.write_results(dest,EVENT,at,[self.entry],{},{},{},model_id='test-01',live=live)

    def test_replay_and_multiple_samples_per_hour(self):
        self.write(END-3*H,False)
        self.assertFalse((self.folder/'snapshots').exists())
        self.write(END-2*H-1000)
        self.write(END-2*H)
        self.write(END-15*60000)
        self.write(END-10*60000)
        chosen = journal.hourly_snapshots(EVENT,self.folder)
        self.assertEqual([int(p.stem) for p in chosen],[END-2*H,END-15*60000,END-10*60000])
        raw = json.loads(chosen[0].read_bytes())
        self.assertEqual(raw['model_id'],'test-01')
        self.entry = {**self.entry,'prediction':999}
        with self.assertRaises(ValueError):
            self.write(END-2*H)

    def test_only_valid_settlements_scored_after_grace_period(self):
        self.write(END-H)
        with patch.object(journal,'OUTPUT',self.output), patch.object(collect,'events',return_value=[EVENT]), \
             patch.object(collect,'now_ms',return_value=END+60_000) as clock, \
             patch.object(journal.sd,'assemble',return_value=({},{})) as assemble:
            self.assertEqual(journal.score_settled()['all']['n'],0)
            assemble.assert_not_called()
            clock.return_value = END+H
            self.assertEqual(journal.score_settled()['all']['n'],0)
            assemble.return_value = ({},{1000:{'final_pt':1000}})
            result = journal.score_settled()
            self.assertEqual(result['tier']['1000']['mape_pct'],10)
            self.assertEqual(result['model']['test-01']['interval_coverage_pct'],100)
            self.assertEqual(result['all']['n'],1)
            self.assertEqual(journal.score_settled(),result)


if __name__=='__main__':
    unittest.main()
