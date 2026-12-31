#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["click", "numpy", "polars", "scipy", "shapely"]
# ///
"""How fast buses really go on the frequency map's segments, from the archive's bus movement (`/api/tracks`).

Method:

1. Find the shapes that run along each segment of `corridors.geojson`, in each schedule version the days' trips come
   from (`derived/shapes/v1/`, the shapes the tracks were drawn along): gates across the segment every `STEP_M`, from
   `END_M` in from its start to `END_M` in from its end, crossed in order by a shape, as `corridors.py` finds the
   shapes on a segment, and within `SAME_M` of its line: tighter than `corridors.py`, whose segments take in ramps and
   lanes beside them (around the Lincoln Tunnel's helix) whose buses go at other speeds. A shape that covers the
   segment has a distance along it at the first gate (`a`) and the last (`b`).
2. For each weekday given, read every bus's movement from its hourly files (`../workers/lib/tracks.ts`): each trip's
   positions, drawn along its trip's shape between reports, simplified to within 10 m. Join each trip's pieces from
   consecutive hours, and look up its shape by its trip id, as the tracks builder did.
3. Place each of a trip's points along its shape: chains of points within `RADIUS_M` of it, each reachable from the
   one before (`BACK_M`, `MAX_SPEED`), as `shapes.ts` matches reports to shapes. One point that doesn't fit is passed
   over; two in a row (a detour) break the chain.
4. A bus passes a segment its shape covers when one chain of its points goes from before `a` to past `b`, and half or
   more of its points between are within `CLOSE_M` of the shape (else it's on a road beside the shape's). A pass's
   speed is `b - a` over the time between reaching `a` and reaching `b`, each interpolated between the points either
   side. Stops, lights and traffic all count: it's the speed a rider gets. A pass that includes the bus waiting at the
   start or end of its trip (at a terminal, say), or standing still for `WAIT_S` (laid over), doesn't count.
5. A segment's speed in a period is the total distance over the total time of every pass whose midpoint is in the
   period, so a slow pass counts for as long as it took. Segments with fewer than `MIN_RUNS` passes get none.
"""
import gzip
import json
import struct
import sys
from dataclasses import dataclass
from datetime import UTC, date, datetime
from functools import cache, partial
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

import numpy as np
import polars as pl
from click import Choice, argument, group, option
from scipy.optimize import isotonic_regression
from shapely import LineString, distance, points

from corridors import STEP_M, Network, Path2D, gate_crossings, to_xy

err = partial(print, file=sys.stderr)

HERE = Path(__file__).resolve().parent
DEFAULT_CORRIDORS = HERE / "corridors.geojson"
TMP = HERE.parent / "tmp"
CACHE = TMP / "tracks"
API = "https://njt.hccs.dev/api/tracks"
FILES_API = "https://njt.hccs.dev/api/files"
USER_AGENT = "njt-speeds"
ET = ZoneInfo("America/New_York")

# The archive starts 2026-12-19, so its first weekdays are the week before Christmas. Mon-Wed of that week, before
# the holidays begin; rebuild with ordinary weekdays (`-d`) once there are some.
DEFAULT_DAYS = ("2026-12-21", "2026-12-22", "2026-12-23")

# Shapes products, one per G2 bus schedule version (`../workers/lib/shapes.ts`), and the versions as stored
SHAPES_PREFIX = "derived/shapes/v1/"
BUS_STATIC = "static/bus-g2/"
VERSIONS_KEPT = 3     # as `shapesFor`'s `KEEP`: an hour's trips are looked up in this many versions

END_M = 15.0          # a segment's first and last gates sit this far in from its ends, or a sixth of its length if that's shorter
END_GATES = 2         # a shape runs along a segment if it crosses its gates from within this many of its first to within this many of its last, …
SKIP_GATES = 2        # … missing no more than this many in a row, …
MIN_SPAN = 2 / 3      # … over at least this share of the segment
DETOUR, DETOUR_M = 1.5, 50.0  # a shape that goes further than this times the distance between a segment's first and last gates, plus this, between them doesn't run along it
SAME_M = 3.0          # … nor does one further than this from the segment's line, half the way or more: one street's shapes coincide to within a meter or two; a ramp or lane beside it (the Lincoln Tunnel's helix, over 30th St and Marginal Rd N) is 5–12 m off
RADIUS_M = 35.0       # a point this close to its trip's shape may be on it: GPS strays this far now and then (`shapes.ts`)
CLOSE_M = 15.0        # GPS puts a bus on its route within this, nearly always (`shapes.ts`)
BACK_M = 100.0        # a report can put a bus this far back along its shape from the one before (a stale or extrapolated position)
MAX_SPEED = 35.0      # m/s; no bus goes faster (`tracks.ts`' `FAST`), …
SLACK_M = 2 * RADIUS_M  # … give or take this
REGION_M = 2000.0     # only points this close to the segments' bounding box are placed on shapes
STILL_M = 30.0        # a bus within this of where its trip starts (or ends) is waiting there, not moving
WAIT_M, WAIT_S = 15.0, 240.0  # a bus that moves slower than this per this long, for at least this long, is laid over (or a pass is broken), not in traffic
MAX_PASS_S = 1800.0   # longer between gates than this, and it's not one pass
MAX_MPH = 65.0        # faster is an error
MIN_RUNS = 8          # fewer passes than this in a period, and the segment gets no speed for it
MPH = 2.236936        # per m/s
HOUR_S = 3600

MAGIC = 0x54544A4E    # 'NJTT'
MIN_REV = 3           # tracks files name each track's trip from this `TRACKS_REV` on
ORIGIN_LAT, ORIGIN_LON, SCALE = 40.0, -74.0, 1e5


def varints(buf: np.ndarray) -> np.ndarray:
    """Unsigned LEB128 varints, as `tracks.ts`' `Varints` writes them"""
    ends = np.flatnonzero(buf < 0x80)
    if len(ends) and ends[-1] != len(buf) - 1:
        raise ValueError("Varints end mid-value")
    starts = np.concatenate([[0], ends[:-1] + 1])
    which = np.repeat(np.arange(len(ends)), ends - starts + 1)
    shift = 7 * (np.arange(len(buf)) - starts[which])
    return np.add.reduceat((buf.astype(np.int64) & 0x7F) << shift, starts) if len(ends) else np.zeros(0, np.int64)


def unzigzag(v: np.ndarray) -> np.ndarray:
    return (v >> 1) ^ -(v & 1)


@dataclass
class Track:
    vehicle: str
    route: str
    start: str
    n: int
    trip: str | None  # None in files from before `TRACKS_REV` 3


def decode(data: bytes) -> tuple[list[Track], np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """One hour's file → its tracks, each point's track, and times, lons, lats. Header entries are
    `[vehicle, route, start, n, trip]`, or `[vehicle, route, start, n]` before `TRACKS_REV` 3."""
    if data[:2] == b"\x1f\x8b":
        data = gzip.decompress(data)
    magic, n = struct.unpack_from("<II", data)
    if magic != MAGIC:
        raise ValueError(f"Not a tracks file (magic {magic:#x})")
    header = json.loads(data[8:8 + n])
    tracks = []
    for entry in header["tracks"]:
        if len(entry) not in (4, 5):
            raise ValueError(f"Track header entry with {len(entry)} fields: {entry}")
        tracks.append(Track(*entry[:4], trip=entry[4] if len(entry) == 5 else None))
    counts = np.array([t.n for t in tracks], np.int64)
    total = int(counts.sum())
    values = varints(np.frombuffer(data, np.uint8, offset=8 + n))
    if len(values) != 3 * total:
        raise ValueError(f"{len(values)} varints for {total} points")
    first = np.concatenate([[0], np.cumsum(counts)[:-1]])

    def running(deltas: np.ndarray) -> np.ndarray:
        # Each track counts from the header's `from` and the origin
        total_ = np.cumsum(deltas)
        return total_ - np.repeat(np.concatenate([[0], total_])[first], counts)

    track = np.repeat(np.arange(len(counts)), counts)
    t = header["from"] + running(values[:total])
    lat = ORIGIN_LAT + running(unzigzag(values[total:2 * total])) / SCALE
    lon = ORIGIN_LON + running(unzigzag(values[2 * total:])) / SCALE
    return tracks, track, t, lon, lat


def utc_hours(day: date, first: int, last: int) -> list[datetime]:
    """UTC hours covering Eastern hours `first` to `last` (inclusive) of `day`"""
    return [datetime(day.year, day.month, day.day, h, tzinfo=ET).astimezone(ZoneInfo("UTC")) for h in range(first, last + 1)]


def get(url: str) -> bytes:
    try:
        with urlopen(Request(url, headers={"User-Agent": USER_AGENT})) as r:
            return r.read()
    except HTTPError as e:
        raise RuntimeError(f"{url}: HTTP {e.code}") from e


@cache
def revisions() -> dict[str, int]:
    """Each hour's builder revision (`/api/tracks`' `rev`), by `YYYY-MM-DD/HH`, so a rebuilt hour is fetched again"""
    hours = json.loads(get(API))["hours"]
    return {f"{datetime.fromtimestamp(h['start'], UTC):%Y-%m-%d/%H}": h.get("rev", 1) for h in hours if "until" not in h}


def hour_path(hour: datetime) -> Path:
    rev = revisions().get(f"{hour:%Y-%m-%d/%H}", 1)
    return CACHE / f"{hour:%Y-%m-%d}" / f"{hour:%H}.r{rev}.bin"


def fetch_hour(hour: datetime) -> Path:
    """Download one hour's file to `tmp/tracks/`, once per revision of it"""
    rev = revisions().get(f"{hour:%Y-%m-%d/%H}", 1)
    if rev < MIN_REV:
        raise RuntimeError(f"{hour:%Y-%m-%d %H}:00 UTC: {API} has revision {rev} of it, without trip ids (`TRACKS_REV` {MIN_REV}); rebuild it, or read a local build (`-t`)")
    path = hour_path(hour)
    if path.exists():
        return path
    url = f"{API}/{hour:%Y-%m-%d}/{hour:%H}?v=r{rev}"
    data = get(url)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.with_suffix(".tmp").write_bytes(data)
    path.with_suffix(".tmp").rename(path)
    err(f"Fetched {url} ({len(data) / 1e6:.1f} MB)")
    return path


def local_hour(tracks_dir: Path, hour: datetime) -> Path:
    """One hour's file in a local build (`pnpm tracks:local`), keyed as in R2"""
    path = tracks_dir / "derived/tracks/v1" / f"{hour:%Y-%m-%d}" / f"{hour:%H}.bin.gz"
    if not path.exists():
        raise FileNotFoundError(path)
    return path


def files_list(prefix: str) -> list[dict]:
    """Every file under `prefix` in the public archive (`/api/files`)"""
    entries, cursor = [], None
    while True:
        page = json.loads(get(f"{FILES_API}/list?prefix={quote(prefix)}" + (f"&cursor={quote(cursor)}" if cursor else "")))
        entries += [e for e in page["entries"] if not e["isDir"]]
        if not (cursor := page.get("cursor")):
            return entries


@cache
def stored_versions() -> dict[str, float]:
    """Each bus schedule version with a shapes product, and when it was stored (epoch seconds)"""
    products = {e["key"].removeprefix(SHAPES_PREFIX).removesuffix(".json.gz") for e in files_list(SHAPES_PREFIX)}
    return {
        v: datetime.fromisoformat(e["lastModified"]).timestamp()
        for e in files_list(BUS_STATIC)
        if (v := e["key"].removeprefix(BUS_STATIC).removesuffix(".zip")) in products
    }


def versions_for(stored: dict[str, float], hour: float) -> list[str]:
    """Versions to look in for an hour's trips (`hour`, epoch seconds), best first, as `shapes.ts`' `versionsFor`: the
    newest stored by the hour's end, then the ones before it, newest first, then any stored later, oldest first"""
    ordered = sorted(stored, key=lambda v: stored[v])
    cut = hour + HOUR_S
    return [v for v in reversed(ordered) if stored[v] <= cut] + [v for v in ordered if stored[v] > cut]


@cache
def shapes_product(version: str) -> dict:
    """One version's shapes product, cached under `tmp/derived/shapes/v1/` (where `pnpm tracks:local` reads it)"""
    path = TMP / SHAPES_PREFIX / f"{version}.json.gz"
    if not path.exists():
        data = get(f"{FILES_API}/get?path={quote(SHAPES_PREFIX + version + '.json.gz')}")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.with_suffix(".tmp").write_bytes(data)
        path.with_suffix(".tmp").rename(path)
    return json.loads(gzip.decompress(path.read_bytes()))


def decode_polyline(s: str) -> tuple[np.ndarray, np.ndarray]:
    """Google encoded polyline (precision 1e-5) → lats, lons"""
    values, shift, v = [], 0, 0
    for c in s.encode():
        b = c - 63
        v |= (b & 0x1F) << shift
        shift += 5
        if b < 0x20:
            values.append(~(v >> 1) if v & 1 else v >> 1)
            shift = v = 0
    lat_lon = np.cumsum(np.array(values, np.int64).reshape(-1, 2), axis=0) / 1e5
    return lat_lon[:, 0], lat_lon[:, 1]


class Shapes:
    """Shapes of the versions the tracks' trips come from. Shapes with the same line, in any version, are one shape,
    named by the first version and `shape_id` it was found under (`{version}/{shape_id}`)."""

    def __init__(self, versions: list[str]):
        self.paths: dict[str, Path2D] = {}
        self.trips: dict[str, dict[str, str]] = {}  # version → trip_id → shape
        named: dict[str, str] = {}  # polyline → shape
        for v in versions:
            product = shapes_product(v)
            here = {}
            for shape_id, line in sorted(product["shapes"].items()):
                if line not in named:
                    named[line] = f"{v}/{shape_id}"
                    lat, lon = decode_polyline(line)
                    self.paths[named[line]] = Path2D.of(to_xy(lon, lat))
                here[shape_id] = named[line]
            self.trips[v] = {trip: here[shape_id] for trip, shape_id in product["trips"].items()}

    def shape(self, trip: str, versions: list[str]) -> str | None:
        """The trip's shape, from the first of `versions` that has the trip, as `shapes.ts`' `Shapes.shape`"""
        for v in versions:
            if (s := self.trips[v].get(trip)) is not None:
                return s
        return None


def segment_gates(features: list[dict]) -> tuple[Network, np.ndarray, np.ndarray]:
    """Gates across each segment, every `STEP_M` or less from `END_M` in from its start to `END_M` in from its end, as
    one line of gates per segment; and the distance between each segment's first and last gates"""
    net = Network()
    between = np.zeros(len(features))
    for i, f in enumerate(features):
        line = Path2D.of(to_xy(*np.array(f["geometry"]["coordinates"]).T))
        end = min(END_M, line.s[-1] / 6)
        s = np.linspace(end, line.s[-1] - end, max(2, int(np.ceil((line.s[-1] - 2 * end) / STEP_M)) + 1))
        net.xy.append(line.at(s))
        net.heading.append(line.heading(s))
        between[i] = s[-1] - s[0]
    gates = np.array([len(x) for x in net.xy])
    return net, gates, between


def covering(features: list[dict], paths: dict[str, Path2D]) -> pl.DataFrame:
    """Each time a shape runs along a segment: through its gates in order, from within `END_GATES` of its first to
    within `END_GATES` of its last, missing no more than `SKIP_GATES` in a row, over at least `MIN_SPAN` of it, and
    without going much further than the segment between them, and on the segment's line (within `SAME_M`), not
    beside it. A crossing out of order (a shape passing a gate of another part of the segment, as on a ramp that winds
    back under itself) is passed over. `a`, `b`: distances along the shape at the first and last gates it crosses;
    `between_m`: between the segment's first and last gates."""
    net, gates, between = segment_gates(features)
    lines = [LineString(to_xy(*np.array(f["geometry"]["coordinates"]).T)) for f in features]
    seg_of = np.repeat(np.arange(len(features)), gates)
    k_of = np.concatenate([np.arange(n) for n in gates])
    found = []
    for shape, g, s in gate_crossings(net, paths):
        order = np.lexsort((s, seg_of[g]))
        segs, ks, ss = seg_of[g][order].tolist(), k_of[g][order].tolist(), s[order].tolist()
        used = [False] * len(ks)
        for i in range(len(ks)):
            if used[i]:
                continue
            run = [i]
            used[i] = True
            for j in range(i + 1, len(ks)):
                last = run[-1]
                if segs[j] != segs[i] or ss[j] - ss[last] > (SKIP_GATES + 1) * STEP_M * DETOUR + DETOUR_M:
                    break
                if 1 <= ks[j] - ks[last] <= SKIP_GATES + 1:
                    run.append(j)
                    used[j] = True
            seg, k0, k1 = segs[i], ks[run[0]], ks[run[-1]]
            n = gates[seg]
            if k0 <= END_GATES and k1 >= n - 1 - END_GATES and k1 - k0 >= MIN_SPAN * (n - 1):
                a, b = ss[run[0]], ss[run[-1]]
                off = distance(points(paths[shape].at(np.linspace(a, b, 12))), lines[seg])
                if np.median(off) <= SAME_M:
                    found.append((seg, shape, a, b, (k1 - k0) / (n - 1) * between[seg]))
    schema = {"seg": pl.Int64, "shape": pl.Utf8, "a": pl.Float64, "b": pl.Float64, "between_m": pl.Float64}
    return (
        pl.DataFrame(found, schema=schema, orient="row")
        .filter(pl.col("b") - pl.col("a") <= DETOUR * pl.col("between_m") + DETOUR_M)
        .sort("seg", "shape", "a")
    )


def candidates(x: np.ndarray, y: np.ndarray, path: Path2D, radius: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Where `path` comes closest to each point, once for each stretch of it within `radius`: each place's point,
    distance along the path, and distance from the point, by point and then along the path"""
    a = path.xy[:-1]
    v = np.diff(path.xy, axis=0)
    length = np.diff(path.s)
    dx = x[:, None] - a[None, :, 0]
    dy = y[:, None] - a[None, :, 1]
    f = np.clip((dx * v[:, 0] + dy * v[:, 1]) / length**2, 0, 1)
    off = np.hypot(dx - f * v[:, 0], dy - f * v[:, 1])
    i, k = np.nonzero(off <= radius)
    if not len(i):
        return i, np.zeros(0), np.zeros(0)
    # A stretch: consecutive pieces of the path within `radius` of one point
    stretch = np.cumsum(np.concatenate([[True], (i[1:] != i[:-1]) | (k[1:] != k[:-1] + 1)]))
    o = off[i, k]
    order = np.lexsort((o, stretch))
    best = order[np.concatenate([[True], stretch[order][1:] != stretch[order][:-1]])]
    i, k = i[best], k[best]
    return i, path.s[k] + f[i, k] * length[k], o[best]


def along(t: np.ndarray, x: np.ndarray, y: np.ndarray, path: Path2D) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Each point's distance along its trip's shape (NaN where it's off it), which chain it's in (-1: none), and how far
    it is from the shape. A chain is a run of points within `RADIUS_M` of the shape, each reachable from the one before
    (no more than `BACK_M` back, and no further on than a bus could go), placed to keep the distance along the shape
    between points close to the distance between them, as `shapes.ts`' `matchShape` does. One point that doesn't fit,
    between two that do, is left out of a chain without breaking it: GPS that strayed for one report, as in the Lincoln
    Tunnel's helix, which passes over itself. Two in a row break it: a detour. A chain's distances are its places'
    closest fit that never decreases (isotonic regression), so a report that jumps ahead or back is evened out with
    its neighbours; a chain of one point is left off the shape."""
    n = len(t)
    pi, pd, po = candidates(x, y, path, RADIUS_M)
    bounds = np.searchsorted(pi, np.arange(n + 1))
    d = np.full(n, np.nan)
    dist = np.full(n, np.nan)
    chain = np.full(n, -1)
    chains = 0
    # The chain so far: each point's index, places, their distances from it, costs, and which place before each came from
    idx: list[int] = []
    places: list[np.ndarray] = []
    offs: list[np.ndarray] = []
    costs: list[np.ndarray] = []
    came: list[np.ndarray] = []

    def finish() -> None:
        nonlocal chains
        if len(idx) >= 2:
            k = int(costs[-1].argmin())
            picked = np.empty(len(idx))
            for j in range(len(idx) - 1, -1, -1):
                picked[j] = places[j][k]
                dist[idx[j]] = offs[j][k]
                k = came[j][k]
            d[idx] = isotonic_regression(picked).x
            chain[idx] = chains
            chains += 1
        idx.clear(), places.clear(), offs.clear(), costs.clear(), came.clear()

    def step(i: int) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray] | None:
        """Point `i`'s places that the chain's last point could reach: places, their distances from it, costs, and the
        place before each"""
        here, off = pd[bounds[i]:bounds[i + 1]], po[bounds[i]:bounds[i + 1]]
        if not len(here):
            return None
        j = idx[-1]
        reach = MAX_SPEED * (t[i] - t[j]) + SLACK_M
        straight = np.hypot(x[i] - x[j], y[i] - y[j])
        dd = here[:, None] - places[-1][None, :]
        total = costs[-1][None, :] + np.abs(dd - straight) + off[:, None]
        total[(dd < -BACK_M) | (dd > reach)] = np.inf
        best = total.min(axis=1)
        ok = np.isfinite(best)
        return (here[ok], off[ok], best[ok], total.argmin(axis=1)[ok]) if ok.any() else None

    i = 0
    while i < n:
        if idx:
            found = step(i)
            if found is None and i + 1 < n and (found := step(i + 1)) is not None:
                i += 1
            if found is not None:
                idx.append(i)
                for into, part in zip((places, offs, costs, came), found):
                    into.append(part)
                i += 1
                continue
            finish()
        here, off = pd[bounds[i]:bounds[i + 1]], po[bounds[i]:bounds[i + 1]]
        if len(here):
            idx.append(i)
            places.append(here)
            offs.append(off)
            costs.append(off)
            came.append(np.full(len(here), -1))
        i += 1
    finish()
    return d, chain, dist


def crossing(t: np.ndarray, d: np.ndarray, chain: np.ndarray, at: float) -> np.ndarray:
    """When each chain first reaches `at` along the shape (one time per chain, NaN where it doesn't), interpolated
    between its points either side"""
    out = np.full(chain.max() + 1 if len(chain) else 0, np.nan)
    on = chain >= 0
    t, d, chain = t[on], d[on], chain[on]
    i = np.flatnonzero((chain[:-1] == chain[1:]) & (d[:-1] < at) & (d[1:] >= at))
    f = (at - d[i]) / (d[i + 1] - d[i])
    out[chain[i]] = t[i] + f * (t[i + 1] - t[i])
    return out


def read_day(paths: list[Path], hours: list[datetime], shapes: Shapes, stored: dict[str, float], wanted: set[str]) -> tuple[pl.DataFrame, int, int]:
    """A day's hourly files → every point of every trip (`vehicle|trip_id`) on one of the `wanted` shapes, with its
    route and shape: each trip's pieces joined, each hour's file giving the points in that hour, and the minutes either
    side of the day's first and last hours from those hours' files. Also how many trips there were, and how many of them
    had no known shape."""
    frames = []
    trips, unknown = set(), set()
    for path, hour in zip(paths, hours):
        tracks, track, t, lon, lat = decode(path.read_bytes())
        if any(tr.trip is None for tr in tracks):
            raise ValueError(f"{path}: tracks without trip ids (built before `TRACKS_REV` 3); rebuild it")
        order = versions_for(stored, hour.timestamp())[:VERSIONS_KEPT]
        keys = [f"{tr.vehicle}|{tr.trip}" for tr in tracks]
        found = [shapes.shape(tr.trip, order) if tr.trip else None for tr in tracks]
        trips.update(keys)
        unknown.update(k for k, s in zip(keys, found) if s is None)
        keep = np.array([s in wanted for s in found])
        here = keep[track]
        frames.append(pl.DataFrame({
            "trip": pl.Series(np.array(keys, dtype=object)[track[here]].tolist(), dtype=pl.Utf8),
            "route": pl.Series(np.array([tr.route for tr in tracks], dtype=object)[track[here]].tolist(), dtype=pl.Utf8),
            "shape": pl.Series(np.array(found, dtype=object)[track[here]].tolist(), dtype=pl.Utf8),
            "file": np.full(here.sum(), int(hour.timestamp()) // HOUR_S), "t": t[here], "lon": lon[here], "lat": lat[here],
        }))
    points = pl.concat(frames).with_columns(owner=pl.col("t") // HOUR_S)
    # Each point from the file of its own hour, if the trip is in that file; from the hour before's or after's if not
    covered = points.select("trip", owner="file").unique().with_columns(has=pl.lit(True))
    points = (
        points.join(covered, on=["trip", "owner"], how="left")
        .filter((pl.col("owner") == pl.col("file")) | pl.col("has").is_null())
        .drop("has", "owner")
        .sort("trip", "t", "file")
        .unique(["trip", "t"], keep="first", maintain_order=True)
        .with_columns(pl.col("shape", "route").first().over("trip"))
    )
    return points, len(trips), len(unknown)


def still_ends(points: pl.DataFrame) -> pl.DataFrame:
    """For each trip, when it stops waiting where it starts (`left`), and when it starts waiting where it ends (`arrived`)"""
    ends = points.group_by("trip").agg(
        x0=pl.col("x").first(), y0=pl.col("y").first(), x1=pl.col("x").last(), y1=pl.col("y").last(),
    )
    points = points.join(ends, on="trip").with_columns(
        from_start=((pl.col("x") - pl.col("x0")) ** 2 + (pl.col("y") - pl.col("y0")) ** 2).sqrt(),
        from_end=((pl.col("x") - pl.col("x1")) ** 2 + (pl.col("y") - pl.col("y1")) ** 2).sqrt(),
    )
    moved = points.filter(pl.col("from_start") > STILL_M).group_by("trip").agg(first_far=pl.col("t").min())
    stopped = points.filter(pl.col("from_end") > STILL_M).group_by("trip").agg(last_far=pl.col("t").max())
    ends = points.join(moved, on="trip", how="left").join(stopped, on="trip", how="left")
    return ends.group_by("trip").agg(
        left=pl.col("t").filter(pl.col("t") < pl.col("first_far")).max(),
        arrived=pl.col("t").filter(pl.col("t") > pl.col("last_far")).min(),
    )


def long_waits(points: pl.DataFrame) -> pl.DataFrame:
    """Each time a trip stood still, or crept, for `WAIT_S` or more (from, to). Simplified to within 10 m, a bus
    standing still is one short piece, however long it stood, or one slow piece if it stood and then crept on."""
    return (
        points.select("trip", w0="t", w1=pl.col("t").shift(-1).over("trip"), moved=(
            (pl.col("x").shift(-1).over("trip") - pl.col("x")) ** 2 + (pl.col("y").shift(-1).over("trip") - pl.col("y")) ** 2
        ).sqrt())
        .filter((pl.col("w1") - pl.col("w0") >= WAIT_S) & (pl.col("moved") * WAIT_S < WAIT_M * (pl.col("w1") - pl.col("w0"))))
        .select("trip", "w0", "w1")
    )


def trip_passes(points: pl.DataFrame, cover: pl.DataFrame, paths: dict[str, Path2D], bounds: tuple[float, float, float, float]) -> tuple[pl.DataFrame, int, int]:
    """Every pass of a segment by every trip (trip, shape, seg, distance along the shape and between the segment's
    gates, t_in, t_out); how many points of trips on covering shapes were left off them; and how many passes were left
    out for being on a road beside the shape's"""
    x0, y0, x1, y1 = bounds
    windows = {shape: g for (shape,), g in cover.group_by("shape")}
    found = []
    off = beside = 0
    for (trip, shape), g in points.group_by("trip", "shape"):
        g = g.sort("t")
        t, x, y = g["t"].to_numpy().astype(float), g["x"].to_numpy(), g["y"].to_numpy()
        near = (x >= x0 - REGION_M) & (x <= x1 + REGION_M) & (y >= y0 - REGION_M) & (y <= y1 + REGION_M)
        # And the points either side of a stretch near the segments
        near[1:] |= near[:-1].copy()
        near[:-1] |= near[1:].copy()
        if near.sum() < 2:
            continue
        t, x, y = t[near], x[near], y[near]
        d, chain, dist = along(t, x, y, paths[shape])
        off += int((chain < 0).sum())
        if chain.max() < 0:
            continue
        w = windows[shape]
        for seg, a, b, between in w.select("seg", "a", "b", "between_m").iter_rows():
            t_in, t_out = crossing(t, d, chain, a), crossing(t, d, chain, b)
            for c in np.flatnonzero(np.isfinite(t_in) & np.isfinite(t_out)):
                inside = (chain == c) & (t >= t_in[c]) & (t <= t_out[c])
                if inside.any() and np.median(dist[inside]) > CLOSE_M:
                    beside += 1
                    continue
                found.append((trip, shape, seg, b - a, between, float(t_in[c]), float(t_out[c])))
    schema = {"trip": pl.Utf8, "shape": pl.Utf8, "seg": pl.Int64, "pass_m": pl.Float64, "between_m": pl.Float64, "t_in": pl.Float64, "t_out": pl.Float64}
    return pl.DataFrame(found, schema=schema, orient="row"), off, beside


def passes(
    days: list[date],
    features: list[dict],
    first_hour: int,
    last_hour: int,
    tracks_dir: Path | None = None,
) -> pl.DataFrame:
    """Every pass of a segment (trip, route, seg, distance and times between its first and last gates) on `days`"""
    hours = {day: utc_hours(day, first_hour, last_hour) for day in days}
    stored = stored_versions()
    versions = sorted({v for hs in hours.values() for h in hs for v in versions_for(stored, h.timestamp())[:VERSIONS_KEPT]})
    shapes = Shapes(versions)
    cover = covering(features, shapes.paths)
    err(f"Shapes ({', '.join(versions)}): {len(shapes.paths)}; {cover['shape'].n_unique()} run along {cover['seg'].n_unique()} of {len(features)} segments")
    xy = np.concatenate([to_xy(*np.array(f["geometry"]["coordinates"]).T) for f in features])
    bounds = (*xy.min(axis=0), *xy.max(axis=0))
    wanted = set(cover["shape"])
    found = []
    for day in days:
        paths = [local_hour(tracks_dir, h) if tracks_dir else fetch_hour(h) for h in hours[day]]
        points, trips, unknown = read_day(paths, hours[day], shapes, stored, wanted)
        x, y = to_xy(points["lon"].to_numpy(), points["lat"].to_numpy()).T
        points = points.with_columns(x=x, y=y)
        day_passes, off, beside = trip_passes(points, cover, shapes.paths, bounds)
        n = len(day_passes)
        ends = still_ends(points.filter(pl.col("trip").is_in(day_passes["trip"].unique().implode())))
        waits = long_waits(points.filter(pl.col("trip").is_in(day_passes["trip"].unique().implode())))
        day_passes = day_passes.with_row_index("pass").join(ends, on="trip", how="left")
        waited = (
            day_passes.select("pass", "trip", "t_in", "t_out").join(waits, on="trip")
            .filter((pl.col("w0") < pl.col("t_out")) & (pl.col("w1") > pl.col("t_in")))
            .select("pass").unique()
        )
        day_passes = (
            day_passes.join(waited, on="pass", how="anti").drop("pass")
            .filter(
                (pl.col("t_out") > pl.col("t_in")) & (pl.col("t_out") - pl.col("t_in") <= MAX_PASS_S)
                & (pl.col("left").is_null() | (pl.col("t_in") >= pl.col("left")))
                & (pl.col("arrived").is_null() | (pl.col("t_out") <= pl.col("arrived")))
                & (pl.col("pass_m") / (pl.col("t_out") - pl.col("t_in")) * MPH <= MAX_MPH)
            )
            .join(points.select("trip", "route").unique("trip"), on="trip")
            .with_columns(day=pl.lit(day))
        )
        err(f"{day}: {len(day_passes):,} passes ({n - len(day_passes):,} dropped for a long wait, waiting at an end of the trip, or too fast); {unknown:,} of {trips:,} trips with no known shape; {off:,} points off their shapes; {beside:,} passes beside them")
        found.append(day_passes)
    return pl.concat(found)


def et_hour(t: pl.Expr) -> pl.Expr:
    """Fractional Eastern hour of day"""
    local = pl.from_epoch(t.cast(pl.Int64), time_unit="s").dt.replace_time_zone("UTC").dt.convert_time_zone("America/New_York")
    return local.dt.hour() + local.dt.minute() / 60


@group()
def cli() -> None:
    """Observed bus speeds on `corridors.geojson`'s segments"""


@cli.command()
@option('-c', '--corridors', default=DEFAULT_CORRIDORS, type=Path, help="`corridors.py build`'s output, which gets the speeds added (in place, unless -o)")
@option('-d', '--days', default=",".join(DEFAULT_DAYS), help="Comma-separated weekdays (YYYY-MM-DD, Eastern)")
@option('-o', '--out', type=Path, help="Write here instead")
@option('-p', '--passes', "passes_out", type=Path, help="Also write every pass here (parquet), to look into")
@option('-t', '--tracks-dir', type=Path, help="Read hours from this local build (`pnpm tracks:local`) instead of `/api/tracks`")
def build(corridors: Path, days: str, out: Path | None, passes_out: Path | None, tracks_dir: Path | None) -> None:
    """Add each segment's observed speed by period (`am_mph`, …) and how many passes it's from (`am_runs`, …)"""
    day_list = [date.fromisoformat(d) for d in days.split(",")]
    if bad := [d for d in day_list if d.weekday() > 4]:
        raise ValueError(f"Not weekdays: {', '.join(map(str, bad))}")
    collection = json.loads(corridors.read_text())
    features = collection["features"]
    periods = collection["metadata"]["periods"]
    first_hour = min(p["start"] for p in periods.values()) - 1
    last_hour = max(p["end"] for p in periods.values())
    found = passes(day_list, features, first_hour, last_hour, tracks_dir).with_columns(hour=et_hour((pl.col("t_in") + pl.col("t_out")) / 2))
    if passes_out:
        found.write_parquet(passes_out)
    period = pl.lit(None, pl.Utf8)
    for pid, p in periods.items():
        period = pl.when((pl.col("hour") >= p["start"]) & (pl.col("hour") < p["end"])).then(pl.lit(pid)).otherwise(period)
    totals = (
        found.with_columns(period=period).filter(pl.col("period").is_not_null())
        .group_by("seg", "period")
        .agg(runs=pl.len(), m=pl.col("pass_m").sum(), s=(pl.col("t_out") - pl.col("t_in")).sum())
    )
    speed = {(r["seg"], r["period"]): r for r in totals.iter_rows(named=True)}
    for i, f in enumerate(features):
        for pid in periods:
            r = speed.get((i, pid))
            runs = r["runs"] if r else 0
            f["properties"][f"{pid}_mph"] = round(r["m"] / r["s"] * MPH, 1) if runs >= MIN_RUNS else None
            f["properties"][f"{pid}_runs"] = runs
    collection["metadata"]["speeds"] = {
        "source": "NJ TRANSIT's live bus positions (GTFS-RT, G2), about every 15 seconds, archived by njt-poller and cleaned into bus movement (`/api/tracks`)",
        "days": [d.isoformat() for d in day_list],
        "units": "mph along each segment, between points near its ends, of every bus whose trip's route shape runs along it: total distance over total time of every bus that passed in the period, stops and waits included. `{period}_runs`: how many passes",
        "min_runs": MIN_RUNS,
        "passes": len(found),
    }
    (out or corridors).write_text(json.dumps(collection, separators=(",", ":")) + "\n")
    covered = sum(1 for f in features if f["properties"].get("am_mph") is not None)
    err(f"{len(found):,} passes; {covered} of {len(features)} segments have an AM peak speed")


@cli.command()
@option('-b', '--min-bph', default=12.0, help="Only segments with at least this many buses an hour")
@option('-n', '--num', default=20, help="Segments to list")
@option('-p', '--period', type=Choice(["am", "md", "pm", "ev"]), default="am", help="Period to rank by")
@argument("geojson", default=DEFAULT_CORRIDORS, type=Path)
def top(min_bph: float, num: int, period: str, geojson: Path) -> None:
    """The slowest busy segments in the county (TSV)"""
    features = json.loads(geojson.read_text())["features"]
    rows = [
        f["properties"] for f in features
        if f["properties"]["in_county"] and f["properties"].get(f"{period}_mph") is not None and f["properties"][f"{period}_bph"] >= min_bph
    ]
    rows.sort(key=lambda p: p[f"{period}_mph"])
    print("mph\tbph\truns\tstreet\tdir\tfrom\tto")
    for p in rows[:num]:
        print(f"{p[f'{period}_mph']}\t{p[f'{period}_bph']}\t{p[f'{period}_runs']}\t{p['street']}\t{p['dir']}\t{p['from']}\t{p['to']}")


if __name__ == "__main__":
    cli()
