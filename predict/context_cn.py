"""National-server calendar and *lagged* attendance features, in UTC+8.

Only refreshing participants.json needs openpyxl. All model inputs use the local
snapshots and the supplied observation time, never the computer's current clock.
"""
from __future__ import annotations

import argparse
import json
from calendar import monthrange
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache
from math import cos, sin, tau
from pathlib import Path
from statistics import median

ROOT = Path(__file__).resolve().parent
WORKBOOK = ROOT / "data/playernumber.xlsx"
UPSTREAM = ("https://raw.githubusercontent.com/Yamamoto-2/"
            "tsugu-bangdream-bot/master/backend/config/playernumber.xlsx")
CN = timezone(timedelta(hours=8))
HOUR = 3_600_000
DAY = 24 * HOUR
# The workbook has end dates, not publication timestamps. Wait a full day after
# the recorded end date, and at least 24 h after the actual scheduled close.
PUBLICATION_DELAY = DAY
# See src/types/monthlyRankingPeriod.ts, MONTHLY_RANKING_EPOCH_BY_SERVER.
MONTHLY_START = datetime(2025, 2, 1, 13, tzinfo=CN).timestamp() * 1000


def refresh_participants(path: Path) -> None:
    """Read B服 and 渠道 separately. The two rankings have distinct player pools."""
    from openpyxl import load_workbook

    book = load_workbook(path, read_only=True, data_only=True)
    records = {}
    try:
        for sheet, key in (("B服", "b"), ("渠道", "channel")):
            rows = book[sheet].values
            header = next(rows)
            positions = [header.index(c) for c in ("活动编号", "结束时间", "当期人数")]
            for row in rows:
                eid, end, count = (row[i] for i in positions)
                if not (isinstance(count, int) and count > 0):
                    continue  # placeholders and missing data
                if not isinstance(eid, int) or not isinstance(end, datetime):
                    raise ValueError(f"Invalid attendance row in {sheet}: {eid}, {end}")
                item = records.setdefault(eid, {"id": eid, "end_date": ""})
                if key in item:
                    raise ValueError(f"Duplicate {sheet} event {eid}")
                item[key] = count
                item["end_date"] = max(item["end_date"], end.date().isoformat())
    finally:
        book.close()
    if not any("b" in r for r in records.values()):
        raise ValueError("B服 sheet has no valid counts")
    target = ROOT / "participants.json"
    if target.exists():
        for row in _read("participants.json"):
            records[row["id"]] = {**row, **records.get(row["id"], {})}
    result = sorted(records.values(), key=lambda r: (r["end_date"], r["id"]))
    content = ",\n".join("  " + json.dumps(r) for r in result)
    staging = target.with_suffix(".tmp")
    staging.write_text("[\n" + content + "\n]\n", encoding="utf-8")
    staging.replace(target)
    _participants.cache_clear()


def _read(name):
    return json.loads((ROOT / name).read_text(encoding="utf-8-sig"))


@lru_cache(maxsize=1)
def _participants():
    records = {}
    for row in _read("participants.json"):
        midnight = datetime.fromisoformat(row["end_date"]).replace(tzinfo=CN)
        records[row["id"]] = (int(midnight.timestamp() * 1000) + DAY,
                              row.get("b"), row.get("channel"))
    return records


def _attendance(event, events, asof):
    records = _participants()
    history = []
    for other in events:
        eid = other["id"]
        if eid == event["id"] or eid not in records:
            continue
        end = other["end"]
        midnight, count, channel = records[eid]
        if not count or end > event["start"] or max(end, midnight) + PUBLICATION_DELAY > asof:
            continue
        history.append((end, count, channel, other["type"], other))
    history.sort(key=lambda r: r[0], reverse=True)
    latest = history[0] if history else (asof, 0, None, None)
    recent = [r[1] for r in history[:5]]
    previous = [r[1] for r in history[5:10]]
    same = [r[1] for r in history if r[3] == event["type"]][:5]
    ratios = [r[2] / r[1] for r in history[:5] if r[2]]
    level = median(recent) if recent else 0
    out = {
        "cn_players_last": latest[1],
        "cn_players_age_days": (asof - latest[0]) / DAY if history else -1,
        "cn_players_median5": level,
        "cn_players_type_median5": median(same) if same else level,
        "cn_players_growth": level / median(previous) - 1 if previous else 0,
        "cn_channel_ratio": median(ratios) if ratios else 0,
    }
    # Relative turnout for earlier appearances, not a character popularity poll.
    # Compare against the previous 5 events and shrink sparse roles toward 1.
    seen = {"cast": [], "banner": [], "stamp": []}
    cast = set(event.get("members", []))
    stamps = set(event.get("stamp_members", []))
    banner = event.get("banner_proxy")
    for i, (end, count, _, _, old) in enumerate(history):
        if i+5 >= len(history) or event["start"] - end > 730*DAY:
            break
        ratio = count / median(x[1] for x in history[i+1:i+6])
        adj = min(2., max(.5, ratio)) - 1
        if cast.intersection(old.get("members", [])):
            seen["cast"].append(adj)
        if banner and old.get("banner_proxy") == banner:
            seen["banner"].append(adj)
        if stamps.intersection(old.get("stamp_members", [])):
            seen["stamp"].append(adj)
    for kind, samples in seen.items():
        out[f"cn_{kind}_turnout_index"] = 1 + sum(samples)/(len(samples)+3)
        out[f"cn_{kind}_turnout_count"] = len(samples)
    return out


def _days(year, spans):
    for token in spans.split():
        pair = token.split("-")
        left, right = (datetime.strptime(year + s, "%Y%m%d").date()
                       for s in (pair[0], pair[-1]))
        while left <= right:
            yield left
            left += timedelta(days=1)


@lru_cache(maxsize=1)
def _calendar():
    config = _read("cn_calendar.json")
    dates = {}
    for year, schedule in config["years"].items():
        for key in ("off", "work"):
            for day in _days(year, schedule[key]):
                if day in dates:
                    raise ValueError(f"Duplicate calendar day {day}")
                dates[day] = key
    changes = [(date.fromisoformat(a["known_from"]), set(map(date.fromisoformat, a["off"])))
               for a in config["amendments"]]
    return dates, changes, set(map(int, config["years"]))


def _day_flags(day, known_on):
    schedule, changes, years = _calendar()
    off = schedule.get(day) == "off" or any(
        known_on >= published and day in dates for published, dates in changes)
    makeup = schedule.get(day) == "work" and not off
    weekend = day.weekday() >= 5
    return off or (weekend and not makeup), off, makeup, weekend, day.year in years


def _overlap(start, end, left, right):
    return max(0, min(end, right) - max(start, left))


@lru_cache(maxsize=8192)
def _fractions(start, end, known_on):
    """Integrate durations over partial calendar days, independent of sample rate."""
    lengths = [0] * 7
    midnight = (start + 8 * HOUR) // DAY * DAY - 8 * HOUR
    while midnight < end:
        day = datetime.fromtimestamp(midnight / 1000, CN).date()
        duration = _overlap(start, end, midnight, midnight + DAY)
        for i, flag in enumerate(_day_flags(day, known_on)):
            lengths[i] += duration * flag
        lengths[5] += _overlap(start, end, midnight, midnight + 7 * HOUR)
        if midnight >= MONTHLY_START and day.day >= monthrange(day.year, day.month)[1] - 1:
            lengths[6] += duration  # last 48 hours before the monthly cutoff
        midnight += DAY
    return tuple(x / max(1, end - start) for x in lengths)


def _timestamp(iso):
    stamp = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    if stamp.utcoffset() is None:
        raise ValueError(f"Time zone required in external_events.json: {iso}")
    return int(stamp.timestamp() * 1000)


@lru_cache(maxsize=1)
def _external():
    records = []
    for row in _read("external_events.json")["events"]:
        published, start, end = (_timestamp(row[k]) for k in ("published_at", "start", "end"))
        weight = float(row["weight"])
        if end <= start or not -1 <= weight <= 1 or not row["source"] or not row["name"]:
            raise ValueError(f"Invalid external event: {row}")
        records.append((published, start, end, weight))
    return records


def features(event: dict, events: list[dict], asof: int) -> dict[str, float]:
    """Return numeric features at a millisecond timestamp inside the CN event."""
    start, end = event["start"], event["end"]
    if end <= start or not start <= asof <= end:
        raise ValueError("Expected event.start <= asof <= event.end and positive duration")
    now = datetime.fromtimestamp(asof / 1000, CN)
    close = datetime.fromtimestamp(end / 1000, CN)
    past, future = (_fractions(a, b, now.date()) for a, b in ((start, asof), (asof, end)))
    phase = tau * (now.hour + now.minute / 60) / 24
    out = {
        "cn_hour_sin": sin(phase), "cn_hour_cos": cos(phase),
        "cn_rest_now": _day_flags(now.date(), now.date())[0],
        "cn_rest_close": _day_flags(close.date(), now.date())[0],
        "cn_close_weekday": close.weekday(),
        "cn_monthly_active": asof >= MONTHLY_START and (now.day > 1 or now.hour >= 13),
        "cn_calendar_known": future[4] if end > asof else past[4],
    }
    for i, label in enumerate(("rest", "holiday", "makeup", "weekend", None, "night", "month_last48")):
        if label:
            out[f"cn_{label}_past"] = past[i]
            out[f"cn_{label}_left"] = future[i]
    for label, a, b in (("past", start, asof), ("left", asof, end)):
        out[f"cn_external_{label}"] = sum(
            weight * _overlap(a, b, left, right) / max(1, b - a)
            for published, left, right, weight in _external() if published <= asof
        )
    out.update(_attendance(event, events, asof))
    return {k: float(v) for k, v in out.items()}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description="刷新国服历史参与人数，保留两个工作表各自的口径")
    source = cli.add_mutually_exclusive_group()
    source.add_argument("--workbook", type=Path)
    source.add_argument("--refresh", action="store_true")
    args = cli.parse_args()
    if args.refresh:
        import requests
        from io import BytesIO
        response = requests.get(UPSTREAM, timeout=20)
        response.raise_for_status()
        refresh_participants(BytesIO(response.content))
        WORKBOOK.parent.mkdir(parents=True,exist_ok=True)
        WORKBOOK.write_bytes(response.content)
    else:
        refresh_participants(args.workbook or (WORKBOOK if WORKBOOK.exists() else
                             ROOT.parent / "config" / "playernumber.xlsx"))
    print('Last attendance record:',_read("participants.json")[-1])
