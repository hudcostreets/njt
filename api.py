#!/usr/bin/env -S uv run --quiet --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["click", "requests", "gtfs-realtime-bindings"]
# ///
"""NJ TRANSIT Developer API client (bus GTFS-RT, for now).

Credentials come from `$NJT_API_USERNAME` and `$NJT_API_PASSWORD` (see `.envrc`). Tokens are cached
(mode 600) under `~/.cache/njt/`, and never printed.
"""
import json
import os
import sys
import time
from collections import Counter
from csv import DictReader
from datetime import datetime, timezone
from functools import partial
from io import TextIOWrapper
from pathlib import Path
from zipfile import ZipFile

from click import Choice, argument, group, option
from google.transit.gtfs_realtime_pb2 import FeedMessage
from requests import Response, post

err = partial(print, file=sys.stderr)

BASE = 'https://pcsdata.njtransit.com/api'
APP = 'GTFSG2'
CACHE_DIR = Path.home() / '.cache' / 'njt'
TOKEN_MAX_AGE = 20 * 3600  # NJT: tokens "typically" expire after 24h
FEEDS = {
    'alerts': 'getAlerts',
    'trips': 'getTripUpdates',
    'vehicles': 'getVehiclePositions',
}


def token_path(app: str = APP) -> Path:
    return CACHE_DIR / f'{app}-token.json'


def get_token(app: str = APP, refresh: bool = False) -> str:
    path = token_path(app)
    if not refresh and path.exists():
        cached = json.loads(path.read_text())
        if time.time() - cached['fetched_at'] < TOKEN_MAX_AGE:
            return cached['token']
    res = post(
        f'{BASE}/{app}/authenticateUser',
        files={
            'username': (None, os.environ['NJT_API_USERNAME']),
            'password': (None, os.environ['NJT_API_PASSWORD']),
        },
        timeout=30,
    )
    res.raise_for_status()
    body = res.json()
    token = body.get('UserToken')
    if body.get('Authenticated') != 'True' or not token:
        raise RuntimeError(f'{app} auth failed: {({k: v for k, v in body.items() if k != "UserToken"})}')
    CACHE_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        json.dump({'token': token, 'fetched_at': time.time()}, f)
    err(f'{app}: fetched new token, cached at {path}')
    return token


def is_error(res: Response) -> bool:
    """Feeds return protobuf on success, JSON (e.g. `{"errorMessage": "Invalid token."}`) on failure."""
    return 'json' in res.headers.get('Content-Type', '') or res.content[:1] == b'{'


def fetch_res(endpoint: str, app: str = APP) -> Response:
    for refresh in (False, True):
        res = post(f'{BASE}/{app}/{endpoint}', files={'token': (None, get_token(app, refresh=refresh))}, timeout=60)
        res.raise_for_status()
        if not is_error(res):
            return res
        err(f'{endpoint}: {res.text[:200]}')
    raise RuntimeError(f'{endpoint} failed after token refresh')


def fetch(endpoint: str, app: str = APP) -> bytes:
    return fetch_res(endpoint, app).content


def read_csv(zf: ZipFile, name: str) -> list[dict]:
    with zf.open(name) as f:
        return list(DictReader(TextIOWrapper(f, 'utf-8-sig')))


@group()
def cli():
    """NJ TRANSIT Developer API client."""


@cli.command()
@option('-f', '--force', is_flag=True, help='Fetch a new token even if the cached one looks fresh')
def token(force: bool):
    """Ensure a cached GTFS-RT (bus) token exists; prints its age, never its value."""
    get_token(refresh=force)
    cached = json.loads(token_path().read_text())
    print(f'{APP} token: {len(cached["token"])} chars, age {(time.time() - cached["fetched_at"]) / 3600:.1f}h')


@cli.command()
@option('-o', '--out', default='tmp/gtfs/g2/bus_g2.zip', help='Path to write the zip to')
def static(out: str):
    """Download the G2 bus static GTFS (the schedule the G2 RT feeds' IDs refer to)."""
    data = fetch('getGTFS')
    path = Path(out)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    with ZipFile(path) as zf:
        members = ', '.join(f'{i.filename} ({i.file_size:,})' for i in zf.infolist())
    print(f'{path}: {len(data):,} bytes: {members}')


@cli.command()
@option('-g', '--gtfs', default='tmp/gtfs/g2/bus_g2.zip', help='Static GTFS zip to join RT route/trip IDs against ("" to skip)')
@option('-o', '--out-dir', default='tmp/rt', help='Directory to save the raw protobuf in')
@argument('feed', type=Choice(list(FEEDS)), required=False, default='vehicles')
def rt(
    gtfs: str,
    out_dir: str,
    feed: str,
):
    """Fetch a bus GTFS-RT feed, save the raw protobuf, and summarize it."""
    data = fetch(FEEDS[feed])
    now = datetime.now(timezone.utc)
    out = Path(out_dir) / f'{feed}-{now:%Y%m%dT%H%M%SZ}.pb'
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(data)
    msg = FeedMessage()
    msg.ParseFromString(data)
    ts = msg.header.timestamp
    print(f'{out}: {len(data):,} bytes, {len(msg.entity):,} entities, feed ts {datetime.fromtimestamp(ts, timezone.utc):%H:%M:%SZ} ({now.timestamp() - ts:.0f}s old)')
    if feed == 'alerts':
        for e in msg.entity[:10]:
            texts = e.alert.header_text.translation
            print(f'  {texts[0].text if texts else "(no header)"}')
        return
    if feed == 'trips':
        tus = [e.trip_update for e in msg.entity if e.HasField('trip_update')]
        print(f'  {len(tus):,} trip updates, {sum(len(tu.stop_time_update) for tu in tus):,} stop-time updates')
        trips = [tu.trip for tu in tus]
    else:
        vs = [e.vehicle for e in msg.entity if e.HasField('vehicle')]
        print(f'  {len(vs):,} vehicles, {sum(v.HasField("position") for v in vs):,} with positions')
        trips = [v.trip for v in vs]
    route_ids = Counter(t.route_id for t in trips)
    trip_ids = {t.trip_id for t in trips if t.trip_id}
    names = {}
    if gtfs and Path(gtfs).exists():
        with ZipFile(gtfs) as zf:
            routes = read_csv(zf, 'routes.txt')
            static_trips = {r['trip_id'] for r in read_csv(zf, 'trips.txt')}
        names = {r['route_id']: r['route_short_name'] for r in routes}
        print(f'  vs. {gtfs}: {sum(r in names for r in route_ids)}/{len(route_ids)} route_ids, {len(trip_ids & static_trips):,}/{len(trip_ids):,} trip_ids match')
    print('  top routes:', ', '.join(f'{names.get(r, r)}={n}' for r, n in route_ids.most_common(15)))


@cli.command()
@option('-d', '--duration', default=120, help='Seconds to probe for')
@option('-i', '--interval', default=5, help='Seconds between polls of each feed')
@argument('feeds', nargs=-1, type=Choice(list(FEEDS)))
def probe(
    duration: int,
    interval: int,
    feeds: tuple[str, ...],
):
    """Poll RT feeds without saving them; report how often each feed's header timestamp advances."""
    feeds = feeds or tuple(FEEDS)
    changes = {f: [] for f in feeds}
    end = time.time() + duration
    while time.time() < end:
        start = time.time()
        for f in feeds:
            res = fetch_res(FEEDS[f])
            msg = FeedMessage()
            msg.ParseFromString(res.content)
            ts = msg.header.timestamp
            if not changes[f] or changes[f][-1] != ts:
                changes[f].append(ts)
            enc = res.headers.get('Content-Encoding', '-')
            print(f'{datetime.now(timezone.utc):%H:%M:%S} {f:8} ts={ts} age={time.time() - ts:4.0f}s enc={enc} wire={res.headers.get("Content-Length", "?")} body={len(res.content):,}')
        time.sleep(max(0., interval - (time.time() - start)))
    for f, tss in changes.items():
        gaps = [b - a for a, b in zip(tss, tss[1:])]
        print(f'{f}: {len(tss)} distinct header timestamps; gaps between them (s): {gaps}')


if __name__ == '__main__':
    cli()
