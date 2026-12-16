import unittest
from unittest.mock import patch

import numpy as np

import board
import collect
import replay_history as replay


START = 1_797_224_400_000
EVENT = dict(id=500, start=START, end=START+30*collect.H, type='versus', name='fixture')
FIRST = START + 24*collect.H
STEP = board.STEP


class ReplayTest(unittest.TestCase):
    def setUp(self):
        self.bundle = dict(event_ids=[490], latest_end=START-1,
                           tier_counts={20:1, 30:1, 1000:1}, columns=['tier','pt'])
        self.catalog = self.enterContext(patch.object(collect,'events',return_value=[EVENT]))
        self.clock = self.enterContext(patch.object(collect,'now_ms',return_value=EVENT['end']))
        self.load = self.enterContext(patch.object(replay.joblib,'load',return_value=self.bundle))
        self.read = self.enterContext(patch.object(replay.sd,'assemble'))
        self.predict = self.enterContext(patch.object(replay.model,'forecast',side_effect=self.predict_rows))

    @staticmethod
    def predict_rows(bundle, x, keys):
        return np.column_stack((x[:,1]*2,x[:,1],x[:,1]*3))

    def test_batch_with_peers_and_real_gaps(self):
        self.read.return_value = ({
            20:np.array([[FIRST,3000,0],[FIRST+STEP,3700,0],[FIRST+2*STEP,4000,0]]),
            30:np.array([[FIRST,2000,0]]),  # hidden peer, still affects reconciliation
            50:np.array([[FIRST,1500,0]]),  # never trained
            1000:np.array([[FIRST+1,1000,0],[FIRST+2*STEP,1200,0]]),
        },{})
        result = replay.generate(EVENT,FIRST+2*STEP-1)
        self.assertEqual(list(result),list(board.TIERS))
        self.assertEqual([p['ep'] for p in result[20]],[6000,7400])
        self.assertEqual(result[1000],[dict(time=FIRST+STEP,ep=2000,replay=True)])
        self.assertEqual(result[50],[])
        self.assertNotIn(30,result)
        self.predict.assert_called_once()
        self.assertEqual(self.predict.call_args.args[1][:,0].tolist(),[20,30,20,30,1000])
        self.assertEqual(self.predict.call_args.kwargs['keys'],
                         [(500,FIRST)]*2 + [(500,FIRST+STEP)]*3)

    def test_no_close_point_and_stale_points_are_skipped(self):
        clipped = dict(EVENT,end=FIRST+5*STEP)
        self.read.return_value = ({1000:np.array([[FIRST,1100,0],[clipped['end'],9100,0]])},{})
        values = replay.generate(clipped,clipped['end']+STEP)[1000]
        self.assertEqual([p['time'] for p in values],[FIRST+i*STEP for i in range(4)])
        self.assertTrue(all(p['ep']==2200 for p in values))
        self.read.assert_called_once_with(clipped,clipped['end']-1)

    def test_no_data_or_before_threshold(self):
        self.assertEqual(replay.generate(EVENT,FIRST-1),{})
        self.assertEqual(replay.generate(EVENT,FIRST,server=0),{})
        self.assertEqual(replay.generate(dict(EVENT,server=0),FIRST),{})
        self.load.assert_not_called()
        self.read.return_value = ({},{})
        self.assertFalse(any(replay.generate(EVENT,FIRST).values()))
        self.predict.assert_not_called()

    def test_deny_in_sample_or_newer_model(self):
        self.bundle['event_ids'].append(EVENT['id'])
        with self.assertRaises(ValueError):
            replay.generate(EVENT,FIRST)
        self.bundle.update(event_ids=[],latest_end=START+1)
        with self.assertRaises(ValueError):
            replay.generate(EVENT,FIRST)
        self.read.assert_not_called()


if __name__ == '__main__':
    unittest.main()
