import unittest
from unittest.mock import patch

import campaigns


class TestCampaigns(unittest.TestCase):
    def test_uses_cn_and_separates_free_ten_draws(self):
        entry = {'type':'free',
                 'publishedAt':[1,2,3,1_800_000_000_000],
                 'closedAt':[4,5,6,1_800_010_000_000],
                 'gachaName':['联动',None,None,'7周年 免费10连招募']}
        self.assertEqual(campaigns.extract('gacha', {'33':entry}),
                         [[1_800_000_000_000,1_800_010_000_000,'gacha',33,['anniversary','free10']]])
        entry['gachaName'][3] = '每日3次免费！演出招募'
        self.assertEqual(campaigns.classify(entry,'gacha'),[])
        entry['type'] = 'dreamfes'
        entry['publishedAt'][3] = None
        self.assertEqual(campaigns.extract('gacha',{'33':entry}),[])

    def test_no_future_announcement_and_overlap_once(self):
        event = {'start':0,'end':100}
        rows = [[-10,30,'gacha',1,['fes']],[20,80,'gacha',2,['fes']],
                [60,150,'gacha',3,['free10']]]
        with patch.object(campaigns,'_read',return_value=([-10,20,60],rows)):
            values = campaigns.features(event,50)
            self.assertEqual(values['game_fes_past'],1.)
            self.assertEqual(values['game_fes_left'],.6)
            self.assertEqual(values['game_free10_left'],0.)
            self.assertEqual(campaigns.features(event,60)['game_free10_left'],1.)
            self.assertEqual(campaigns.features(event,100)['game_free10_left'],0.)

    def test_catalogue_order(self):
        starts, rows = campaigns._read()
        self.assertEqual(starts,sorted(starts))
        self.assertTrue(rows)
        self.assertTrue(all(t<end and set(tags)<=set(campaigns.KEYS) for t,end,_,_,tags in rows))


if __name__=='__main__':
    unittest.main()
