import math
import unittest
from unittest.mock import patch

import context_cn as cn


def stamp(day, hour=0):
    return cn._timestamp(f"{day}T{hour:02}:00:00+08:00")


def event(eid, start, end, mode="versus"):
    return {"id": eid, "start": start, "end": end, "type": mode}


class ContextTest(unittest.TestCase):
    def test_workweek_overrides_and_partial_days(self):
        e = event(1, stamp("2026-10-07", 12), stamp("2026-10-11", 12))
        f = cn.features(e, [e], stamp("2026-10-10"))
        self.assertAlmostEqual(f["cn_holiday_past"], 12 / 60)
        self.assertEqual(f["cn_rest_now"], 0)  # Saturday makeup day
        self.assertEqual(f["cn_rest_close"], 1)
        self.assertEqual(f["cn_weekend_left"], 1)
        self.assertAlmostEqual(f["cn_makeup_left"], 24 / 36)
        self.assertAlmostEqual(f["cn_rest_left"], 12 / 36)
        self.assertAlmostEqual(f["cn_night_left"], 14 / 36)

    def test_announced_holiday_extension(self):
        e = event(1, stamp("2020-01-24"), stamp("2020-02-03"))
        before = cn.features(e, [e], stamp("2020-01-26"))
        after = cn.features(e, [e], stamp("2020-01-28"))
        self.assertEqual(before["cn_makeup_left"], 1 / 8)
        self.assertEqual(after["cn_makeup_left"], 0)
        self.assertEqual(after["cn_holiday_left"], 1)

    def test_monthly_epoch_and_cutoff(self):
        e = event(1, stamp("2025-01-30"), stamp("2025-02-02"))
        before = cn.features(e, [e], stamp("2025-02-01", 12))
        after = cn.features(e, [e], stamp("2025-02-01", 13))
        self.assertEqual(before["cn_monthly_active"], 0)
        self.assertEqual(after["cn_monthly_active"], 1)
        self.assertEqual(after["cn_month_last48_past"], 0)
        e = event(2, stamp("2025-02-26"), stamp("2025-03-01", 12))
        f = cn.features(e, [e], stamp("2025-02-26", 12))
        self.assertEqual(f["cn_month_last48_left"], 48 / 72)
        self.assertEqual(cn.features(e, [e], e["end"])["cn_monthly_active"], 0)

    def test_player_publication_delay_and_no_future_counts(self):
        # Numeric event IDs may not be chronological.
        previous = event(97, stamp("2020-11-17"), stamp("2020-11-22", 23))
        target = event(76, stamp("2020-11-23", 13), stamp("2020-11-29", 23))
        future = event(77, stamp("2020-12-01"), stamp("2020-12-06", 23))
        history = [future, target, previous]
        records = {97: (stamp("2020-11-23"), 150, 50),
                   76: (stamp("2020-11-20"), 999, 40),
                   77: (stamp("2020-11-20"), 1234, 70)}
        with patch.object(cn, "_participants", return_value=records):
            early = cn.features(target, history, target["start"])
            self.assertEqual(early["cn_players_last"], 0)
            f = cn.features(target, history, stamp("2020-11-24"))
            self.assertEqual(f["cn_players_last"], 150)
            self.assertAlmostEqual(f["cn_channel_ratio"], 1 / 3)
            self.assertEqual(f, cn.features(target, [previous], stamp("2020-11-24")))

    def test_external_event_not_known_until_publication(self):
        e = event(1, stamp("2026-03-10"), stamp("2026-03-11"))
        records = [(stamp("2026-03-10", 10), stamp("2026-03-10", 8),
                    stamp("2026-03-10", 14), -0.5)]
        with patch.object(cn, "_external", return_value=records):
            f = cn.features(e, [e], stamp("2026-03-10", 9))
            self.assertEqual(f["cn_external_past"], 0)
            self.assertEqual(f["cn_external_left"], 0)
            f = cn.features(e, [e], stamp("2026-03-10", 12))
            self.assertAlmostEqual(f["cn_external_past"], -0.5 * 4 / 12)
            self.assertAlmostEqual(f["cn_external_left"], -0.5 * 2 / 12)
        with self.assertRaises(ValueError):
            cn._timestamp("2026-03-10T08:00:00")

    def test_calendar_fallback_and_endpoints_are_finite(self):
        e = event(9999, stamp("2099-02-28"), stamp("2099-03-03"))
        for asof in (e["start"], e["end"]):
            result = cn.features(e, [e], asof)
            self.assertEqual(result["cn_calendar_known"], 0)
            self.assertTrue(all(math.isfinite(x) for x in result.values()))
        with self.assertRaises(ValueError):
            cn.features(e, [e], e["end"] + 1)

    def test_imported_snapshot(self):
        records = cn._participants()
        self.assertEqual(records[330][1:], (79272, 34798))
        self.assertGreaterEqual(len(records), 256)


if __name__ == "__main__":
    unittest.main()
