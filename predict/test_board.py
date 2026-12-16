"""The forecast service never touches the real outputs during these tests."""
from datetime import datetime, timezone
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import board

START = 1_797_224_400_000
FIRST = START + 48*board.STEP
AT = FIRST + 6*board.STEP + 75_089
END = AT + 3*board.STEP
EVENT = {'id':332,'start':START,'end':END,'name':'测试活动','type':'versus'}
RANKS = (20,50,100,500,1000,1500,2000)


def iso(t):
    return datetime.fromtimestamp(t/1000,timezone.utc).isoformat(timespec='seconds')


def write(p,data):
    p.write_text(json.dumps(data),encoding='utf8')


class BoardTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory(dir=Path(__file__).parent)
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        patched = patch.object(board,'OUTPUT',self.root)
        patched.start()
        self.addCleanup(patched.stop)
        self.enterContext(patch('replay_history.generate',return_value={}))
        self.folder = self.root/'332'
        (self.folder/'snapshots').mkdir(parents=True)
        self.published = self.root/'service'/'3'/'332.json'
        self.summary = dict(server=3,eventId=332,name=EVENT['name'],mode=EVENT['type'],
                            asOf=iso(AT),endAt=iso(END),forecasts=[])
        self.curves = {}
        # Last point is old enough that the first projected half hour
        # is already in the past when the service receives the forecast.
        until = AT-board.STEP-500
        for tier in (10,*RANKS,3000):
            pts = [dict(time=START+i*60_000,ep=(i+1)*100) for i in range(12)]
            pts.append(dict(time=until,ep=5400))
            future = [dict(time=until+i*board.STEP,ep=5400+i*100) for i in range(1,5)]
            future.append(dict(time=END,ep=6000))
            raw = dict(result=True,server=3,eventId=332,tier=tier,asOf=AT,observedUntil=until,
                       observedCount=len(pts),endAt=END,prediction=6000,cutoffs=pts+future)
            write(self.folder/f'ycx{tier}-3.json',raw)
            self.curves[tier] = raw
            row = dict(tier=tier,observed_at=iso(until),current_pt=5400,prediction=6000,
                       source='star',low=5700,high=6400,speed_1h=None)
            self.summary['forecasts'].append(row)
        write(self.folder/'forecast.json',self.summary)

    def test_offline_and_older_run_do_not_write(self):
        result = board.build(EVENT, AT, publish=False)
        self.assertEqual(result['id'],332)
        self.assertFalse(self.published.exists())
        with self.assertRaises(ValueError):
            board.build(EVENT,AT+board.STEP,min_asof=AT+1)
        self.assertFalse(self.published.exists())

    def test_board_and_bot_shapes(self):
        result = board.build(EVENT,AT)
        self.assertEqual(result,board.load(3,332))
        self.assertEqual([r['tier'] for r in result['tiers']],list(RANKS))
        self.assertEqual(result['unavailable'],[])
        actual = result['tiers'][0]['actual']
        self.assertEqual([p['ep'] for p in actual],[100,500,1000,1200,5400])
        self.assertEqual(actual[-1]['time'],result['tiers'][0]['observedUntil'])
        response = board.tsugu(result,20,AT)
        self.assertEqual(set(response),{'result','server','eventId','id','tier','asOf','startAt',
                                       'observedUntil','endAt','prediction','low','high','cutoffs','history'})
        self.assertEqual(response['asOf'],AT)
        self.assertEqual(response['startAt'],START)
        self.assertTrue(all(p['time']>AT for p in response['cutoffs']))
        self.assertEqual(response['cutoffs'][-1],{'time':END,'ep':6000})
        self.assertEqual([p['ep'] for p in response['cutoffs']],[5600,5700,5800,6000])

    def test_only_current_same_server_id_and_allowed_tier(self):
        result = board.build(EVENT,AT)
        for server,eid in ((0,332),(3,331),(3,'../332'),(3.0,332),('3',332),(3,False)):
            self.assertIsNone(board.load(server,eid))
        for t in (10,0,1000.0,'1000',False,None,3000):
            self.assertIsNone(board.tsugu(result,t,AT))
        for now in (START-1,AT-1,END,AT+board.MAX_AGE_MS+1):
            self.assertIsNone(board.tsugu(result,1000,now))
            with self.assertRaises(ValueError):
                board.build(EVENT,now)
        self.assertIsNotNone(board.tsugu(result,1000,AT+board.MAX_AGE_MS))
        with self.assertRaises(ValueError):
            board.build(EVENT,AT,server=1)
        ending = dict(result,endAt=AT+1000)
        self.assertIsNone(board.tsugu(ending,1000,AT+1000))
        write(self.published,dict(result,eventId=331))
        self.assertIsNone(board.load(3,332))
        self.assertIsNone(board.tsugu(dict(result,server=0),1000,AT))

    def test_upgrade_keeps_actuals_but_drops_first_day_predictions(self):
        current = board.build(EVENT,AT)
        current['tiers'][0]['history'].insert(0,dict(time=FIRST-1,ep=5800))
        write(self.published,current)
        restored = board.load(3,332)
        self.assertEqual(restored['tiers'][0]['actual'][0]['time'],START)
        self.assertEqual(restored['tiers'][0]['history'],[dict(time=AT,ep=6000)])
        self.assertIsNone(board.tsugu(dict(restored,asOf=FIRST-1),20,FIRST))

    def test_wrong_curve_never_replaces_published_version(self):
        board.build(EVENT,AT)
        original = self.published.read_bytes()
        curve = self.curves[2000]
        path = self.folder/'ycx2000-3.json'
        for key,bad in [('tier',500),('eventId',333),('server',0),('asOf',AT+1),
                        ('observedCount',0),('endAt',END-1000),('prediction',6100),
                        ('cutoffs',curve['cutoffs'][:-1]),('cutoffs',curve['cutoffs'][:-2]+[curve['cutoffs'][-1]])]:
            with self.subTest(key=key):
                write(path,{**curve,key:bad})
                with self.assertRaises(ValueError):
                    board.build(EVENT,AT+5)
                self.assertEqual(self.published.read_bytes(),original)
        path.unlink()
        with self.assertRaises(OSError):
            board.build(EVENT,AT)
        self.assertEqual(self.published.read_bytes(),original)

    def test_unavailable_tier_does_not_reuse_old_curve(self):
        self.summary['forecasts'] = [r for r in self.summary['forecasts'] if r['tier']!=1000]
        write(self.folder/'forecast.json',self.summary)
        result = board.build(EVENT,AT)
        self.assertEqual(result['unavailable'],[1000])
        self.assertIsNone(board.tsugu(result,1000,AT))
        self.assertIsNotNone(board.tsugu(result,1500,AT))

    def test_journal_isolated_by_event_and_half_hour_slot(self):
        def history(ts,ep,**change):
            raw = dict(self.summary,asOf=iso(ts),kind='live',issued_ms=ts,
                       forecasts=[{'tier':1000,'prediction':ep}])
            raw.update(change)
            write(self.folder/'snapshots'/f'{ts}.json',raw)
        history(FIRST-1,4900)
        history(FIRST+1000,5000)
        history(FIRST+2000,5600)
        history(FIRST+board.STEP,5700)
        history(FIRST+2*board.STEP,7000,server=0)
        history(FIRST+3*board.STEP,8000,eventId=331)
        history(FIRST+4*board.STEP,9000,kind='replay')
        history(AT-1000,5999)
        history(AT+1000,6100)
        result = board.build(EVENT,AT)
        timeline = board.tsugu(result,1000,AT)['history']
        self.assertEqual([(p['time'],p['ep']) for p in timeline],
                         [(FIRST+2000,5600),(FIRST+board.STEP,5700),(AT,6000)])

    def test_live_takes_precedence_and_replay_cannot_impersonate_live(self):
        t = FIRST
        at = t + 2*board.STEP + 8000
        event = dict(EVENT,end=at+board.STEP)
        issued = t+board.STEP+4000
        live = dict(self.summary,asOf=iso(issued),kind='live',issued_ms=issued,
                    endAt=iso(event['end']),forecasts=[{'tier':1000,'prediction':5900}])
        write(self.folder/'snapshots'/f'{issued}.json',live)
        data = {1000:[dict(time=t+i*board.STEP,ep=5000+i) for i in range(-1,4)]}
        with patch('replay_history.generate',return_value=data):
            result=board._history(self.folder,event,at,{1000:dict(prediction=6000)})
        self.assertEqual(result[1000],[dict(time=t,ep=5000,replay=True),
                         dict(time=issued,ep=5900),dict(time=at,ep=6000)])


if __name__=='__main__':
    unittest.main()
