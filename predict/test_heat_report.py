import unittest

import numpy as np

from heat_report import HOUR, report


def data_for(events):
    """Events are 120 h long, with 24 h, 48 h and midpoint checkpoints."""
    rows = []
    for e in events:
        for h, speed in zip((24, 48, 60), e['speeds']):
            at = e['start'] + h*HOUR
            if h == 60:
                at += e.get('shift', 0)
            rows.append([speed, float(h == 60 and e.get('month', False)), speed*h,
                         h/120, e['id'], e.get('tier', 1000), at, e['final']])
    a = np.asarray(rows)
    return dict(columns=['mean_speed', 'cn_month_last48_left', 'pt', 'progress_obs'],
                X=a[:, :4], eid=a[:, 4], tier=a[:, 5], at=a[:, 6], final=a[:, 7])


def event(i, **kwargs):
    start = i*180*HOUR
    return dict(dict(id=i, start=start, end=start+120*HOUR, speeds=(10, 10, 10),
                     t1500=1, type='versus', final=1200), **kwargs)


class HeatReportTest(unittest.TestCase):
    def test_remaining_speed_can_reverse_even_when_total_order_agrees(self):
        events = [event(2), event(1, speeds=(9, 11, 15), final=1320, month=True)]
        row = report(data_for(events), events)['tiers']['1000']
        self.assertEqual(row['all']['events'], 2)
        self.assertEqual(row['all']['pairs'], 1)
        self.assertEqual([r['correct'] for r in row['all']['final'].values()], [0, 1, 1])
        self.assertEqual(row['all']['half_vs_remaining']['correct'], 0)
        self.assertEqual(row['month_end']['one'], row['all'])
        self.assertIsNone(row['month_end']['both']['final']['half']['pct'])

    def test_eligibility_matching_and_exact_time(self):
        events = [event(1), event(2, t1500=0), event(3, type='festival'),
                  event(4, tier=500), event(5, shift=1), event(6, t1500=None),
                  event(7, speeds=(5, 5)), event(8, start=180*HOUR, end=300*HOUR,
                                               speeds=(20,20,20), final=2400)]
        tiers = report(data_for(events), events)['tiers']
        self.assertEqual(tiers['1000']['eligible_events'], 4)
        self.assertEqual(tiers['1000']['all']['pairs'], 0)
        self.assertEqual(tiers['500']['all']['pairs'], 0)

    def test_ties_are_removed_at_all_checkpoints(self):
        events = [event(1), event(2, speeds=(11, 10, 12), final=1500)]
        stats = report(data_for(events), events)['tiers']['1000']['all']
        self.assertEqual(stats['ties_excluded'], 1)
        self.assertEqual(stats['pairs'], 0)


if __name__ == '__main__':
    unittest.main()
