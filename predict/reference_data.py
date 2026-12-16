"""Standalone Bestdori reference catalogues. Preserve each server's raw fields."""
from __future__ import annotations

import json
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import NamedTemporaryFile

import requests

ROOT = Path(__file__).resolve().parent
FILES = ('cards/all.5.json', 'characters/main.3.json', 'degrees/all.3.json')
TTL_SECONDS = 6 * 3600
LOG = logging.getLogger(__name__)


def display_name(entry, field):
    """Only descriptive text can borrow another locale from this same record."""
    if field not in ('characterName', 'prefix', 'degreeName'):
        raise ValueError(f'Not a display field: {field}')
    values = entry.get(field)
    if isinstance(values, list):
        for index in (3, 0):
            if index < len(values) and isinstance(values[index], str) and values[index].strip():
                return values[index].strip()
    return None


def _parse(filename, payload):
    rows = json.loads(payload)
    if not isinstance(rows, dict) or not rows:
        raise ValueError('empty reference catalogue')
    for key, row in rows.items():
        if not key.isdecimal() or not isinstance(row, dict):
            raise ValueError('invalid reference record')
        if filename == FILES[0]:
            release = row.get('releasedAt')
            valid = (type(row.get('characterId')) is int and type(row.get('rarity')) is int
                     and isinstance(row.get('type'), str) and isinstance(release, list)
                     and release and (not release[0] or str(release[0]).isdecimal()))
        elif filename == FILES[1]:
            valid = type(row.get('bandId')) is int and isinstance(row.get('characterName'), list)
        else:
            valid = all(isinstance(row.get(field), list) and
                        all(isinstance(v, str) or v is None for v in row[field])
                        for field in ('degreeType', 'rank', 'baseImageName'))
        if not valid:
            raise ValueError(f'invalid {filename} record {key}')
    return rows


def _replace(target, payload):
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = NamedTemporaryFile(dir=target.parent, suffix='.part', delete=False)
    try:
        with tmp:
            tmp.write(payload)
        Path(tmp.name).replace(target)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def _load_one(filename, api, data, refresh):
    target = data / 'reference' / filename
    known = {}
    for local in (target, api / filename):
        try:
            known = _parse(filename, local.read_bytes())
            if local == target and 0 <= time.time() - local.stat().st_mtime < TTL_SECONDS:
                return known
            break
        except FileNotFoundError:
            continue
        except (OSError, ValueError) as exc:
            LOG.warning('Ignoring invalid %s: %s', local, exc)
    if refresh:
        try:
            r = requests.get('https://bestdori.com/api/' + filename, timeout=(3, 8))
            r.raise_for_status()
            incoming = _parse(filename, r.content)
            if not known.keys() <= incoming.keys():
                raise ValueError('incomplete catalogue')
            _replace(target, r.content)
            return incoming
        except (OSError, ValueError) as exc:
            LOG.warning('Keeping last valid %s: %s', filename, exc)
    return known


def load(api: Path, data: Path, refresh=False):
    """Return cards, characters and degrees. Offline reads make no network or disk changes."""
    if not refresh:
        return tuple(_load_one(name, api, data, False) for name in FILES)
    # Independent requests run together, and one unavailable index cannot suppress the rest.
    with ThreadPoolExecutor(max_workers=len(FILES)) as workers:
        jobs = [workers.submit(_load_one, name, api, data, True) for name in FILES]
        return tuple(job.result() for job in jobs)


if __name__ == '__main__':
    tables = load(ROOT.parent / 'cache/bestdori.com/api', ROOT / 'data', refresh=True)
    for name, table in zip(FILES, tables):
        print(name, len(table))
