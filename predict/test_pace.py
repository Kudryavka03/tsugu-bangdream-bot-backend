import math
import unittest

import numpy as np

from pace import HOUR, MINUTE, features


START = 1_790_000_000_000
END = START + 100 * HOUR


def line(step=1, rate=10, duration=72):
    minutes = np.arange(0, duration * 60 + 1, step, dtype=np.int64)
    return START + minutes * MINUTE, rate * minutes


class PaceTest(unittest.TestCase):
    def test_sampling_interval_and_scale(self):
        fine = features({1000: line()}, 1000, START, END, START + 60 * HOUR)
        coarse = features({1000: line(30)}, 1000, START, END, START + 60 * HOUR)
        for out in (fine, coarse):
            for window in ("30m", "1h", "3h", "6h", "12h", "24h"):
                self.assertEqual(out["speed_" + window], 600)
                self.assertEqual(out["speed_ratio_" + window], 1)
            self.assertEqual(out["pace_yesterday_3h"], 1)
            self.assertEqual(out["pace_next_3h_yesterday"], 1)
            self.assertEqual(out["pace_day_change_1h"], 0)
            self.assertEqual(out["accel_24h"], 0)
            self.assertEqual(out["remaining_h"], 40)
        self.assertEqual(fine["pace_cadence_min"], 1)
        self.assertEqual(coarse["pace_cadence_min"], 30)
        self.assertEqual(fine["speed_5m"], 600)
        self.assertTrue(math.isnan(coarse["speed_5m"]))
        self.assertTrue(math.isnan(coarse["speed_15m"]))
        self.assertTrue(math.isnan(coarse["pace_rising_fraction_1h"]))

    def test_prefix_invariance_for_all_tiers(self):
        asof = START + 50 * HOUR + 13 * MINUTE
        series = {500: line(1, 20), 1000: line(30), 2000: line(1, 5)}
        # No T1500 observations until a later time, but present in the full dump.
        t, p = line(1, 8)
        series[1500] = (t[t > asof], p[t > asof])
        cropped = {r: (t[t <= asof], p[t <= asof]) for r, (t, p) in series.items() if r != 1500}
        full = features(series, 1000, START, END, asof)
        prefix = features(cropped, 1000, START, END, asof)
        self.assertEqual(full.keys(), prefix.keys())
        for k in full:
            np.testing.assert_equal(full[k], prefix[k], err_msg=k)
        self.assertEqual(full["age_min"], 13)
        self.assertEqual(full["pace_t1500_seen"], 0)
        self.assertEqual(full["pace_lower_rank_ratio"], 2)
        self.assertEqual(full["pace_upper_elasticity"], 1)
        self.assertEqual(full["pace_lower_elasticity"], 1)
        self.assertEqual(full["pace_gap_500_1000"], 1)
        self.assertTrue(math.isnan(full["pace_gap_1000_1500"]))

    def test_observed_race_and_acceleration(self):
        t, p = line(duration=6)
        p[-60:] += np.arange(1, 61) * 10
        out = features({500: line(rate=24), 1000: (t, p), 1500: line(rate=7)},
                       1000, START, END, START + 6 * HOUR)
        self.assertEqual(out["speed_1h"], 1200)
        self.assertEqual(out["mean_speed"], 700)
        self.assertAlmostEqual(out["accel_1h"], 600 / 700)
        self.assertAlmostEqual(out["pace_surge_1h"], 1200 / 700)
        self.assertEqual(out["pace_t1500_seen"], 1)
        self.assertEqual(out["pace_lower_rank_ratio"], 1.5)
        self.assertLess(out["pace_lower_pressure_3h"], 0)
        self.assertAlmostEqual(out["pace_gap_1000_1500"], 4200 / 2520 - 1)
        self.assertAlmostEqual(out["pace_biggest_jump_share_1h"], 1 / 60)

    def test_flat_scores_and_gaps(self):
        t, p = line(duration=8)
        p[-81:] = p[-81]
        out = features({20: (t, p)}, 20, START, END, START + 8 * HOUR)
        self.assertEqual(out["pace_flat_6h_min"], 80)
        self.assertEqual(out["pace_rising_fraction_1h"], 0)
        self.assertEqual(out["speed_1h"], 0)
        keep = (t <= t[-81]) | (t >= t[-5])
        out = features({20: (t[keep], p[keep])}, 20, START, END, START + 8 * HOUR)
        self.assertEqual(out["pace_flat_6h_min"], 4)
        self.assertEqual(out["pace_gap_max_6h_min"], 76)
        self.assertTrue(math.isnan(out["speed_1h"]))
        self.assertTrue(math.isnan(out["pace_rising_fraction_1h"]))

    def test_boundaries(self):
        series = {20: line(duration=2)}
        self.assertEqual(features(series, 10, START, END, END), {})
        self.assertEqual(features(series, 20, START, END, START - 1), {})
        self.assertEqual(features(series, 20, START + 3 * HOUR, END, END), {})
        out = features(series, 20, START, END, START)
        self.assertEqual(out["pt"], 0)
        self.assertTrue(math.isnan(out["mean_speed"]))
        self.assertTrue(math.isnan(out["speed_1h"]))
        out = features(series, 20, START, START + HOUR, END)
        self.assertEqual(out["pt"], 600)
        self.assertEqual(out["progress"], 1)
        self.assertEqual(out["remaining_h"], 0)


if __name__ == "__main__":
    unittest.main()
