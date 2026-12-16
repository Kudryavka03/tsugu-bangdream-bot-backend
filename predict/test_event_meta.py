import io
import json
import math
import tempfile
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from unittest.mock import patch

import event_meta as meta


def event(i, start):
    return {"id": i, "start": start, "end": start + meta.DAY, "type": "versus",
            "members": [2, 5], "banner_proxy": 2, "stamp_members": [5], "band": 1}


class MetadataTest(unittest.TestCase):
    def test_history_and_labels_respect_cutoff(self):
        now = 1_780_000_000_000
        e = event(3, now)
        e["labels"] = [{"known_at": now + 20, "banner": 4, "next_heat": .7},
                       {"known_at": now + 10, "banner": 2, "farmable": 1}]
        past = event(4, now - 5 * meta.DAY)
        future = event(1, now + 10 * meta.DAY)
        old = event(2, now - 400 * meta.DAY)
        events = [old, e, past, future]
        initial = meta.features(e, events, now)
        self.assertTrue(math.isnan(initial["meta_label_farmable"]))
        self.assertEqual(initial["meta_band_count_365d"], 1)
        self.assertEqual(initial["meta_stamp_gap_days"], 4)
        self.assertEqual(initial["meta_banner_count_365d"], 1)
        self.assertEqual(initial["meta_cast_overlap_90d"], 1)
        self.assertTrue(math.isnan(meta.features(e, events, now + 10)["meta_farm_next"]))
        late = meta.features(e, events, now + 20)
        self.assertEqual(late["meta_banner_id"], 4)
        self.assertEqual(late["meta_farm_next"], .7)
        self.assertEqual(late["meta_banner_count_365d"], 0)
        with self.assertRaises(ValueError):
            meta.features(e, events, now - 1)

    def test_tier_boundary_per_voice_stamp_is_not_a_single_maximum(self):
        row = {"id": 1}
        rank = [{"rewardType": "degree", "toRank": n} for n in (500, 1000, 1500, 2000)]
        rank.extend({"rewardType": "voice_stamp", "rewardId": sid, "toRank": n}
                    for sid, n in [(1, 10), (1, 1500), (10002, 10), (10002, 500)])
        details = {"rankingRewards": [None, None, None, rank]}
        stamps = {"1": {"imageName": ["stamp_003011", None, None, None]},
                  "10002": {"imageName": ["stamp_009001", None, None, None]}}
        meta._rewards(row, details, {}, stamps)
        self.assertEqual(row["voice_tiers"], [500, 1500])
        self.assertEqual(row["t1500"], 1)
        self.assertEqual(row["stamp_members"], [3])
        unknown = {"id": 2}
        meta._rewards(unknown, {"rankingRewards": [rank]}, {}, {})
        self.assertIsNone(unknown["t1500"])
        self.assertNotIn("voice_tiers", unknown)

    def test_download_skips_local_and_selects_newest_by_start(self):
        def raw(start):
            return {"startAt": [None] * 3 + [start], "endAt": [None] * 3 + [start + meta.DAY],
                    "eventName": ["Event"], "assetBundleName": "popipa_wedding",
                    "eventType": "challenge"}

        def detail(e):
            return dict(e, rankingRewards=[None] * 3 + [[{"rewardType": "degree", "toRank": 1500}]],
                        pointRewards=[None] * 3 + [[{"rewardType": "star", "point": "100", "rewardQuantity": 20}]])

        with tempfile.TemporaryDirectory(dir=meta.ROOT) as tmp:
            base = Path(tmp)
            remote, output, labels = base / "events_remote.json", base / "events.json", base / "labels.json"
            local = base / "event_details"
            local.mkdir()
            listing = {str(n): raw(1_780_000_000_000 - n * 2 * meta.DAY) for n in (1, 2, 3)}
            (local / "1.json").write_text(json.dumps(detail(listing["1"])), encoding="utf8")
            responses = [io.BytesIO(json.dumps(obj).encode()) for obj in (listing, detail(listing["2"]))]
            with patch.object(meta, "urlopen", side_effect=responses) as get, patch.object(meta.time, "sleep"):
                built = meta.build(base, remote, output, labels, download=2)
            self.assertEqual([r["id"] for r in built], [3, 2, 1])
            self.assertEqual(get.call_count, 2)
            self.assertTrue(get.call_args.args[0].full_url.endswith("/2.json"))
            self.assertEqual(built[1]["reward_stars"], 20)
            self.assertIn("wedding", built[0]["themes"])
            self.assertNotIn("reward_stars", built[0])
            # Stale index and network error must leave existing metadata untouched.
            with patch.object(meta, "urlopen", side_effect=[io.BytesIO(b"{}"), TimeoutError()]), \
                    patch.object(meta.time, "sleep"), redirect_stderr(io.StringIO()):
                again = meta.build(base, remote, output, labels, download=3)
            self.assertEqual(again, built)
            self.assertEqual(meta._read(remote), listing)
            labels.write_text('[{"id":1,"known_at":1700000000,"farmable":1}]', encoding="utf8")
            with self.assertRaises(ValueError):
                meta.build(base, remote, output, labels)
            self.assertEqual(meta._read(output), built)

    def test_catalogue_invariants(self):
        events = meta._read(meta.ROOT / "events.json")
        lookup = {e["id"]: e for e in events}
        self.assertEqual(len(lookup), len(events))
        self.assertEqual(events, sorted(events, key=lambda e: (e["start"], e["id"])))
        self.assertEqual(lookup[309]["voice_tiers"], [1000])
        self.assertEqual(lookup[311]["voice_tiers"], [500, 1500])
        self.assertEqual(lookup[312]["t1500"], 0)
        self.assertEqual(lookup[325]["band"], 0)
        self.assertEqual(lookup[332]["band"], 1)
        self.assertEqual(lookup[332]["banner_proxy"], 4)
        sets = [meta.features(e, events, e["start"]) for e in events]
        self.assertTrue(all(f.keys() == sets[0].keys() for f in sets))
        self.assertTrue(all(type(v) is float for f in sets for v in f.values()))


if __name__ == "__main__":
    unittest.main()
