import unittest

import numpy as np

from collect import H
import demand
import event_meta

START = 1797224400000
CURRENT = dict(id=100,start=START,end=START+180*H,type='versus',t1500=1,
               ordinary_stamps=[dict(character=2,tier=1500)])


def sample(event,rate=1):
    h = np.arange(1,181)
    return {tier:(event['start']+h*H, rate*h*10000000//tier)
            for tier in (100,500,1000,1500,2000,5000,10000)}


def previous(eid):
    shift = (eid+1)*200*H
    return dict(CURRENT,id=eid,start=START-shift,end=CURRENT['end']-shift)


class SignalTest(unittest.TestCase):
    def test_role_sequence_and_overrides(self):
        self.assertEqual(event_meta.stamp_character('stamp_002013'),2)
        self.assertEqual(event_meta.stamp_character('STAMP_023S11'),23)
        self.assertEqual(event_meta.stamp_character('stamp_015014'),13)
        for s in ('stamp_000001','stamp_201028','stamp_100010','stamp_bilibili171'):
            self.assertIsNone(event_meta.stamp_character(s))

    def test_ordinary_reward_id_is_join_key(self):
        row = dict(id=20)
        pts = [dict(rewardType='stamp',rewardId=584,point=25000)]
        ranks = [dict(rewardType='voice_stamp',rewardId=s,toRank=t)
                 for s,t in ((584,500),(584,1500),(10170,500))]
        table = {'584':dict(imageName=[None,None,None,'stamp_002013']),
                 '10170':dict(imageName=['stamp_033010',None,None,'stamp_bilibili171'])}
        event_meta._rewards(row,dict(pointRewards=[None]*3+[pts],rankingRewards=[None]*3+[ranks]),{},table)
        self.assertEqual(row['stamp_members'],[2])
        self.assertEqual(row['voice_tiers'],[500,1500])
        self.assertEqual(demand.ordinary(row)['tier'],1500)
        self.assertEqual(demand.ordinary(row)['unlock_pt'],25000)

    def test_no_future_or_unobserved_heat(self):
        prior = [demand.archive(previous(i),sample(previous(i))) for i in range(5)]
        data = sample(CURRENT,2)
        at = START+48*H
        signals = demand.context(CURRENT,data,at,prior)
        self.assertEqual(set(signals['heat']),{'24h','48h'})
        self.assertEqual(signals['heat']['48h']['index'],2)
        self.assertEqual(signals['stamp_events'],5)
        for times,scores in data.values():
            scores[times>at] *= 99
        future = dict(CURRENT,id=101,start=START+200*H,end=START+380*H)
        extra = [demand.archive(CURRENT,data),demand.archive(future,sample(future,999))]
        self.assertEqual(signals,demand.context(CURRENT,data,at,prior+extra))
        early = demand.context(CURRENT,data,at-1,prior)
        self.assertNotIn('48h',early['heat'])
        self.assertIn('half',demand.context(CURRENT,data,START+90*H,prior)['heat'])

    def test_sparse_stamp_demand_shrinks_and_ignores_wrong_era(self):
        pool = [dict(reward=1000,character=c,ratio=(2 if c==2 else 1)) for c in range(1,6)]
        index,n = demand.stamp_index(CURRENT,pool+[dict(reward=1500,character=2,ratio=20)])
        self.assertEqual(n,1)
        self.assertGreater(index,1)
        self.assertLess(index,2)
        self.assertEqual(demand.stamp_index(CURRENT,pool[:2]),(None,0))
        out = demand.features(dict(heat={},stamp_index=index,stamp_events=n),CURRENT,
                              500,dict(cn_month_last48_left=.25,remaining_h=100))
        self.assertEqual(out['month_end_hours_left'],25)
        self.assertTrue(np.isnan(out['stamp_at_boundary']))
        self.assertTrue(np.isnan(out['heat_tier_half']))
