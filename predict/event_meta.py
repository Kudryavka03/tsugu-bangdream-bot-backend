"""Create the CN event catalogue and extract only information available at a cutoff.

Run `python event_meta.py --refresh --download 90` for an online refresh.
Omitting --download rebuilds from the local snapshots, including events.json.
An optional event_labels.json is a list of partial revisions, for example
[{"id":123,"known_at":1700000000000,"badge_appeal":0.7,"farmable":1}].
known_at is the first publication time (Unix ms), not the event start.
Other keys are popularity, next_heat, stamp_appeal (0..1) and banner (character ID).
A label with no historical measurements cannot by itself teach a model an effect.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
from collections import defaultdict
from http.client import HTTPException
from math import nan
from pathlib import Path
from urllib.request import Request, urlopen

import reference_data
import schedule_cn

ROOT = Path(__file__).resolve().parent
DAY = 86_400_000
MODES = ("story", "versus", "challenge", "live_try", "mission_live", "festival", "medley")
BANDS = (1, 2, 3, 4, 5, 18, 21, 45)
# Keyword hits in the CN name and asset ID are proxies. No match means unclassified.
THEMES = {
    "wedding": r"wedding|婚礼|婚纱|新娘",
    "summer": r"summer|seaside|mizugi|natsuyasumi|夏日|盛夏|暑假|泳装|海滨",
    "festival": r"tanabata|yukata|hanabi|natsumatsuri|七夕|烟花|浴衣|祭典",
    "winter": r"christmas|xmas|winter|圣诞|平安夜|冬日",
    "newyear": r"new_?year|syogatu|新春|新年|春节",
    "valentine": r"valentine|white_?day|情人节|白色情人",
    "halloween": r"halloween|万圣|trick.or.treat",
    "school": r"school|sotsugyo|university|毕业|校园|学园|学生会|文化节",
    "tour": r"_tour|巡演|巡回|演唱会",
    "collab": r"collabo|联动|联名|persona2018|railgun|rezero",
    "anniversary": r"anniversary|back.?stage.?pass|_shuffle|_omnibus|周年",
}
LABELS = ("badge_appeal", "popularity", "next_heat", "stamp_appeal", "farmable")


def _read(path: Path, missing=None):
    if not path.exists():
        return {} if missing is None else missing
    return json.loads(path.read_text(encoding="utf-8-sig"))


def _cn(obj, field):
    return schedule_cn.field(obj,field,3)


def _jp(obj, field):
    return schedule_cn.field(obj,field,0)


def _window(obj):
    return schedule_cn.window(obj)


class _Bestdori:
    """Serial requests. Validate each response before replacing any local file."""
    def __init__(self):
        self.last = 0.

    def download(self, filename, path, check, category="events"):
        url = f"https://bestdori.com/api/{category}/{filename}"
        try:
            wait = self.last + .6 - time.monotonic()
            if wait > 0:
                time.sleep(wait)
            self.last = time.monotonic()
            request = Request(url, headers={"User-Agent": "Tsugu-Backend/1.0 (+Bestdori event metadata)",
                                            "Accept": "application/json"})
            with urlopen(request, timeout=10) as response:
                data = response.read()
            parsed = json.loads(data)
            if not isinstance(parsed, dict) or not check(parsed):
                raise ValueError("missing or stale CN metadata")
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(".json.part")
            tmp.write_bytes(data)
            tmp.replace(path)
            return parsed
        except (OSError, HTTPException, ValueError, TypeError, KeyError, IndexError, AttributeError) as exc:
            print(f"Skipping {url}: {exc}", file=sys.stderr)
            return {}


def _detail(api, data, eid, window, client, *, estimated=False):
    target = data / "event_details" / f"{eid}.json"

    def valid(d):
        return (_window(d) and (estimated or _window(d)==window)
                and _cn(d, "rankingRewards") and _cn(d, "pointRewards"))

    fallback = {}
    for path in (target, api / f"events/{eid}.json"):
        d = _read(path)
        if valid(d):
            return d
        if not fallback and (_window(d) or _jp(d,"pointRewards")):
            fallback = d
    if client:
        def usable(d):
            return bool(valid(d) or (_window(d) and (estimated or _window(d)==window))
                        or (not _window(d) and not _window(fallback) and _jp(d,"pointRewards")))
        fresh = client.download(target.name,target,usable)
        if fresh:
            return fresh
    return fallback


def _degree_index(degrees):
    by_event = defaultdict(set)
    for d in degrees.values():
        match = re.fullmatch(r"degree_event(\d+)_point", _cn(d, "baseImageName") or "")
        rank = str(_cn(d, "rank"))
        if match and _cn(d, "degreeType") == "event_point" and rank.isdigit():
            by_event[int(match[1])].add(int(rank))
    return by_event


def refresh_stamps(target=ROOT / 'data/stamps_remote.json'):
    old = _read(target)
    def complete(index):
        return bool(index) and all(k in index for k in old) and all(
            isinstance(entry, dict) and isinstance(entry.get('imageName'),list)
            for entry in index.values())
    return _Bestdori().download('all.2.json',target,complete,'stamps')


def stamp_character(asset):
    """The 3-digit character prefix precedes a sequence number, never a reward ID."""
    name = (asset or '').strip().lower()
    if name == 'stamp_015014':  # CN #324 upstream typo, same override as src/types/Stamp.ts
        return 13
    match = re.fullmatch(r'stamp_(\d{3})(?:\d{3}|s\d+)',name)
    if match and 1 <= int(match[1]) <= 45:
        return int(match[1])
    return None


def _rewards(row, details, degrees, stamps, previous_rule=None):
    """Ordinary stamp identity can be shared. Only CN defines ranking thresholds."""
    rank = _cn(details, "rankingRewards") or []
    point = _cn(details, "pointRewards") or []
    jp_points = _jp(details,"pointRewards") or []
    if rank:
        row.pop("rule_estimated",None)
    elif previous_rule and ("voice_tiers" not in row or row.get("rule_estimated")):
        row["voice_tiers"] = list(previous_rule["voice_tiers"])
        row["voice_rank"] = max(row["voice_tiers"],default=0)
        row["rule_estimated"] = True
    boundaries = {int(r["toRank"]) for r in rank if r and r["rewardType"] == "degree"}
    tiers = sorted(boundaries or degrees.get(row["id"], ()) or row.get("tiers", []))
    if not tiers and previous_rule:
        tiers = list(previous_rule.get("tiers",[]))
    row.update(tiers=tiers, t1500=int(1500 in tiers) if 1000 in tiers and 2000 in tiers else None)
    if point:
        row["reward_max_pt"] = max(int(r["point"]) for r in point if r)
        for typ, key in (("star", "reward_stars"), ("live_boost_recovery_item", "boost_items")):
            row[key] = sum(r["rewardQuantity"] for r in point if r and r["rewardType"] == typ)
    voice = defaultdict(int)
    if rank:
        # One boundary per stamp. CN #311 grants separate rewards at T500 and T1500.
        for r in rank:
            if r and r["rewardType"] == "voice_stamp":
                sid = int(r["rewardId"])
                voice[sid] = max(voice[sid], int(r["toRank"]))
        row["voice_tiers"] = sorted(set(voice.values()))
        row["voice_rank"] = max(voice.values(), default=0)
    if point or rank or jp_points:
        # Preserve the reward association even when the stamp catalogue is unavailable.
        unlocks = {int(r["rewardId"]):int(r["point"]) for r in point
                   if r and r["rewardType"]=="stamp" and r.get("rewardId")}
        if not unlocks and not any(s<10000 for s in voice):
            unlocks = {int(r["rewardId"]):None for r in jp_points if r and
                       r.get("rewardType")=="stamp" and r.get("rewardId")}
            if unlocks:
                row["stamp_from_jp"] = True
        else:
            row.pop("stamp_from_jp",None)
        ids = sorted(set(unlocks)|set(voice))
        if not ids:
            return
        row["stamp_ids"] = ids
        previous = {v["id"]:v for v in row.get("ordinary_stamps",[])}
        ordinary = []
        for sid in row["stamp_ids"]:
            if sid>=10000:
                continue
            images = stamps.get(str(sid), {}).get("imageName") or []
            asset = images[3] if len(images)>3 else None
            origin = "cn" if asset else "jp"
            if stamp_character(asset) is None and images and stamp_character(images[0]) is not None:
                asset = images[0]
                origin = "jp"
            if not asset and sid in previous:
                asset,origin = previous[sid]["asset"],previous[sid]["source"]
            cid = stamp_character(asset)
            if cid is not None:
                tier = voice.get(sid)
                if not rank:
                    tier = previous.get(sid,{}).get('tier') or row.get('voice_rank') or None
                ordinary.append(dict(id=sid,asset=asset,source=origin,character=cid,
                                     unlock_pt=unlocks.get(sid),tier=tier))
        if ordinary:
            row["ordinary_stamps"] = ordinary
            row["stamp_members"] = sorted({v["character"] for v in ordinary})
            row.pop("stamp_names",None)


def _card_signals(row, raw, cards, releases):
    # The first listed bonus card is a reproducible proxy, not an image annotation.
    effects = sorted(raw.get("members") or [], key=lambda c: c["seq"])
    selected = [cards.get(str(m["situationId"])) for m in effects]
    method = "first_bonus_card"
    if not effects:
        # Earlier events lack members. Use only already released JP cards, with
        # the same start timestamp and an event character, in card-ID order.
        jp = int((raw.get("startAt") or [0])[0] or 0)
        if jp and jp <= row["start"]:
            selected = [c for c in releases.get(jp, []) if c["characterId"] in row["members"]]
        method = "same_start_jp_card"
    if selected and all(selected):
        hero = selected[0]["characterId"]
        if hero in row["members"]:
            row.update(banner_proxy=hero, banner_method=method)
        row["limited_cards"] = sum(c["type"] in ("limited", "special") for c in selected)
        row["fes_cards"] = sum(c["type"] in ("dreamfes", "kirafes") for c in selected)
        row["max_rarity"] = max(c["rarity"] for c in selected)
    row.setdefault("banner_proxy", None)
    rewards = [cards.get(str(i)) for i in raw.get("rewardCards") or []]
    if rewards and all(rewards):
        row["reward_members"] = [c["characterId"] for c in rewards]
        row["reward_rarity"] = max(c["rarity"] for c in rewards)


def _labels(path):
    grouped = defaultdict(list)
    for label in _read(path, []):
        fields = set(label) - {"id", "known_at"}
        if not fields or fields - set(LABELS) - {"banner"}:
            raise ValueError(f"Unknown or empty event labels in {path}: {fields}")
        if type(label.get("known_at")) is not int or label["known_at"] < 10**12:
            raise ValueError("known_at must be Unix milliseconds")
        for k in fields:
            v = label[k]
            if k == "banner":
                if type(v) is not int or v <= 0:
                    raise ValueError("banner must be a positive character ID")
            elif type(v) not in (int, float) or not 0 <= v <= 1 or (k == "farmable" and v not in (0, 1)):
                raise ValueError(f"Invalid label {k}={v}")
        grouped[int(label["id"])].append(label)
    return grouped


def build(cache=ROOT.parent / "cache", remote=ROOT / "data/events_remote.json",
          output=ROOT / "events.json", labels=ROOT / "event_labels.json", download=0, now=None):
    """Merge complete CN windows. A stale all.6 index must not erase valid rows."""
    api = cache / "bestdori.com/api"
    now = int(time.time()*1000) if now is None else now
    client = _Bestdori()
    if download > 0:
        def valid_index(index):
            known = {k for k, e in _read(remote).items() if _window(e)}
            incoming = {k for k, e in index.items() if k.isdecimal() and isinstance(e,dict)
                        and (_window(e) or schedule_cn.window(e,0))
                        and e.get("eventType") and e.get("eventName")}
            return bool(incoming) and known <= incoming
        client.download("all.6.json", remote, valid_index)
    indexes = [_read(api / "events/all.6.json"),
               _read(cache / "cutoff-speed-preview-20261216/events.json"), _read(remote)]
    rows = {e["id"]: e for e in _read(output, []) if not e.get('schedule_estimated')}
    confirmed = {i:(r['start'],r['end']) for i,r in rows.items()}
    records = {}
    for index in indexes:
        if not isinstance(index, dict):
            raise ValueError("Expected a Bestdori events index")
        for key, raw in index.items():
            if not key.isdecimal() or not isinstance(raw,dict) or not raw.get("eventType"):
                continue
            eid = int(key)
            if _window(raw):
                confirmed[eid] = _window(raw)
            if eid not in records or _window(raw) or not _window(records[eid]):
                records[eid] = raw
    # A current detail may be translated before the full list, or vice versa.
    estimated, details = {}, {}
    for eid,window in schedule_cn.provisional(records,confirmed,now):
        detail = _detail(api,remote.parent,eid,window,client if download else None,estimated=True)
        details[eid] = detail
        if _window(detail):
            confirmed[eid] = _window(detail)
        elif window[0] <= now:
            estimated[eid] = window
    windows = {**confirmed,**estimated}
    raw_events = {k:v for k,v in records.items() if k in windows}
    if not raw_events and not rows:
        raise FileNotFoundError("No CN events found. Update data/events_remote.json first.")
    cards,chars,degree_table = reference_data.load(api,remote.parent)
    stamps = _read(api / "stamps/all.2.json")
    stamps.update(_read(remote.parent / "stamps_remote.json"))
    degrees = _degree_index(degree_table)
    releases = defaultdict(list)
    for cid in sorted(cards, key=int):
        card = cards[cid]
        if card["type"] in ("limited", "permanent", "special") and card["releasedAt"][0]:
            releases[int(card["releasedAt"][0])].append(card)
    # Reuse known band assignments if the catalogue is refreshed without the repo cache.
    for old in rows.values():
        for cid, band in zip(old.get("members", []), old.get("member_bands", [])):
            if band:
                chars.setdefault(str(cid), {"bandId": band})
        for cid, name in zip(old.get("members", []), old.get("member_names", [])):
            if name:
                chars.setdefault(str(cid), {}).setdefault("characterName", [None] * 3 + [name])

    def char_name(cid):
        return reference_data.display_name(chars.get(str(cid), {}), "characterName")

    ordered_ids = sorted(raw_events, key=lambda eid: windows[eid][0], reverse=True)
    # Future announcements should not consume the refresh budget for live events.
    recent = {i for i in ordered_ids if windows[i][0]<=now}
    targets = set([i for i in ordered_ids if i in recent][:download])
    if download:
        targets.update([i for i in ordered_ids if i not in recent][-1:])
    for eid in ordered_ids:
        raw = dict(raw_events[eid])
        row = rows.setdefault(eid, {"id": eid})
        start,end = windows[eid]
        detail = details[eid] if eid in details else _detail(
            api,remote.parent,eid,(start,end),client if eid in targets else None)
        if eid in estimated:
            row['schedule_estimated'] = True
        for key in ("characters","attributes","members","assetBundleName","rewardCards"):
            if not raw.get(key) and detail.get(key):
                raw[key] = detail[key]
        name = (_cn(raw,"eventName") or _cn(detail,"eventName") or row.get("name")
                or _jp(raw,"eventName") or _jp(detail,"eventName") or f"Event {eid}")
        asset = raw.get("assetBundleName") or row.get('asset','')
        row.update(start=start, end=end, type=raw["eventType"], name=name, asset=asset)
        row["themes"] = [k for k, rx in THEMES.items() if re.search(rx, f"{asset} {name}", re.I)]
        members = [int(c["characterId"]) for c in raw.get("characters") or []] or row.get("members",[])
        bands = [chars.get(str(cid), {}).get("bandId") for cid in members]
        row.update(members=members, member_bands=bands, band=None)
        row["member_names"] = [char_name(cid) for cid in members]
        if members and all(bands):
            row["band"] = bands[0] if len(set(bands)) == 1 else 0
        attrs = raw.get("attributes") or []
        row["attr"] = attrs[0]["attribute"] if len(attrs) == 1 else None
        row["char_bonus"] = max((c["percent"] for c in raw.get("characters") or []), default=0)
        row["attr_bonus"] = max((a["percent"] for a in attrs), default=0)
        row["card_bonus"] = max((c["percent"] for c in raw.get("members") or []), default=0)
        music = next((x for x in (_cn(raw,'musics'),_cn(detail,'musics'),
                                  _jp(raw,'musics'),_jp(detail,'musics')) if x is not None),None)
        if isinstance(music,list):
            row['songs'] = len(music)
        else:
            row.setdefault('songs',0)
        _card_signals(row, raw, cards, releases)
        row["banner_name_proxy"] = char_name(row["banner_proxy"])
        previous_rule = None
        if not _cn(detail,'rankingRewards') and (row.get('rule_estimated') or not row.get('ordinary_stamps')):
            previous_rule = max((p for p in rows.values() if p.get('end',now+1)<start and
                                 not p.get('rule_estimated') and 'voice_tiers' in p),
                                key=lambda p:p['end'],default=None)
        _rewards(row,detail,degrees,stamps,previous_rule)
        if row.get("stamp_members"):
            row["stamp_names"] = [char_name(cid) for cid in row["stamp_members"]]
    annotations = _labels(labels)
    for eid, row in rows.items():
        row.pop("labels", None)
        if eid in annotations:
            row["labels"] = sorted(annotations[eid], key=lambda v: v["known_at"])
    ordered = sorted(rows.values(), key=lambda r: (r["start"], r["id"]))
    # One complete event per line for readable diffs. Never expose a half-written file.
    text = ",\n".join(json.dumps(r, ensure_ascii=False, allow_nan=False, sort_keys=True) for r in ordered)
    tmp = output.with_suffix(".json.tmp")
    tmp.write_text("[\n" + text + "\n]\n", encoding="utf-8")
    tmp.replace(output)
    return ordered


def features(event: dict, events: list[dict], asof: int) -> dict[str, float]:
    """Numeric event features, missing measurements remain NaN.

    Historical exposure counts measure recurrence, not actual fan popularity.
    Future CN schedules and results never enter the history.
    """
    if asof < event["start"]:
        raise ValueError("Event metadata features require a cutoff at or after start")
    f = {}
    for name, keys, value in (("mode", MODES, event["type"]), ("band", BANDS, event.get("band")),
                              ("attr", ("happy", "cool", "pure", "powerful"), event.get("attr"))):
        for key in keys:
            f[f"meta_{name}_{key}"] = float(value == key) if value is not None else nan
    for key in THEMES:
        f["meta_theme_" + key] = float(key in event.get("themes", []))
    for key in ("t1500", "char_bonus", "attr_bonus", "card_bonus", "songs", "reward_max_pt",
                "boost_items", "reward_stars", "voice_rank", "limited_cards", "fes_cards",
                "max_rarity", "reward_rarity"):
        f["meta_" + key] = float(event[key]) if event.get(key) is not None else nan
    members = set(event.get("members", []))
    f["meta_member_count"] = float(len(members))
    f["meta_mixed"] = float(event["band"] == 0) if event.get("band") is not None else nan
    f["meta_tier_count"] = float(len(event.get("tiers", []))) or nan
    f["meta_voice_t500"] = float(500 in event["voice_tiers"]) if "voice_tiers" in event else nan
    f["meta_has_song_rank"] = float(event["type"] in ("versus", "medley", "challenge"))
    visible = {}
    for tag in sorted(event.get("labels", []), key=lambda t: t["known_at"]):
        if tag["known_at"] <= asof:
            visible.update(tag)
    for key in LABELS:
        f["meta_label_" + key] = float(visible.get(key, nan))
    f["meta_farm_next"] = f["meta_label_farmable"] * f["meta_label_next_heat"]
    banner = visible.get("banner") or event.get("banner_proxy")
    stamp = event.get("stamp_members", [])
    f["meta_banner_id"] = float(banner or nan)
    f["meta_stamp_id"] = float(stamp[0]) if len(stamp) == 1 else nan
    past = [e for e in events if 0 < event["start"] - e["end"] <= 365 * DAY]
    for key, matches in (
        ("band", [e for e in past if event.get("band") and e.get("band") == event["band"]]),
        ("banner", [e for e in past if banner and e.get("banner_proxy") == banner]),
        ("stamp", [e for e in past if stamp and set(stamp).intersection(e.get("stamp_members", []))]),
        ("mode", [e for e in past if e["type"] == event["type"]]),
    ):
        f[f"meta_{key}_count_365d"] = float(len(matches))
        f[f"meta_{key}_gap_days"] = ((event["start"] - max(e["end"] for e in matches)) / DAY
                                       if matches else nan)
    f["meta_cast_overlap_90d"] = sum(len(members.intersection(e.get("members", []))) for e in past
                                      if event["start"] - e["end"] <= 90 * DAY) / max(len(members), 1)
    return f


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Rebuild CN event metadata from local Bestdori snapshots")
    parser.add_argument("--refresh", action="store_true", help="Rebuild the catalogue (default action)")
    parser.add_argument("--download", type=int, default=0, metavar="N",
                        help="Refresh all.6, then fetch missing CN details for the latest N events")
    parser.add_argument("--cache", type=Path, default=ROOT.parent / "cache")
    parser.add_argument("--remote", type=Path, default=ROOT / "data/events_remote.json")
    parser.add_argument("--output", type=Path, default=ROOT / "events.json")
    parser.add_argument("--labels", type=Path, default=ROOT / "event_labels.json")
    args = parser.parse_args()
    if args.download < 0:
        parser.error("--download must be non-negative")
    if args.download:
        reference_data.load(args.cache/'bestdori.com/api',args.remote.parent,refresh=True)
        refresh_stamps(args.remote.parent / 'stamps_remote.json')
    built = build(args.cache, args.remote, args.output, args.labels, args.download)
    print("CN events:", len(built), "with rank metadata:", sum(bool(e.get("tiers")) for e in built))
