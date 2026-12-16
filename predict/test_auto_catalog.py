"""Simulate a rollover while Bestdori CN is late, without any network calls."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import campaigns
import event_meta
import schedule_cn
import series_data

H = schedule_cn.HOUR
DAY = 24*H
START = 1797224400000
END = 1797951599000
JP = 1780207200000


def both(jp,cn):
    return [jp,None,None,cn,None]


def record(jp,cn=None):
    return dict(eventName=both('日本語',None),eventType='versus',
                startAt=both(jp,cn),endAt=both(jp+8*DAY+6*H-1000,END if cn else None),
                characters=[dict(characterId=2,percent=10)],musics=both([1],None))


class UpdateTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory(dir=event_meta.ROOT)
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.index = self.root/'index.json'
        self.details = self.root/'event_details'
        self.details.mkdir()
        self.out = self.root/'events.json'
        self.idx = {'332':record(JP,START),'333':record(JP+10*DAY)}
        self.idx['333']['endAt'][0] += DAY
        self.index.write_text(json.dumps(self.idx))
        jp = self.idx['333']
        jp.update(pointRewards=both([dict(rewardType='stamp',rewardId=589,point=25000)],None),
                  rankingRewards=both([dict(rewardType='voice_stamp',rewardId=589,toRank=1000)],None))
        self.detail = self.details/'333.json'
        self.detail.write_text(json.dumps(jp))
        self.out.write_text(json.dumps([dict(id=332,start=START,end=END,name='已知',type='versus',
                          voice_tiers=[500,1500],voice_rank=1500,tiers=[1000,1500,2000])]))
        (self.root/'stamps_remote.json').write_text(json.dumps({'589':dict(imageName=both('stamp_002001',None))}))
        self.when = START+11*DAY

    def build(self,at=None):
        return event_meta.build(self.root,self.index,self.out,self.root/'empty.json',now=at or self.when)

    def test_gap_and_rollover(self):
        self.assertEqual(len(self.build(END+2*H)),1)
        row = self.build()[-1]
        self.assertEqual(row['id'],333)
        self.assertTrue(row['schedule_estimated'])
        self.assertEqual((row['start'],row['end']),(START+10*DAY,END+11*DAY))
        self.assertEqual(row['voice_tiers'],[500,1500])
        self.assertEqual(row['ordinary_stamps'][0]['tier'],1500)
        self.assertEqual(row['stamp_members'],[2])
        self.assertEqual(row['name'],'日本語')
        self.assertEqual(row['songs'],1)
        self.assertNotIn('reward_max_pt',row)
        self.assertEqual(self.build()[-1],row)

    def test_detail_first_and_real_cn_correction(self):
        self.assertTrue(self.build()[-1]['schedule_estimated'])
        raw = self.idx['333']
        raw['startAt'][3],raw['endAt'][3]=START+10*DAY,END+10*DAY
        raw['eventName'][3]='国服已公布'
        raw['rankingRewards'][3]=[dict(rewardType='voice_stamp',rewardId=589,toRank=1500)]
        raw['pointRewards'][3]=[dict(rewardType='stamp',rewardId=589,point=20000,rewardQuantity=1)]
        self.detail.write_text(json.dumps(raw))
        row = self.build()[-1]
        self.assertFalse(row.get('schedule_estimated'))
        self.assertEqual(row['name'],'国服已公布')
        self.assertEqual(row['end'],END+10*DAY)
        self.assertEqual(row['reward_max_pt'],20000)
        self.assertEqual(self.build()[-1]['end'],row['end'])

    def test_no_provisional_label_and_confirmed_priority(self):
        row = self.build()[-1]
        now=row['end']+H
        with patch.object(series_data,'read_raw',return_value=[[row['start']+H,100,0],[row['end'],200,1]]):
            _,rows=series_data.assemble(row,now)
        self.assertIsNone(rows[1000]['final_pt'])
        self.assertEqual(rows[1000]['label_source'],'unconfirmed')
        known=dict(id=330,start=START,end=now)
        self.assertIs(schedule_cn.prefer_current([row,known],self.when),known)

    def test_earlier_played_event_never_reappears(self):
        earlier=record(JP+10*DAY,START-20*DAY)
        idx={332:self.idx['332'],333:earlier}
        self.assertFalse(list(schedule_cn.provisional(idx,{332:(START,END),333:(START-20*DAY,START-15*DAY)},self.when)))

    def test_jp_campaign_caption_needs_cn_window(self):
        campaign={'caption':both('周年',None),'publishedAt':both(JP,None),'closedAt':both(JP+DAY,None)}
        self.assertEqual(campaigns.extract('loginCampaigns',{'2':campaign}),[])
        campaign['publishedAt'][3],campaign['closedAt'][3]=START,END
        self.assertEqual(campaigns.extract('loginCampaigns',{'2':campaign})[0][-1],['anniversary'])
