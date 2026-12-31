#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["click", "numpy", "polars", "scipy", "shapely"]
# ///
"""Combined bus frequency per street segment and direction, from NJ TRANSIT's static GTFS.

Method ("virtual screenlines"):

1. Pick one service day, and keep its bus trips.
2. Build one directed line network out of the trips' own shapes: take shapes busiest-first, and add only the stretches that aren't already within `TOLERANCE_M` (and `MAX_TURN_DEG` of heading) of a line in the network. Overlapping routes collapse onto one line; opposite directions stay separate.
3. Every `STEP_M` along that network, put a gate across the street (`TOLERANCE_M` to each side), and find every shape that crosses it in the same direction, and how far from the line.
4. Runs of gates crossed by the same shapes become one segment, measured at a gate in the middle of the run. A shape crossing a line's gates counts on it only along it, not where it's `beside` it (a stretch of `MIN_NEW_M` or more over `SAME_M` off): there, a ramp or lane beside a street, which step 2 merged into the street's line, gets a line of its own (`add_beside`), and its buses count on that.
5. Match each trip's stops to its shape, interpolate the time it crosses the gate, and count crossings by period.
6. Scheduled speed (`{period}_sched_mph`): the distance from a segment's first gate to its last over the time between them, interpolated the same way, summed over the trips crossing it in the period. A trip counts only where its stops' times cover the whole segment. Stop times are whole minutes, so a short segment's figure is coarse.
7. Name each segment after the OpenStreetMap street it runs along (`name_streets`), or else after its stops' street.

`riders` then adds Jersey City's weekday riders on board to the segments, from stop counts (see `../ridership/README.md`).
"""
import json
import re
import sys
from collections import Counter, defaultdict
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from functools import partial
from io import BytesIO
from math import acos, cos, degrees, radians
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zipfile import ZipFile

import numpy as np
import polars as pl
from click import Choice, argument, group, option
from scipy.spatial import cKDTree
from shapely import STRtree, contains_xy, distance, get_coordinates, line_interpolate_point, line_locate_point, linestrings, points, prepare, shortest_line
from shapely.geometry import LineString, Point, Polygon, shape
from shapely.geometry.base import BaseGeometry

err = partial(print, file=sys.stderr)

HERE = Path(__file__).resolve().parent
DEFAULT_GTFS = HERE.parent / "tmp/gtfs/g2/bus_g2.zip"
DEFAULT_BOUNDARY = HERE / "hudson.geojson"
DEFAULT_OUT = HERE / "corridors.geojson"

DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
MAX_HOLIDAY_WEEK = (1, 3)   # Jan 1-3 and Dec 20-31 never count as typical
MIN_HOLIDAY_WEEK = (12, 20)

# id → (label, start hour, end hour). No gaps from 7am to 10pm: 9-10am and 3-4pm are busier than the rest of midday, so they lift its average.
PERIODS: dict[str, tuple[str, int, int]] = {
    "am": ("AM peak", 7, 9),
    "md": ("Midday", 9, 16),
    "pm": ("PM peak", 16, 19),
    "ev": ("Evening", 19, 22),
}

# Places outside Hudson County whose connections the map keeps: name → (lon, lat, radius in m)
ANCHORS: dict[str, tuple[float, float, float]] = {
    "Port Authority Bus Terminal": (-73.9910, 40.7566, 700),
    "Newark Penn Station": (-74.1644, 40.7345, 600),
    "Ironbound, between Newark Penn and the Passaic River bridges": (-74.1400, 40.7320, 1500),
}

LON0, LAT0 = -74.06, 40.74
M_PER_DEG_LAT = 111_045.0
M_PER_DEG_LON = 111_320.0 * cos(radians(LAT0))

STEP_M = 10.0          # spacing of gates along the network
TOLERANCE_M = 12.0     # half-width of a gate, and the distance within which two shapes are "the same street"
MAX_TURN_DEG = 40.0    # … if their headings are also this close
SAME_M = 3.0           # but a shape further than this from a line for `MIN_NEW_M` or more is beside it, not along it: one street's shapes coincide within 2.5 m; a ramp or lane beside it (the Lincoln Tunnel's helix beside 30th St and Marginal Rd N, the 495 approach) is 4.5–12 m off
MIN_NEW_M = 40.0       # ignore shorter stretches of new line (corner cutting, jitter)
MIN_RUN_M = 60.0       # absorb shorter runs of gates into their neighbours
MAX_SEGMENT_M = 800.0  # divide longer runs, so that each is measured close to where it's drawn
NAMING_SHARE = 0.1     # name a segment after its stops only if this share of its buses use them
NEAR_STOP_M = 300.0    # a trip "serves" a gate if it has a stop within this distance, along its route
MPH = 2.236936         # per m/s
OPPOSITE_M = 35.0      # look this far across the street for the other direction
SAME_LINE_M = 5.0      # two directions this close share a centerline, so a street name
SIMPLIFY_M = 1.5       # tolerance for simplifying output geometry
OFF_END_M = 60.0       # ignore crossings further than this before a trip's first stop or after its last
DOMINANT = 2 / 3       # one route "dominates" from this share of a segment's buses
FREQUENT_MIN = 15.0    # minutes; "adds-up" = combined headway is this good, but no single route's is

SUFFIXES = {"Avenue": "Ave", "Boulevard": "Blvd", "Drive": "Dr", "Parkway": "Pkwy", "Road": "Rd", "Street": "St", "Tpk": "Tpke", "Turnpike": "Tpke"}
# Street names as the map shows them (`short_name`): street types after the first word, and a direction after them, shortened
ABBREVIATIONS = {**SUFFIXES, "Court": "Ct", "Highway": "Hwy", "Lane": "Ln", "Place": "Pl", "Terrace": "Ter"}
STREET_TYPES = {*ABBREVIATIONS, *ABBREVIATIONS.values()}
DIRECTIONS = {"North": "N", "South": "S", "East": "E", "West": "W"}
# OpenStreetMap's full names for a few streets → what riders (and stops) call them
FULL_NAMES = [
    (r"^John F\.? Kennedy(?= )", "JFK"),
    (r"^(?:Dr\.? )?Martin Luther King(?: Jr\.?)?(?= )", "Martin Luther King Jr"),
    (r"^New Jersey(?= )", "NJ"),
]
ACRONYMS = {"Hblr": "HBLR", "Jfk": "JFK", "Nj": "NJ", "Njt": "NJT", "Nyc": "NYC", "Path": "PATH", "Ups": "UPS", "Usps": "USPS"}
STREETS = {
    "Blvd E": "Boulevard East",
    "Blvd East": "Boulevard East",
    "C Columbus Dr": "Christopher Columbus Dr",
    "D.M.L. King Blvd": "Martin Luther King Blvd",
    "Kennedy Blvd": "JFK Blvd",
    "Seaview Dr. Extension": "Seaview Dr Extension",
}


def read_gtfs(path: Path, *names: str) -> dict[str, pl.DataFrame]:
    """Read GTFS tables with every column as a string. A missing `calendar.txt` (NJT's public feed has only `calendar_dates.txt`) reads as empty."""
    with ZipFile(path) as z:
        listed = set(z.namelist())
        return {
            name: pl.read_csv(BytesIO(z.read(f"{name}.txt")), infer_schema=False)
            if name != "calendar" or "calendar.txt" in listed
            else pl.DataFrame(schema={k: pl.Utf8 for k in ("service_id", *DAYS, "start_date", "end_date")})
            for name in names
        }


def services_on(cal: pl.DataFrame, exceptions: pl.DataFrame, day: date) -> set[str]:
    ds = day.strftime("%Y%m%d")
    on = set(cal.filter((pl.col(DAYS[day.weekday()]) == "1") & (pl.col("start_date") <= ds) & (pl.col("end_date") >= ds))["service_id"])
    today = exceptions.filter(pl.col("date") == ds)
    unknown = set(today["exception_type"]) - {"1", "2"}
    if unknown:
        raise ValueError(f"Unknown exception_type(s) on {ds}: {unknown}")
    on |= set(today.filter(pl.col("exception_type") == "1")["service_id"])
    on -= set(today.filter(pl.col("exception_type") == "2")["service_id"])
    return on


def bus_trips(gtfs: dict[str, pl.DataFrame]) -> pl.DataFrame:
    """Trips on bus routes: drops light rail (`route_type` 0) and the Atlantic City Rail casino shuttles (`AC*`, typed as buses)."""
    routes = gtfs["routes"]
    unknown = set(routes["route_type"]) - {"0", "3"}
    if unknown:
        raise ValueError(f"Unexpected route_type(s): {unknown}")
    buses = routes.filter((pl.col("route_type") == "3") & ~pl.col("route_long_name").str.contains(r"^A\.C\. ?Rail"))
    return gtfs["trips"].join(buses.select("route_id"), on="route_id", how="semi")


@dataclass
class Day:
    day: date
    trips: int
    exceptions: bool  # some service is added or removed on this date
    candidate: bool   # Tue-Thu, no exceptions that Mon-Fri, not around Christmas / New Year


def feed_days(gtfs: dict[str, pl.DataFrame]) -> list[Day]:
    cal, exceptions = gtfs["calendar"], gtfs["calendar_dates"]
    per_service = dict(bus_trips(gtfs).group_by("service_id").len().iter_rows())
    parse = lambda s: datetime.strptime(s, "%Y%m%d").date()
    start, end = parse(cal["start_date"].min()), parse(cal["end_date"].max())
    excepted = {parse(d) for d in exceptions["date"]}
    days = []
    for i in range((end - start).days + 1):
        day = start + timedelta(i)
        monday = day - timedelta(day.weekday())
        week = {monday + timedelta(j) for j in range(5)}
        md = (day.month, day.day)
        days.append(Day(
            day=day,
            trips=sum(per_service.get(s, 0) for s in services_on(cal, exceptions, day)),
            exceptions=day in excepted,
            candidate=day.weekday() in (1, 2, 3) and not week & excepted and MAX_HOLIDAY_WEEK < md < MIN_HOLIDAY_WEEK,
        ))
    return days


def typical_day(days: list[Day]) -> date:
    """The candidate with the most common trip count that is furthest from any service exception."""
    candidates = [d for d in days if d.candidate]
    if not candidates:
        raise ValueError("No typical Tue-Thu in this feed; pass -d")
    mode = Counter(d.trips for d in candidates).most_common(1)[0][0]
    excepted = [d.day for d in days if d.exceptions]
    gap = lambda d: min((abs((d.day - e).days) for e in excepted), default=0)
    return max((d for d in candidates if d.trips == mode), key=gap).day


def to_xy(lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
    return np.column_stack([(np.asarray(lon) - LON0) * M_PER_DEG_LON, (np.asarray(lat) - LAT0) * M_PER_DEG_LAT])


def to_lonlat(xy: np.ndarray) -> list[list[float]]:
    return [[round(float(x) / M_PER_DEG_LON + LON0, 6), round(float(y) / M_PER_DEG_LAT + LAT0, 6)] for x, y in xy]


@dataclass
class Path2D:
    """A polyline in metres, with the distance along it of each vertex."""
    xy: np.ndarray
    s: np.ndarray

    @classmethod
    def of(cls, xy: np.ndarray) -> "Path2D":
        step = np.hypot(*np.diff(xy, axis=0).T)
        keep = np.concatenate([[True], step > 0])
        return cls(xy[keep], np.concatenate([[0.0], np.cumsum(step[step > 0])]))

    def at(self, s: np.ndarray) -> np.ndarray:
        return np.column_stack([np.interp(s, self.s, self.xy[:, 0]), np.interp(s, self.s, self.xy[:, 1])])

    def heading(self, s: np.ndarray, reach: float = 10.0) -> np.ndarray:
        """Unit heading at `s`, smoothed over `reach` metres each way."""
        d = self.at(np.minimum(s + reach, self.s[-1])) - self.at(np.maximum(s - reach, 0))
        return d / np.maximum(np.hypot(d[:, 0], d[:, 1]), 1e-9)[:, None]


@dataclass
class Pattern:
    """Trips of one route that share a shape and a stop sequence."""
    route: str
    shape_id: str
    stops: list[str]
    stop_s: np.ndarray          # distance along the shape of each stop
    trip_ids: list[str]
    headsigns: list[str]
    times: np.ndarray           # trips × stops, seconds after midnight


@dataclass
class Network:
    """Directed lines, as runs of evenly spaced gates."""
    xy: list[np.ndarray] = field(default_factory=list)
    heading: list[np.ndarray] = field(default_factory=list)


def match_stops(path: Path2D, stop_xy: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Distances along `path` of a trip's stops: the in-order assignment with the least total squared distance. Also returns how far each stop is from its match."""
    s = np.append(np.arange(0, path.s[-1], STEP_M), path.s[-1])
    xy = path.at(s)
    d2 = ((stop_xy[:, None, :] - xy[None, :, :]) ** 2).sum(axis=2)
    n, m = d2.shape
    back = np.zeros((n, m), dtype=np.int32)
    cost = d2[0].copy()
    cols = np.arange(m)
    for i in range(1, n):
        best = np.minimum.accumulate(cost)
        back[i] = np.maximum.accumulate(np.where(cost == best, cols, 0))
        cost = best + d2[i]
    j = int(cost.argmin())
    idx = np.empty(n, dtype=np.int64)
    for i in range(n - 1, -1, -1):
        idx[i] = j
        j = back[i, j]
    return s[idx], np.sqrt(d2[np.arange(n), idx])


def seconds(col: str) -> pl.Expr:
    parts = pl.col(col).str.split(":")
    return sum(parts.list.get(i).cast(pl.Int32) * k for i, k in enumerate((3600, 60, 1)))


def load_patterns(
    gtfs: dict[str, pl.DataFrame],
    trips: pl.DataFrame,
    paths: dict[str, Path2D],
) -> list[Pattern]:
    stops = gtfs["stops"].with_columns(pl.col("stop_lat", "stop_lon").cast(pl.Float64))
    xy = dict(zip(stops["stop_id"], to_xy(stops["stop_lon"], stops["stop_lat"])))
    times = (
        gtfs["stop_times"]
        .join(trips.select("trip_id"), on="trip_id", how="semi")
        .with_columns(seconds("departure_time").alias("t"), pl.col("stop_sequence").cast(pl.Int32))
        .sort("trip_id", "stop_sequence")
        .group_by("trip_id", maintain_order=True)
        .agg("stop_id", "t")
        .join(trips.select("trip_id", "route_id", "shape_id", "trip_headsign"), on="trip_id", how="left", maintain_order="left")
    )
    if times.height != trips.height:
        raise ValueError(f"{trips.height - times.height} trips have no stop_times")
    groups: dict[tuple, list] = defaultdict(list)
    for trip_id, stop_ids, ts, route, shape_id, headsign in times.iter_rows():
        if any(b < a for a, b in zip(ts, ts[1:])):
            raise ValueError(f"Trip {trip_id} goes back in time")
        groups[(route, shape_id, tuple(stop_ids))].append((trip_id, headsign, ts))
    patterns = []
    far: list[float] = []
    matched: dict[tuple, tuple[np.ndarray, np.ndarray]] = {}
    for (route, shape_id, stop_ids), rows in groups.items():
        key = (shape_id, stop_ids)
        if key not in matched:
            matched[key] = match_stops(paths[shape_id], np.array([xy[s] for s in stop_ids]))
        stop_s, off = matched[key]
        far.extend(off)
        patterns.append(Pattern(
            route=route,
            shape_id=shape_id,
            stops=list(stop_ids),
            stop_s=stop_s,
            trip_ids=[r[0] for r in rows],
            headsigns=[r[1] for r in rows],
            times=np.array([r[2] for r in rows], dtype=float),
        ))
    off = np.array(far)
    err(f"{len(patterns)} stop patterns; stop-to-shape distance: median {np.median(off):.0f}m, p99 {np.percentile(off, 99):.0f}m, {(off > 60).sum()} of {len(off)} over 60m")
    return patterns


def build_network(paths: dict[str, Path2D], weight: dict[str, int], region: BaseGeometry) -> Network:
    net = Network()
    prepare(region)
    tree = None
    all_xy = np.empty((0, 2))
    all_h = np.empty((0, 2))
    min_cos = cos(radians(MAX_TURN_DEG))
    for shape_id in sorted(paths, key=lambda k: (-weight[k], k)):
        path = paths[shape_id]
        s = np.arange(0, path.s[-1] + STEP_M / 2, STEP_M)
        xy, h = path.at(s), path.heading(s)
        new = contains_xy(region, xy[:, 0], xy[:, 1])
        if not new.any():
            continue
        if tree is not None:
            for i, near in enumerate(tree.query_ball_point(xy, TOLERANCE_M)):
                if new[i] and near and (all_h[near] @ h[i]).max() >= min_cos:
                    new[i] = False
        edges = np.flatnonzero(np.diff(np.concatenate([[0], new.astype(int), [0]])))
        added = False
        for a, b in zip(edges[::2], edges[1::2]):
            if (b - a) * STEP_M < MIN_NEW_M:
                continue
            # Overlap the existing network by one gate at each end, so that lines join up
            a, b = max(a - 1, 0), min(b + 1, len(s))
            net.xy.append(xy[a:b])
            net.heading.append(h[a:b])
            added = True
        if added:
            all_xy, all_h = np.concatenate(net.xy), np.concatenate(net.heading)
            tree = cKDTree(all_xy)
    return net


Crossings = dict[str, float]  # shape_id → distance along it at which it first crosses a gate


def beside(offsets: np.ndarray) -> np.ndarray:
    """Which of a shape's crossings of a line's successive gates, from how far it is from the line at each, are beside
    the line rather than along it: those in a stretch of `MIN_NEW_M` or more that's all over `SAME_M` off"""
    far = np.asarray(offsets) > SAME_M
    out = np.zeros(len(far), bool)
    edges = np.flatnonzero(np.diff(np.concatenate([[0], far.astype(int), [0]])))
    for a, b in zip(edges[::2], edges[1::2]):
        if (b - a) * STEP_M >= MIN_NEW_M:
            out[a:b] = True
    return out


def runs_along(offsets: np.ndarray) -> bool:
    """Whether a shape runs along a line all the way, not beside it anywhere, from how far it is from the line at each of
    its gates it crosses"""
    return not beside(offsets).any()


def gate_crossings(net: Network, paths: dict[str, Path2D]) -> Iterator[tuple[str, np.ndarray, np.ndarray, np.ndarray]]:
    """Every time each shape crosses a gate in its line's direction: `(shape_id, gates, distances along the shape, distances from the line)`, gates numbered across all of `net`'s lines in order."""
    xy, h = np.concatenate(net.xy), np.concatenate(net.heading)
    normal = np.column_stack([-h[:, 1], h[:, 0]]) * TOLERANCE_M
    tree = STRtree(linestrings(np.stack([xy - normal, xy + normal], axis=1)))
    min_cos = cos(radians(MAX_TURN_DEG))
    for shape_id, path in paths.items():
        a, b = path.xy[:-1], path.xy[1:]
        edge, gate = tree.query(linestrings(np.stack([a, b], axis=1)), predicate="intersects")
        if not len(edge):
            continue
        d = b[edge] - a[edge]
        along = (d * h[gate]).sum(axis=1)
        offset = ((xy[gate] - a[edge]) * h[gate]).sum(axis=1)
        with np.errstate(divide="ignore", invalid="ignore"):
            frac = np.clip(np.where(along != 0, offset / along, 0.5), 0, 1)
        s = path.s[edge] + frac * (path.s[edge + 1] - path.s[edge])
        ok = (path.heading(s) * h[gate]).sum(axis=1) >= min_cos
        off = np.hypot(*(path.at(s[ok]) - xy[gate[ok]]).T)
        yield shape_id, gate[ok], s[ok], off


Beside = dict[str, list[tuple[float, float]]]  # a shape's stretches beside a line: from where along it to where


def cross_gates(net: Network, paths: dict[str, Path2D]) -> tuple[list[list[Crossings]], list[Beside]]:
    """For each gate of each line, every shape that crosses it in its direction, along the line, not `beside` it: where
    along the shape. A shape that loops back through a gate counts once. Also, for each line, the stretches of shapes
    that cross its gates beside it."""
    found: list[dict[str, tuple[float, float]]] = [{} for _ in range(sum(len(x) for x in net.xy))]
    for shape_id, gate, s, off in gate_crossings(net, paths):
        for g, at, o in sorted(zip(gate.tolist(), s.tolist(), off.tolist())):
            found[g].setdefault(shape_id, (at, o))
    crossings: list[list[Crossings]] = []
    besides: list[Beside] = []
    i = 0
    for line in net.xy:
        gates = found[i:i + len(line)]
        i += len(line)
        on: list[Crossings] = [{} for _ in gates]
        by_shape: dict[str, list[int]] = defaultdict(list)
        for g, c in enumerate(gates):
            for shape_id in c:
                by_shape[shape_id].append(g)
        side: Beside = {}
        for shape_id, gs in by_shape.items():
            off = beside(np.array([gates[g][shape_id][1] for g in gs]))
            for g, b in zip(gs, off):
                if not b:
                    on[g][shape_id] = gates[g][shape_id][0]
            if off.any():
                edges = np.flatnonzero(np.diff(np.concatenate([[0], off.astype(int), [0]])))
                side[shape_id] = [(gates[gs[a]][shape_id][0], gates[gs[b - 1]][shape_id][0]) for a, b in zip(edges[::2], edges[1::2])]
        crossings.append(on)
        besides.append(side)
    return crossings, besides


def add_beside(net: Network, paths: dict[str, Path2D], weight: dict[str, int], besides: list[Beside]) -> int:
    """Give the ramps and lanes beside the network's lines (`cross_gates`' `besides`) lines of their own, as
    `build_network` would have if they'd been further off, busiest-first from the shapes it builds from (`weight`'s);
    returns how many lines it added"""
    stretches: Beside = defaultdict(list)
    for side in besides:
        for shape_id, s in side.items():
            stretches[shape_id].extend(s)
    added = 0
    min_cos = cos(radians(MAX_TURN_DEG))
    for shape_id in sorted(set(stretches) & set(weight), key=lambda k: (-weight[k], k)):
        path = paths[shape_id]
        for s0, s1 in sorted(stretches[shape_id]):
            # From a gate before the stretch to one after it
            s = np.arange(max(s0 - STEP_M, 0), min(s1 + STEP_M, path.s[-1]) + STEP_M / 2, STEP_M)
            xy, h = path.at(s), path.heading(s)
            all_xy, all_h = np.concatenate(net.xy), np.concatenate(net.heading)
            # Off every line heading its way by more than `SAME_M`, measured square to the line
            new = np.ones(len(s), bool)
            for i, near in enumerate(cKDTree(all_xy).query_ball_point(xy, SAME_M + STEP_M / 2)):
                for j in near:
                    d = xy[i] - all_xy[j]
                    if all_h[j] @ h[i] >= min_cos and abs(all_h[j, 0] * d[1] - all_h[j, 1] * d[0]) <= SAME_M:
                        new[i] = False
                        break
            edges = np.flatnonzero(np.diff(np.concatenate([[0], new.astype(int), [0]])))
            for a, b in zip(edges[::2], edges[1::2]):
                if (b - a) * STEP_M < MIN_NEW_M:
                    continue
                # Overlap the line it's beside by one gate at each end, as `build_network` does
                a, b = max(a - 1, 0), min(b + 1, len(s))
                net.xy.append(xy[a:b])
                net.heading.append(h[a:b])
                added += 1
    return added


def split_runs(crossings: list[Crossings]) -> list[tuple[int, int, int]]:
    """Split a line's gates into `(start, end, gate to measure at)` runs crossed by the same shapes, absorbing short runs and dividing long ones."""
    keys = [frozenset(c) for c in crossings]
    runs: list[tuple[int, int]] = []
    for i, key in enumerate(keys):
        if runs and keys[runs[-1][0]] == key:
            runs[-1] = runs[-1][0], i + 1
        else:
            runs.append((i, i + 1))
    solid = [r for r in runs if (r[1] - r[0]) * STEP_M >= MIN_RUN_M] or [max(runs, key=lambda r: r[1] - r[0])]
    merged: list[tuple[int, int, frozenset]] = []
    for a, b in solid:
        if merged and merged[-1][2] == keys[a]:
            merged[-1] = merged[-1][0], b, keys[a]
        else:
            merged.append((a, b, keys[a]))
    # Neighbouring runs meet halfway across whatever was absorbed between them
    cuts = [0, *((x[1] + y[0]) // 2 for x, y in zip(merged, merged[1:])), len(keys)]
    out = []
    for a, b, (_, _, key) in zip(cuts, cuts[1:], merged):
        same = np.array([i for i in range(a, b) if keys[i] == key])
        pieces = max(1, round((b - a) * STEP_M / MAX_SEGMENT_M))
        ends = [a + (b - a) * i // pieces for i in range(pieces + 1)]
        out.extend((x, y, int(same[np.abs(same - (x + y) / 2).argmin()])) for x, y in zip(ends, ends[1:]))
    return out


def tidy(name: str) -> str:
    """`"JFK BLVD VIA 32ND ST"` → `"JFK Blvd via 32nd St"`."""
    words = [ACRONYMS.get(w, w) for w in re.sub(r"\s+", " ", name).strip().title().split(" ")]
    out = " ".join(words).replace("'S", "'s").replace(" Via ", " via ")
    return re.sub(r"\b(\d+)(St|Nd|Rd|Th)\b", lambda m: m[1] + m[2].lower(), out)


def street_of(stop_name: str) -> tuple[str, str | None]:
    """`"BERGENLINE AVE AT 32ND ST"` → `("Bergenline Ave", "32nd St")`."""
    name = re.sub(r"\s+", " ", stop_name.upper().replace("#", "").replace("J.F. KENNEDY", "JFK"))
    streets = []
    for part in name.split(" AT ", maxsplit=1):
        part = re.split(r" \d+' ?[NSEW] OF | ?\(| ?- | LANE \d| BTW | OPPOSITE | ACROSS FROM | (?:NORTH|SOUTH|EAST|WEST) OF ", part.strip(), maxsplit=1)[0]
        street = re.sub(r"(?<= )\w+$", lambda m: SUFFIXES.get(m[0], m[0]), tidy(part).rstrip("."))
        streets.append(STREETS.get(street, street))
    return streets[0], streets[1] if len(streets) > 1 else None


def even_headway(buses_per_hour: float) -> float | None:
    return round(60 / buses_per_hour, 1) if buses_per_hour else None


def scheduled_headway(times: np.ndarray, start: float, end: float) -> float | None:
    """Twice the average wait of someone arriving at a random moment in `[start, end)`, in minutes. Equals the plain headway if buses are evenly spaced, and is longer if they bunch. `times` must be sorted and include the first bus after `end`."""
    nxt = times[times >= start]
    if not len(nxt) or nxt[-1] < end:
        return None
    total, at = 0.0, start
    for t in nxt:
        until = min(t, end)
        # Waits fall linearly from (t - at) to (t - until)
        total += ((t - at) ** 2 - (t - until) ** 2) / 2
        at = until
        if t >= end:
            break
    return round(2 * total / (end - start) / 60, 1)


def mix_of(per_route: Counter, hours: float) -> str | None:
    """How a segment's buses divide among routes."""
    total = sum(per_route.values())
    if not total:
        return None
    top = max(per_route.values())
    if len(per_route) == 1:
        return "one"
    if 60 * hours / total <= FREQUENT_MIN < 60 * hours / top:
        return "adds-up"
    return "dominant" if top / total >= DOMINANT else "shared"


def name_directions(features: list[dict]) -> None:
    """Label each segment's direction as `dir`. A street counts as north-south or east-west over its whole length, so that its labels don't flip where it bends."""
    ends = [np.diff(to_xy(*np.array(f["geometry"]["coordinates"])[[0, -1]].T), axis=0)[0] for f in features]
    spans: dict[str, np.ndarray] = defaultdict(lambda: np.zeros(2))
    for f, d in zip(features, ends):
        spans[f["properties"]["street"]] += np.abs(d)
    for f, d in zip(features, ends):
        street = f["properties"]["street"]
        axis = int((spans[street] if street else np.abs(d)).argmax())
        if abs(d[axis]) < 0.3 * np.hypot(*d):
            axis = 1 - axis
        f["properties"]["dir"] = (("Westbound", "Eastbound"), ("Southbound", "Northbound"))[axis][int(d[axis] > 0)]


def scheduled_at(p: Pattern, s: float) -> np.ndarray:
    """When each of a pattern's trips is scheduled to pass `s` along its shape, between its stops' times"""
    i = int(np.clip(np.searchsorted(p.stop_s, s), 1, len(p.stops) - 1))
    a, b = p.stop_s[i - 1], p.stop_s[i]
    w = float(np.clip((s - a) / (b - a), 0, 1)) if b > a else 0.0
    return p.times[:, i - 1] * (1 - w) + p.times[:, i] * w


def spans(line: list[Crossings], a: int, b: int) -> dict[str, tuple[float, float]]:
    """Where along each shape crossing a line's gates `a` to `b` (inclusive) it crosses the first and the last"""
    out: dict[str, tuple[float, float]] = {}
    for c in line[a:b + 1]:
        for k, s in c.items():
            out[k] = (out[k][0], s) if k in out else (s, s)
    return out


def measure(
    crossings: Crossings,
    by_shape: dict[str, list[Pattern]],
    span: dict[str, tuple[float, float]] | None = None,
) -> pl.DataFrame:
    """One row per bus crossing a gate: route, trip, headsign, time, and whether it stops nearby. With each shape's
    `span` of the segment (`spans`), also its scheduled metres and seconds over it (`m`, `sec`), where its stops' times
    cover all of it."""
    rows = []
    for shape_id, s in crossings.items():
        s0, s1 = (span or {}).get(shape_id, (s, s))
        for p in by_shape[shape_id]:
            if not p.stop_s[0] - OFF_END_M <= s <= p.stop_s[-1] + OFF_END_M:
                continue
            t = scheduled_at(p, s)
            serves = bool(np.abs(p.stop_s - s).min() <= NEAR_STOP_M)
            if p.stop_s[0] <= s0 < s1 <= p.stop_s[-1]:
                m, sec = s1 - s0, scheduled_at(p, s1) - scheduled_at(p, s0)
            else:
                m, sec = None, np.full(len(t), None)
            rows.extend((p.route, trip, sign, float(at), serves, m, dt) for trip, sign, at, dt in zip(p.trip_ids, p.headsigns, t, sec))
    schema = {"route": pl.Utf8, "trip": pl.Utf8, "headsign": pl.Utf8, "t": pl.Float64, "serves": pl.Boolean, "m": pl.Float64, "sec": pl.Float64}
    return pl.DataFrame(rows, schema=schema, orient="row")


def route_key(route: str) -> tuple[int, str]:
    digits = re.sub(r"\D", "", route)
    return int(digits) if digits else 10**6, route


def summarize(buses: pl.DataFrame) -> dict:
    """Per-period figures for the buses crossing one gate, for all of them (`""`) and only those that stop nearby (`"_s"`),
    and their scheduled speed (`_sched_mph`) over the segment, for all of them."""
    props: dict = {}
    routes: dict[str, dict] = {}
    for sign, route, n in buses.group_by("headsign", "route").len().sort("len", "headsign", descending=[True, False]).select("headsign", "route", "len").iter_rows():
        routes.setdefault(route, {"route": route, "to": tidy(re.sub(rf"^{route}[A-Z]* ", "", sign)), "stops": False})
    for route in buses.filter("serves")["route"].unique():
        routes[route]["stops"] = True
    for pid, (_, h0, h1) in PERIODS.items():
        hours = h1 - h0
        for suffix, df in (("", buses), ("_s", buses.filter("serves"))):
            inside = df.filter(pl.col("t").is_between(h0 * 3600, h1 * 3600, closed="left"))
            per_route = Counter(dict(inside.group_by("route").len().iter_rows()))
            n = inside.height
            props |= {
                f"{pid}_n{suffix}": n,
                f"{pid}_bph{suffix}": round(n / hours, 1),
                f"{pid}_hw{suffix}": even_headway(n / hours),
                f"{pid}_shw{suffix}": scheduled_headway(np.sort(df["t"].to_numpy()), h0 * 3600, h1 * 3600) if n else None,
                f"{pid}_mix{suffix}": mix_of(per_route, hours),
                f"{pid}_top{suffix}": max(per_route, key=lambda r: (per_route[r], r)) if n else None,
                f"{pid}_share{suffix}": round(max(per_route.values()) / n, 2) if n else None,
            }
            for route, count in per_route.items():
                routes[route][f"{pid}{suffix}"] = count
        timed = buses.filter(pl.col("t").is_between(h0 * 3600, h1 * 3600, closed="left")).drop_nulls("sec")
        sec = timed["sec"].sum()
        props[f"{pid}_sched_mph"] = round(timed["m"].sum() / sec * MPH, 1) if sec > 0 else None
    props["day_n"] = buses.height
    props["routes"] = sorted(routes.values(), key=lambda r: route_key(r["route"]))
    return props


def name_segment(
    crossings: Crossings,
    before: float,
    after: float,
    by_shape: dict[str, list[Pattern]],
    stop_names: dict[str, str],
) -> dict[str, str | None]:
    """Name a segment after the streets of the stops on it, or else of the stops on either side of it, if those agree. `near` is the closest stop its buses use, whichever street that's on."""
    total = sum(len(p.trip_ids) for shape_id in crossings for p in by_shape[shape_id])
    on: Counter = Counter()
    near: Counter = Counter()
    around: Counter = Counter()
    cross: dict[str, list[tuple[float, str]]] = defaultdict(list)
    for shape_id, s in crossings.items():
        for p in by_shape[shape_id]:
            n = len(p.trip_ids)
            inside = np.flatnonzero((p.stop_s >= s - before) & (p.stop_s <= s + after))
            for i in inside:
                street, at = street_of(stop_names[p.stops[i]])
                on[street] += n
                if at:
                    cross[street].append((float(p.stop_s[i] - s), at))
            i = int(np.abs(p.stop_s - s).argmin())
            if abs(p.stop_s[i] - s) <= NEAR_STOP_M:
                near[stop_names[p.stops[i]]] += n
            i = int(np.searchsorted(p.stop_s, s))
            if not len(inside) and 0 < i < len(p.stops) and p.stop_s[i] - p.stop_s[i - 1] <= 2 * NEAR_STOP_M:
                sides = {street_of(stop_names[p.stops[j]])[0] for j in (i - 1, i)}
                if len(sides) == 1:
                    around[sides.pop()] += n
    winner = lambda c: max(c, key=lambda k: (c[k], k)) if sum(c.values()) >= NAMING_SHARE * total else None
    closest = winner(near)
    names = {"street": winner(around), "from": None, "to": None, "near": None}
    if winner(on):
        names["street"] = winner(on)
        ends = sorted(cross[names["street"]])
        if ends:
            names |= {"from": ends[0][1], "to": ends[-1][1]}
    if closest:
        street, at = street_of(closest)
        names["near"] = f"{street} at {at}" if at else street
    return names


def link_opposites(features: list[dict]) -> None:
    """Point each segment at the one running the other way on the same street, as `opp`. A segment with no street name takes its opposite's, if they share a centerline."""
    xy = to_xy(*np.array([f["properties"]["gate"] for f in features]).T)
    lines = [LineString(to_xy(*np.array(f["geometry"]["coordinates"]).T)) for f in features]
    tree = STRtree(lines)
    inherited: dict[int, str | None] = {}
    for f, at in zip(features, xy):
        bearing = f["properties"]["bearing"]
        found = []
        for i in tree.query(Point(at), predicate="dwithin", distance=OPPOSITE_M):
            line = lines[i]
            s = line.project(Point(at))
            a, b = line.interpolate(max(s - 10, 0)), line.interpolate(min(s + 10, line.length))
            other = np.degrees(np.arctan2(b.x - a.x, b.y - a.y))
            if abs((other - bearing) % 360 - 180) <= MAX_TURN_DEG:
                found.append((line.distance(Point(at)), int(i)))
        away, f["properties"]["opp"] = min(found) if found else (None, None)
        if found and away <= SAME_LINE_M and not f["properties"]["street"]:
            inherited[f["id"]] = features[f["properties"]["opp"]]["properties"]["street"]
    for i, street in inherited.items():
        features[i]["properties"]["street"] = street


def load_boundary(path: Path) -> Polygon:
    features = json.loads(path.read_text())["features"]
    if len(features) != 1:
        raise ValueError(f"Expected one county in {path}, found {len(features)}")
    geom = shape(features[0]["geometry"])
    return Polygon(to_xy(*np.array(geom.exterior.coords).T))


# Street names from OpenStreetMap (`osm-fetch`, `osm-extract`, `names`)
DEFAULT_OSM_RAW = HERE.parent / "tmp/osm/streets.json"
DEFAULT_OSM = HERE / "osm-streets.geojson"
OVERPASS = "https://overpass-api.de/api/interpreter"
OVERPASS_HEADERS = {"User-Agent": "osm-streets-extract/1.0", "Accept": "application/json"}  # Overpass turns away curl's and urllib's own
OSM_HIGHWAYS = (
    "motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "living_street", "service", "busway",
    "motorway_link", "trunk_link", "primary_link", "secondary_link", "tertiary_link",
)
OSM_TAGS = ("highway", "name", "ref", "oneway", "junction", "destination", "destination:ref", "destination:street")
OSM_CELL_DEG = 0.01    # `osm-fetch` asks for the streets in each cell this size (lat and lon) that a segment comes within `OSM_KEEP_M` of
OSM_KEEP_M = 30.0      # `osm-extract` keeps the ways this close to a segment
OSM_NEAR_M = 15.0      # a segment runs along the nearest way within this …
OSM_TURN_DEG = 30.0    # … that heads its way within this (either way, if it's two-way)
OSM_SHARE = 0.5        # a segment takes the name of a street it runs along for this share of its length or more
OSM_MIN_SHARE = 1 / 3  # … or this share, if its stops name nothing; and both directions of a street take the name they run along most, if each runs along it this much
OSM_HOPS = 8           # a ramp's label follows other ramps this far to the streets it joins
OSM_FORK_DEG = 20.0    # where a ramp ends at streets no segment beside it is on, the one it turns onto must turn this much less than the others
OSM_NEXT_M = 25.0      # segments that start (or end) this near a ramp's end (or start), …
OSM_NEXT_DEG = 120.0   # … turning no more than this from it, are the ones a bus could go on to (or have come from)
OSM_CREDIT = "© OpenStreetMap contributors, ODbL"
OSM_COPYRIGHT = "https://www.openstreetmap.org/copyright"


def short_name(name: str) -> str:
    """A street's name as the map shows it: `"John F. Kennedy Boulevard"` → `"JFK Blvd"`, `"Frank E. Rodgers Boulevard
    South"` → `"Frank E. Rodgers Blvd S"`, but `"Avenue C"` and `"Boulevard East"` as they are. Of OpenStreetMap's
    `"A / B"` (a street with two names), `"A"`."""
    name = re.sub(r"\s+", " ", name.split(" / ")[0]).strip()
    for pattern, short in FULL_NAMES:
        name = re.sub(pattern, short, name)
    words = name.split(" ")
    for i in range(1, len(words)):
        if words[i] in STREET_TYPES:
            words[i] = ABBREVIATIONS.get(words[i], words[i])
            if i == len(words) - 2 and words[-1] in DIRECTIONS:
                words[-1] = DIRECTIONS[words[-1]]
    return " ".join(words)


def street_key(name: str) -> str:
    """What two spellings of a street's name have in common: `"Westside Ave"`, `"W Side Avenue"` → `"westsideave"`"""
    words = re.sub(r"[^a-z0-9]+", " ", short_name(name).lower()).split()
    same = {k.lower(): v.lower() for k, v in ABBREVIATIONS.items()} | {v.lower(): k.lower() for k, v in DIRECTIONS.items()}
    return "".join(same.get(w, w) for w in words if w != "jr")


def route_ref(ref: str) -> str:
    """A road's route number(s) (OpenStreetMap's `ref`) as a name: `"US 1;US 9"` → `"US 1/9"`, `"I 280"` → `"I-280"`"""
    parts = [re.sub(r"^I (?=\d)", "I-", p.strip()) for p in ref.split(";")]
    found = [re.fullmatch(r"([A-Z]+[ -])(\w+)( .+)?", p) for p in parts]
    if len(parts) > 1 and all(found) and len({(m[1], m[3]) for m in found}) == 1:
        return f"{found[0][1]}{'/'.join(m[2] for m in found)}{found[0][3] or ''}"
    return " / ".join(parts)


def street_label(tags: dict[str, str]) -> str | None:
    """A way's name, or else its route number(s)"""
    if tags.get("name"):
        return short_name(tags["name"])
    if tags.get("ref"):
        return route_ref(tags["ref"])
    return None


def oneway(tags: dict[str, str]) -> int:
    """1: a way is one-way in the order of its nodes. -1: against it. 0: two-way (or reversible)"""
    value = tags.get("oneway")
    if value in ("yes", "1", "true"):
        return 1
    if value == "-1":
        return -1
    if value is None and (tags["highway"] in ("motorway", "motorway_link") or tags.get("junction") == "roundabout"):
        return 1
    return 0


@dataclass
class Streets:
    """OpenStreetMap ways (`osm-extract`'s file): tags, nodes (lon/lat, as written), and lines in metres"""
    tags: list[dict[str, str]]
    nodes: list[list[tuple[float, float]]]
    lines: np.ndarray
    meta: dict = field(default_factory=dict)
    tree: STRtree = field(init=False)
    label: list[str | None] = field(init=False)
    ramp: np.ndarray = field(init=False)      # an unnamed, unnumbered link (`*_link`)
    direction: np.ndarray = field(init=False)  # `oneway`
    at: dict[tuple[float, float], list[tuple[int, int]]] = field(init=False)  # node → the ways through it, and where along each

    def __post_init__(self) -> None:
        self.tree = STRtree(self.lines)
        self.label = [street_label(t) for t in self.tags]
        self.ramp = np.array([t["highway"].endswith("_link") and not label for t, label in zip(self.tags, self.label)], bool)
        self.direction = np.array([oneway(t) for t in self.tags], int)
        self.at = defaultdict(list)
        for w, nodes in enumerate(self.nodes):
            for i, node in enumerate(nodes):
                self.at[node].append((w, i))

    @classmethod
    def of(cls, ways: list[tuple[dict[str, str], list[tuple[float, float]]]], meta: dict | None = None) -> "Streets":
        return cls(
            tags=[t for t, _ in ways],
            nodes=[n for _, n in ways],
            lines=np.array([LineString(to_xy(*np.array(n).T)) for _, n in ways]),
            meta=meta or {},
        )

    @classmethod
    def read(cls, path: Path) -> "Streets":
        """`osm-extract`'s GeoJSON: a way that's kept in parts is a MultiLineString, and each part is a way here"""
        doc = json.loads(path.read_text())
        ways = []
        for f in doc["features"]:
            g = f["geometry"]
            for part in [g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]:
                ways.append((f["properties"], [tuple(c) for c in part]))
        return cls.of(ways, doc["metadata"])


def samples(line: Path2D) -> np.ndarray:
    """Where along a segment `ways_along` looks: every `STEP_M`, from `STEP_M / 2` in (or its middle, if it's shorter)"""
    return np.arange(STEP_M / 2, line.s[-1], STEP_M) if line.s[-1] > STEP_M / 2 else np.array([line.s[-1] / 2])


def ways_along(streets: Streets, line: Path2D) -> np.ndarray:
    """The way a segment runs along at each point `STEP_M` apart along it, from `STEP_M / 2` in: the nearest within
    `OSM_NEAR_M` that heads its way within `OSM_TURN_DEG` (either way, if it's two-way), or -1 if there's none"""
    s = samples(line)
    at = points(line.at(s))
    near, way = streets.tree.query(at, predicate="dwithin", distance=OSM_NEAR_M)
    out = np.full(len(s), -1)
    if not len(near):
        return out
    lines = streets.lines[way]
    t = line_locate_point(lines, at[near])
    d = get_coordinates(line_interpolate_point(lines, t + 5)) - get_coordinates(line_interpolate_point(lines, np.maximum(t - 5, 0)))
    turn = (d * line.heading(s, reach=5)[near]).sum(axis=1) / np.maximum(np.hypot(d[:, 0], d[:, 1]), 1e-9)
    direction = streets.direction[way]
    ok = np.where(direction == 0, np.abs(turn), turn * direction) >= cos(radians(OSM_TURN_DEG))
    near, way, off = near[ok], way[ok], distance(lines[ok], at[near[ok]])
    if not len(near):
        return out
    order = np.lexsort((way, off, near))
    first = np.concatenate([[True], np.diff(near[order]) > 0])
    out[near[order][first]] = way[order][first]
    return out


def follow_ramp(streets: Streets, way: int, forward: bool, ahead: bool) -> dict[str, float]:
    """The streets a ramp joins, going on (`ahead`) or back from `way`, which the bus runs along in the order of its
    nodes (`forward`) or against it: those of the ways through that end of it that a bus could take on (or have come
    from), or through the end of the ramps it leads on to (or from), the nearest within `OSM_HOPS` of it. Each with how
    far (degrees) a bus turns onto it (or off it)."""
    def steps(w: int, i: int) -> list[int]:
        """Which way(s) along `w` a bus could go from its node `i` (going `ahead`; or, going back, have come)"""
        step = streets.direction[w] * (1 if ahead else -1)
        return [d for d in (1, -1) if 0 <= i + d < len(streets.nodes[w]) and step in (0, d)]

    def heading(w: int, i: int, d: int) -> np.ndarray:
        xy = get_coordinates(streets.lines[w])
        v = xy[i + d] - xy[i]
        return v / max(float(np.hypot(*v)), 1e-9)

    seen = {way}
    i = len(streets.nodes[way]) - 1 if forward == ahead else 0
    d = -1 if i else 1
    frontier = [(streets.nodes[way][i], -heading(way, i, d))]
    for _ in range(OSM_HOPS):
        turns: dict[str, float] = {}
        nxt = []
        for node, h in frontier:
            for w, i in streets.at[node]:
                if w in seen:
                    continue
                seen.add(w)
                for d in steps(w, i):
                    turn = degrees(acos(np.clip(float(h @ heading(w, i, d)), -1, 1)))
                    if streets.label[w]:
                        turns[streets.label[w]] = min(turn, turns.get(streets.label[w], 180))
                    elif streets.ramp[w] and i in (0, len(streets.nodes[w]) - 1):
                        j = len(streets.nodes[w]) - 1 - i
                        nxt.append((streets.nodes[w][j], -heading(w, j, -d)))
        if turns:
            return turns
        frontier = nxt
    return {}


def ramp_end(turns: dict[str, float], next_to: frozenset[str] | set[str] = frozenset()) -> str | None:
    """Which of the streets at one end of a ramp (`follow_ramp`'s) a bus takes: one that a segment beside that end is on
    (`street_key`s, `next_to`), or else the only one, or else the one it turns least onto by `OSM_FORK_DEG` or more"""
    ranked = sorted(turns, key=lambda k: (turns[k], k))
    on = [k for k in ranked if street_key(k) in next_to]
    if on:
        return on[0]
    if len(ranked) == 1 or (ranked and turns[ranked[1]] - turns[ranked[0]] >= OSM_FORK_DEG):
        return ranked[0]
    return None


def ramp_label(start: str | None, end: str | None) -> str:
    """`"Ramp from <street> to <street>"`, `"Ramp to <street>"`, … , `"Ramp"`; or `"Ramp off and back onto <street>"`"""
    if start and start == end:
        return f"Ramp off and back onto {start}"
    return "Ramp" + (f" from {start}" if start else "") + (f" to {end}" if end else "")


RAMP_LABEL = re.compile(r"Ramp( from .+)?( to .+)?|Ramp off and back onto .+")


def ramp_ends(streets: Streets, line: Path2D, ways: np.ndarray) -> tuple[dict[str, float], dict[str, float]]:
    """The streets a segment on ramps (`ways` along it, `ways_along`'s) may come from and go to (`follow_ramp`'s): those
    the first ramp it's on comes from, and the last one goes to"""
    on = np.flatnonzero((ways >= 0) & streets.ramp[np.maximum(ways, 0)])
    ends = []
    for k, ahead in ((on[0], False), (on[-1], True)):
        w = int(ways[k])
        forward = streets.direction[w] >= 0
        if not streets.direction[w]:
            # Two-way: which way the segment runs along it, at that point
            s = samples(line)[k:k + 1]
            t = line_locate_point(streets.lines[w], Point(line.at(s)[0]))
            a, b = get_coordinates(line_interpolate_point(streets.lines[w], [max(t - 5, 0), t + 5]))
            forward = float((b - a) @ line.heading(s, reach=5)[0]) >= 0
        ends.append(follow_ramp(streets, w, forward, ahead))
    return ends[0], ends[1]


@dataclass
class OsmStreet:
    """The streets OpenStreetMap has along a segment (`osm_street`)"""
    n: int                    # points looked at along it (`ways_along`'s)
    votes: Counter            # … on each named street (a name or a route number), except service roads
    name: str | None = None   # the one it runs along for `OSM_SHARE` of its length or more, …
    minor: bool = False       # … which is a service road's (a bus lane in a terminal, a driveway): its stops' name is better
    other: str | None = None  # else, the street or ramps (a label for them, `ramp_label`) it runs along most, for `OSM_MIN_SHARE` of it or more
    ramp: bool = False        # … which are ramps, …
    ends: tuple[dict[str, float], dict[str, float]] = ({}, {})  # … from and to streets these (`ramp_ends`)


def osm_street(streets: Streets, line: Path2D) -> OsmStreet:
    """What OpenStreetMap says a segment runs along"""
    ways = ways_along(streets, line)
    on = ways[ways >= 0]
    service = np.array([streets.tags[w]["highway"] == "service" for w in on], bool)
    named = Counter(streets.label[w] for w in on if streets.label[w])
    found = OsmStreet(n=len(ways), votes=Counter(streets.label[w] for w, minor in zip(on, service) if streets.label[w] and not minor))
    top = max(named, key=lambda k: (named[k], k), default=None)
    ramps = int(streets.ramp[on].sum())
    if top and named[top] >= OSM_SHARE * len(ways):
        found.name = top
        found.minor = top not in found.votes
    elif max(ramps, named[top] if top else 0) >= OSM_MIN_SHARE * len(ways):
        found.ramp = ramps >= (named[top] if top else 0)
        if found.ramp:
            found.ends = ramp_ends(streets, line, ways)
            found.other = ramp_label(*map(ramp_end, found.ends))
        else:
            found.other = top
    return found


def name_streets(features: list[dict], streets: Streets) -> Counter:
    """Name each segment (`street`) after the street it runs along in OpenStreetMap (`osm_street`), or else keep the
    name it has (its stops', from `name_segment`), or else after the street or ramps it runs along most. Both directions
    of a street (`opp`s of each other) get one name: the one they run along most, if each runs along it for
    `OSM_MIN_SHARE` of its length, or else either's, if the other has none. A ramp's label names the streets it joins
    that the segments before and after it are on, where it can. One street is spelled one way everywhere.
    Where a segment's stops are on a street it only crosses, its `from` and `to` (where they are along it) become that
    street. Then labels directions again (`name_directions`), as they follow street names. Run after `link_opposites`;
    running it again changes nothing. Returns how many segments got their names each way."""
    lines = [Path2D.of(to_xy(*np.array(f["geometry"]["coordinates"]).T)) for f in features]
    found = [osm_street(streets, line) for line in lines]
    before = [f["properties"]["street"] for f in features]
    names: list[str | None] = []
    sources: list[str] = []
    for old, o in zip(before, found):
        # A name it has may be one this gave it, running before
        if old and RAMP_LABEL.fullmatch(old):
            old = None
        if o.name and not (o.minor and old and old != o.other):
            names.append(o.name), sources.append("osm")
        elif old and old != o.other:
            names.append(old), sources.append("stops")
        else:
            names.append(o.other), sources.append("none" if not o.other else "ramp" if o.ramp else "osm")
    for i, f in enumerate(features):
        j = f["properties"]["opp"]
        if j is None or j <= i or features[j]["properties"]["opp"] != i or names[i] == names[j]:
            continue
        if not names[i] or not names[j]:
            k = j if names[j] else i
            if sources[k] != "ramp":  # a ramp's label is one way's
                names[i] = names[j] = names[k]
                sources[i] = sources[j] = sources[k]
            continue
        both = found[i].votes + found[j].votes
        top = max(both, key=lambda k: (both[k], k), default=None)
        if top and found[i].votes[top] >= OSM_MIN_SHARE * found[i].n and found[j].votes[top] >= OSM_MIN_SHARE * found[j].n:
            names[i] = names[j] = top
            sources[i] = sources[j] = "osm"
        elif "ramp" not in (sources[i], sources[j]) and LineString(to_xy(*np.array(features[j]["geometry"]["coordinates"]).T)).distance(Point(to_xy(*np.array([f["properties"]["gate"]]).T)[0])) <= SAME_LINE_M:
            # On one centerline, so one street, whose stops' names differ: either
            k = min((i, j), key=lambda k: (sources[k] != "osm", names[k]))
            names[i] = names[j] = names[k]
            sources[i] = sources[j] = sources[k]
    # Which streets a ramp joins: those the segments a bus could go on to (or have come from) are on, those starting
    # (ending) within `OSM_NEXT_M` of its end (start) that don't turn back (by more than `OSM_NEXT_DEG`), if it can tell
    first = np.array([line.at(np.array([0.0]))[0] for line in lines])
    last = np.array([line.at(line.s[-1:])[0] for line in lines])
    out = np.array([line.heading(np.array([0.0]))[0] for line in lines])
    into = np.array([line.heading(line.s[-1:])[0] for line in lines])
    def beside(i: int, ahead: bool) -> set[str]:
        ends, at, turn = (first, last[i], out @ into[i]) if ahead else (last, first[i], into @ out[i])
        near = (np.hypot(*(ends - at).T) <= OSM_NEXT_M) & (turn >= cos(radians(OSM_NEXT_DEG)))
        return {street_key(names[j]) for j in np.flatnonzero(near) if names[j] and sources[j] != "ramp"}
    for i, o in enumerate(found):
        if sources[i] == "ramp":
            names[i] = ramp_label(ramp_end(o.ends[0], beside(i, False)), ramp_end(o.ends[1], beside(i, True)))
    # Each street's spelling: the one OpenStreetMap gives it most, where it names it, else its stops'
    spellings: dict[str, dict[str, Counter]] = {"osm": defaultdict(Counter), "stops": defaultdict(Counter)}
    for name, source in zip(names, sources):
        if source in spellings:
            spellings[source][street_key(name)][short_name(name)] += 1
    spelled = {k: max(c, key=lambda n: (c[n], n)) for k, c in (spellings["stops"] | spellings["osm"]).items()}
    for f, old, name in zip(features, before, names):
        p = f["properties"]
        p["street"] = spelled.get(street_key(name), name) if name else None
        if old and name and street_key(old) != street_key(name):
            for k in ("from", "to"):
                if p[k] and street_key(p[k]) == street_key(name):
                    p[k] = old
    name_directions(features)
    return Counter(sources)


def named_from(sources: Counter) -> str:
    """How many segments `name_streets` named each way"""
    return f"Named {sources['osm']} segments from OpenStreetMap, {sources['stops']} from their stops, {sources['ramp']} as ramps; {sources['none']} unnamed"


def names_metadata(streets: Streets) -> dict:
    """`metadata.names`: where `street` comes from, with OpenStreetMap's credit"""
    return {
        "source": f"OpenStreetMap, as of {streets.meta['osm_base']} (`osm-streets.geojson`)",
        "attribution": OSM_CREDIT,
        "copyright": OSM_COPYRIGHT,
        "license": "Street names come from OpenStreetMap, so this file is a derivative database under the Open Database License (ODbL 1.0)",
        "method": f"`street`: the OpenStreetMap street a segment runs along for {OSM_SHARE:.0%} of its length or more (the nearest way within {OSM_NEAR_M:.0f} m heading its way within {OSM_TURN_DEG:.0f}°), by name or else route number, unless it's a service road and its stops name it; else its stops' street; else, on ramps, \"Ramp from … to …\" (the streets they join: those the segments before and after are on, or else the one a bus turns least onto). Both directions of a street (`opp`) get the same name",
    }


def overpass_query(features: list[dict]) -> str:
    """Overpass QL for every way of `OSM_HIGHWAYS` in the `OSM_CELL_DEG` cells that a segment comes within `OSM_KEEP_M`
    of, a box per run of cells along each row"""
    cells: set[tuple[int, int]] = set()
    pad = np.array([OSM_KEEP_M / M_PER_DEG_LON, OSM_KEEP_M / M_PER_DEG_LAT])
    for f in features:
        line = Path2D.of(to_xy(*np.array(f["geometry"]["coordinates"]).T))
        lonlat = np.array(to_lonlat(line.at(np.append(np.arange(0, line.s[-1], STEP_M), line.s[-1]))))
        for corner in np.array([[-1, -1], [-1, 1], [1, -1], [1, 1]]) * pad:
            cells |= {(int(y), int(x)) for x, y in np.floor((lonlat + corner) / OSM_CELL_DEG)}
    boxes = []
    for row in sorted({y for y, _ in cells}):
        xs = sorted(x for y, x in cells if y == row)
        starts = [x for x in xs if x - 1 not in xs]
        ends = [x for x in xs if x + 1 not in xs]
        boxes.extend((row, a, b) for a, b in zip(starts, ends))
    highways = "|".join(OSM_HIGHWAYS)
    deg = lambda i: f"{i * OSM_CELL_DEG:.2f}"
    ways = "\n".join(f'  way["highway"~"^({highways})$"]({deg(y)},{deg(a)},{deg(y + 1)},{deg(b + 1)});' for y, a, b in boxes)
    return f"[out:json][timeout:600];\n(\n{ways}\n);\nout geom tags;\n"


def merge_overpass(docs: list[dict]) -> dict:
    """Several Overpass responses (`osm-fetch`'s) as one: a way in more than one comes from the newest, and the data is
    as of the oldest"""
    docs = sorted(docs, key=lambda d: d["osm3s"]["timestamp_osm_base"])
    elements = {(e["type"], e["id"]): e for d in docs for e in d["elements"]}
    return {"osm3s": docs[0]["osm3s"], "elements": list(elements.values())}


def extract_streets(doc: dict, features: list[dict]) -> dict:
    """The parts of the ways in an Overpass response (`osm-fetch`'s) within `OSM_KEEP_M` of a segment: each run of
    their edges that is, with only `OSM_TAGS`, nodes to 6 decimals, as GeoJSON"""
    segments = STRtree([LineString(to_xy(*np.array(f["geometry"]["coordinates"]).T)) for f in features])
    ways = {e["id"]: e for e in doc["elements"] if e["type"] == "way"}
    kept = []
    for way_id in sorted(ways):
        e = ways[way_id]
        nodes = [[round(p["lon"], 6), round(p["lat"], 6)] for p in e["geometry"]]
        xy = to_xy(*np.array(nodes).T)
        edges, _ = segments.query(linestrings(np.stack([xy[:-1], xy[1:]], axis=1)), predicate="dwithin", distance=OSM_KEEP_M)
        near = np.zeros(len(nodes) - 1, bool)
        near[edges] = True
        bounds = np.flatnonzero(np.diff(np.concatenate([[0], near.astype(int), [0]])))
        parts = [nodes[a:b + 1] for a, b in zip(bounds[::2], bounds[1::2])]
        if not parts:
            continue
        kept.append({
            "type": "Feature",
            "id": way_id,
            "geometry": {"type": "LineString", "coordinates": parts[0]} if len(parts) == 1 else {"type": "MultiLineString", "coordinates": parts},
            "properties": {k: e["tags"][k] for k in OSM_TAGS if k in e["tags"]},
        })
    return {
        "type": "FeatureCollection",
        "metadata": {
            "source": "OpenStreetMap, via the Overpass API (`corridors.py osm-fetch`)",
            "osm_base": doc["osm3s"]["timestamp_osm_base"],
            "attribution": OSM_CREDIT,
            "copyright": OSM_COPYRIGHT,
            "license": "Open Database License (ODbL 1.0)",
            "kept": f"The stretches of ways within {OSM_KEEP_M:.0f} m of a segment of `corridors.geojson` (a way with several is a MultiLineString), with their {', '.join(f'`{k}`' for k in OSM_TAGS)} tags",
        },
        "features": kept,
    }


def write_lines(path: Path, collection: dict) -> None:
    """A FeatureCollection, a feature per line, so that a diff shows which ones changed"""
    head = json.dumps({k: v for k, v in collection.items() if k != "features"}, ensure_ascii=False, separators=(",", ":"))[:-1]
    rows = ",\n".join(json.dumps(f, ensure_ascii=False, separators=(",", ":")) for f in collection["features"])
    path.write_text(f'{head},"features":[\n{rows}\n]}}\n')


# Riders on board (`riders`): Jersey City's April 2025 ons and offs, laid along the schedule that was running then
DEFAULT_RIDERSHIP = HERE.parent / "ridership/stops.geojson"
DEFAULT_RIDERS_GTFS = HERE.parent / "tmp/gtfs/bus_data-2025-04-06.zip"  # `ridership.py fetch` downloads it
RIDERS_SOURCE = "jc-2025-04"
RIDERS_DAY = date(2025, 4, 9)  # a Wednesday early in the April 2025 pick, with the usual weekday service
ALLOCATION_ROUNDS = 100
ALLOCATION_PRIOR = 0.1         # riders per trip a pattern is assumed to carry, so that empty ones still get a share of offs
# `riders` stops with an error past both of these, for a route-direction's riders still on board at a terminus in Jersey City, or below zero anywhere. Small routes' counts are noisy: route 14, with 244 ons one way, ends with 48 on board
MAX_MISMATCH_SHARE = 0.15      # of its ons in Jersey City
MAX_MISMATCH = 50              # riders
MIN_COUNTED_SHARE = 0.9        # a segment gets riders only if the counted routes run this share of the buses crossing it


@dataclass
class Profile:
    """One stop pattern's average weekday ons and offs at each stop (Jersey City's only), and so the riders on board between stops."""
    pattern: Pattern
    direction: str
    codes: list[str]
    counted: np.ndarray        # per stop: in Jersey City, so its counts are known (zero if it has no row)
    on: np.ndarray
    off: np.ndarray
    # Riders on board when the bus reaches the first Jersey City stop. `none`: it starts there. `exact`: it ends in Jersey City, so this is what empties it. `at least`: it passes through, and the riders it carries straight through are never counted, so this is only the least that keeps the load from going negative
    inflow: float = 0.0
    inflow_kind: str = "none"

    @property
    def trips(self) -> int:
        return len(self.pattern.trip_ids)

    @property
    def first(self) -> int:
        return int(np.flatnonzero(self.counted)[0])

    @property
    def last(self) -> int:
        return int(np.flatnonzero(self.counted)[-1])

    def loads(self) -> np.ndarray:
        """Riders on board after each stop: entry k is the link from stop k to stop k + 1."""
        return self.inflow + np.cumsum(self.on - self.off)

    def known(self) -> range:
        """Links whose load is known: from the one entering Jersey City to the one leaving it. Riders get on and off outside it uncounted."""
        return range(max(self.first - 1, 0), min(self.last, len(self.codes) - 2) + 1)

    def set_inflow(self) -> None:
        self.inflow = 0.0
        running = self.loads()
        if self.first == 0:
            self.inflow_kind = "none"
        elif self.last == len(self.codes) - 1:
            self.inflow, self.inflow_kind = max(-float(running[-1]), 0.0), "exact"
        else:
            self.inflow, self.inflow_kind = max(-float(running[self.first:self.last + 1].min()), 0.0), "at least"


def read_counts(path: Path) -> tuple[dict[tuple[str, str], tuple[int, int]], set[str]]:
    """Average weekday `(ons, offs)` by `(route, stop_code)`, and every stop code the Jersey City release lists."""
    doc = json.loads(path.read_text())
    counts = {}
    codes = set(doc["meta"]["sources"][RIDERS_SOURCE]["listed_without_ridership"])
    for f in doc["features"]:
        p = f["properties"]
        if p["source"] != RIDERS_SOURCE:
            continue
        codes.add(p["stop_code"])
        for r in p["routes"]:
            if r.get("wk"):
                counts[(r["route"], p["stop_code"])] = tuple(r["wk"])
    return counts, codes


def load_profiles(
    gtfs_path: Path,
    day: date,
    counts: dict[tuple[str, str], tuple[int, int]],
    jc_codes: set[str],
    bounds: tuple[float, float, float, float],
) -> tuple[list[Profile], dict[str, Path2D], dict[str, Counter], list[str]]:
    """Stop patterns of the counted routes running on `day`; the shapes of every bus trip that day within `bounds` (lon/lat), with the trips per route on each; and any stop between two Jersey City stops that the counts don't list."""
    gtfs = read_gtfs(gtfs_path, "routes", "trips", "calendar", "calendar_dates", "stops", "stop_times", "shapes")
    routes = {r for r, _ in counts}
    names = gtfs["routes"].select("route_id", pl.col("route_short_name").alias("route"))
    # `route_id` is NJT's internal number in the public feed: patterns are keyed by the name riders know, as the counts are
    every = (
        bus_trips(gtfs)
        .filter(pl.col("service_id").is_in(list(services_on(gtfs["calendar"], gtfs["calendar_dates"], day))))
        .join(names, on="route_id")
        .drop("route_id")
        .rename({"route": "route_id"})
    )
    trips = every.filter(pl.col("route_id").is_in(list(routes)))
    missing = routes - set(trips["route_id"])
    if missing:
        raise ValueError(f"Counted routes with no trips on {day}: {sorted(missing)}")
    x0, y0, x1, y1 = bounds
    pts = (
        gtfs["shapes"]
        .join(every.select("shape_id").unique(), on="shape_id", how="semi")
        .with_columns(pl.col("shape_pt_lat", "shape_pt_lon").cast(pl.Float64), pl.col("shape_pt_sequence").cast(pl.Int32))
        .filter(pl.col("shape_id").is_in(list(set(trips["shape_id"]))) | (pl.col("shape_pt_lon").is_between(x0, x1) & pl.col("shape_pt_lat").is_between(y0, y1)).any().over("shape_id"))
        .sort("shape_id", "shape_pt_sequence")
    )
    paths = {
        shape_id: Path2D.of(to_xy(g["shape_pt_lon"].to_numpy(), g["shape_pt_lat"].to_numpy()))
        for (shape_id,), g in pts.group_by("shape_id", maintain_order=True)
    }
    shape_routes: dict[str, Counter] = defaultdict(Counter)
    for shape_id, route in every.filter(pl.col("shape_id").is_in(list(paths))).select("shape_id", "route_id").iter_rows():
        shape_routes[shape_id][route] += 1
    code = dict(zip(gtfs["stops"]["stop_id"], gtfs["stops"]["stop_code"]))
    direction = dict(zip(trips["trip_id"], trips["direction_id"]))
    profiles, holes = [], set()
    for p in load_patterns(gtfs, trips, paths):
        codes = [code[s] for s in p.stops]
        listed = np.array([c in jc_codes for c in codes])
        if not listed.any():
            continue
        a, b = np.flatnonzero(listed)[[0, -1]]
        holes |= {c for c in codes[a:b + 1] if c not in jc_codes}
        counted = listed.copy()
        counted[a:b + 1] = True
        dirs = {direction[t] for t in p.trip_ids}
        if len(dirs) != 1:
            raise ValueError(f"Route {p.route}, shape {p.shape_id}: trips in both directions share a stop pattern")
        profiles.append(Profile(pattern=p, direction=dirs.pop(), codes=codes, counted=counted, on=np.zeros(len(codes)), off=np.zeros(len(codes))))
    served = {(p.pattern.route, c) for p in profiles for c in p.codes}
    unserved = sorted(k for k in counts if k not in served)
    if unserved:
        raise ValueError(f"Counts at stops their route doesn't serve on {day}: {unserved[:10]}{' …' if len(unserved) > 10 else ''}")
    err(f"{trips.height} trips on {len(routes)} counted routes on {day}, in {len(profiles)} stop patterns that reach Jersey City")
    return profiles, paths, shape_routes, sorted(holes)


def allocate(profiles: list[Profile], counts: dict[tuple[str, str], tuple[int, int]]) -> None:
    """Split each stop's ons and offs (counted per route, not per pattern or direction) among the patterns that stop there.

    Ons go by departures: to patterns that don't end at the stop, in proportion to their trips. Offs go by riders arriving: to patterns that don't start there, in proportion to the load each brings, which depends on how offs were split upstream, so the split is repeated until it settles."""
    departing: dict[tuple[str, str], float] = defaultdict(float)
    for p in profiles:
        for c in p.codes[:-1]:
            departing[(p.pattern.route, c)] += p.trips
    for p in profiles:
        for i, c in enumerate(p.codes[:-1]):
            if p.counted[i]:
                p.on[i] = counts.get((p.pattern.route, c), (0, 0))[0] * p.trips / departing[(p.pattern.route, c)]
    for _ in range(ALLOCATION_ROUNDS):
        for p in profiles:
            p.set_inflow()
        arriving: dict[tuple[str, str], float] = defaultdict(float)
        weights = []
        for p in profiles:
            before = np.concatenate([[p.inflow], p.loads()[:-1]])
            w = np.maximum(before, 0) + ALLOCATION_PRIOR * p.trips
            w[0] = 0  # nobody gets off where the bus starts
            weights.append(w)
            for i, c in enumerate(p.codes):
                arriving[(p.pattern.route, c)] += w[i]
        change = 0.0
        for p, w in zip(profiles, weights):
            off = np.array([
                counts.get((p.pattern.route, c), (0, 0))[1] * w[i] / arriving[(p.pattern.route, c)] if p.counted[i] and w[i] else 0.0
                for i, c in enumerate(p.codes)
            ])
            change = max(change, float(np.abs(off - p.off).max()))
            p.off = off
        if change < 0.01:
            break
    for p in profiles:
        p.set_inflow()


def check_profiles(profiles: list[Profile]) -> list[dict]:
    """One row per route and direction, with the checks `riders` reports and enforces."""
    rows = []
    groups: dict[tuple[str, str], list[Profile]] = defaultdict(list)
    for p in profiles:
        groups[(p.pattern.route, p.direction)].append(p)
    for (route, d), ps in sorted(groups.items(), key=lambda kv: (route_key(kv[0][0]), kv[0][1])):
        ons = sum(float(p.on.sum()) for p in ps)
        offs = sum(float(p.off.sum()) for p in ps)
        ends_in = [p for p in ps if p.last == len(p.codes) - 1]
        ends_out = [p for p in ps if p.last < len(p.codes) - 1]
        lowest = min(float(p.loads()[list(p.known())].min()) for p in ps)
        main = max(ps, key=lambda p: p.trips)
        rows.append(dict(
            route=route,
            dir=d,
            to=tidy(re.sub(rf"^{route}[A-Z]* ", "", Counter(main.pattern.headsigns).most_common(1)[0][0]).split("-Exact")[0]),
            patterns=len(ps),
            trips=sum(p.trips for p in ps),
            ons=round(ons),
            offs=round(offs),
            carried_in=round(sum(p.inflow for p in ps)),
            carried_in_kind="/".join(sorted({p.inflow_kind for p in ps if p.inflow_kind != "none"})) or "-",
            carried_out=round(sum(float(p.loads()[p.last]) for p in ends_out)),
            left_on=round(sum(float(p.loads()[-1]) for p in ends_in)),
            lowest=round(lowest),
        ))
    return rows


def segment_riders(
    features: list[dict],
    profiles: list[Profile],
    paths: dict[str, Path2D],
    shape_routes: dict[str, Counter],
) -> int:
    """Add weekday riders on board to each segment that the counts cover, from the patterns crossing its gate. Returns how many got them.

    A segment is covered if every counted bus crossing it is on a stretch whose load is known (in Jersey City, or between its last stop there and the next one outside), and the counted routes run most of the buses crossing it that day: past the city line, a known stretch can share the street with many routes that weren't counted, such as the Lincoln Tunnel's. Both tests use the schedule the counts were taken under, not `build`'s, whose routes may differ."""
    counted = {p.pattern.route for p in profiles}
    gates = np.array([f["properties"]["gate"] for f in features])
    bearing = np.radians([f["properties"]["bearing"] for f in features])
    net = Network(xy=list(to_xy(gates[:, 0], gates[:, 1])[:, None, :]), heading=list(np.column_stack([np.sin(bearing), np.cos(bearing)])[:, None, :]))
    by_shape: dict[str, list[Profile]] = defaultdict(list)
    for p in profiles:
        by_shape[p.pattern.shape_id].append(p)
    # Gates all along each segment, to leave out the shapes beside it
    lines = [Path2D.of(to_xy(*np.array(f["geometry"]["coordinates"]).T)) for f in features]
    spans = [np.linspace(0, line.s[-1], max(2, int(np.ceil(line.s[-1] / STEP_M)) + 1)) for line in lines]
    along = Network(xy=[line.at(s) for line, s in zip(lines, spans)], heading=[line.heading(s) for line, s in zip(lines, spans)])
    _, besides = cross_gates(along, paths)
    covered = 0
    for f, (crossings,), side in zip(features, cross_gates(net, paths)[0], besides):
        crossings = {k: s for k, s in crossings.items() if k not in side}
        per_route: dict[str, list] = {}
        unknown = 0
        buses: Counter = Counter()
        for shape_id, s in crossings.items():
            buses.update(shape_routes[shape_id])
            for p in by_shape.get(shape_id, []):
                stop_s = p.pattern.stop_s
                if not stop_s[0] - OFF_END_M <= s <= stop_s[-1] + OFF_END_M:
                    continue
                link = int(np.clip(np.searchsorted(stop_s, s), 1, len(stop_s) - 1)) - 1
                if link not in p.known():
                    unknown += p.trips
                    continue
                r = per_route.setdefault(p.pattern.route, [0.0, False, 0])
                r[0] += max(float(p.loads()[link]), 0.0)  # a negative load is a counting mismatch, which `check_profiles` reports
                r[1] |= p.inflow_kind == "at least"
                r[2] += p.trips
        props = f["properties"]
        for k in ("riders", "riders_at_least", "riders_routes", "riders_uncounted"):
            props.pop(k, None)
        uncounted = {r: n for r, n in buses.items() if r not in counted}
        if not per_route or unknown or sum(uncounted.values()) > (1 - MIN_COUNTED_SHARE) * sum(buses.values()):
            continue
        covered += 1
        props["riders"] = round(sum(r[0] for r in per_route.values()))
        props["riders_at_least"] = any(r[1] for r in per_route.values())
        props["riders_routes"] = [
            dict(route=route, riders=round(n), trips=trips, **({"at_least": True} if least else {}))
            for route, (n, least, trips) in sorted(per_route.items(), key=lambda kv: -kv[1][0])
        ]
        if uncounted:
            props["riders_uncounted"] = sorted(uncounted, key=route_key)
    return covered


@group()
def cli() -> None:
    """Combined bus frequency on Hudson County streets, from NJ TRANSIT's static GTFS."""


@cli.command()
@option('-g', '--gtfs', "gtfs_path", default=DEFAULT_GTFS, type=Path, help="Static GTFS zip")
def days(gtfs_path: Path) -> None:
    """List the feed's service days, with bus trip counts, and which one counts as typical."""
    gtfs = read_gtfs(gtfs_path, "routes", "trips", "calendar", "calendar_dates")
    listed = feed_days(gtfs)
    pick = typical_day(listed)
    for d in listed:
        note = "typical" if d.day == pick else "candidate" if d.candidate else "exceptions" if d.exceptions else ""
        print(f"{d.day}\t{d.day:%a}\t{d.trips}\t{note}".rstrip())


@cli.command()
@option('-b', '--boundary', default=DEFAULT_BOUNDARY, type=Path, help="GeoJSON with the county polygon")
@option('-d', '--date', "day", type=date.fromisoformat, help="Service day (YYYY-MM-DD); default: a typical Tue-Thu")
@option('-g', '--gtfs', "gtfs_path", default=DEFAULT_GTFS, type=Path, help="Static GTFS zip")
@option('-m', '--margin', default=800.0, help="How far past the county line to keep, in metres")
@option('-o', '--out', default=DEFAULT_OUT, type=Path, help="GeoJSON to write")
@option('-s', '--streets', default=DEFAULT_OSM, type=Path, help="`osm-extract`'s OpenStreetMap streets, to name segments after")
def build(
    boundary: Path,
    day: date | None,
    gtfs_path: Path,
    margin: float,
    out: Path,
    streets: Path,
) -> None:
    """Compute combined frequency per street segment and direction, and write it as GeoJSON."""
    gtfs = read_gtfs(gtfs_path, "routes", "trips", "calendar", "calendar_dates", "feed_info", "stops", "stop_times", "shapes")
    listed = {d.day: d for d in feed_days(gtfs)}
    day = day or typical_day(list(listed.values()))
    if day not in listed or not listed[day].trips:
        raise ValueError(f"No service on {day} in this feed")
    err(f"Service day: {day:%a %Y-%m-%d}, {listed[day].trips} bus trips statewide")

    county = load_boundary(boundary)
    region = county.buffer(margin)
    for lon, lat, radius in ANCHORS.values():
        anchor = Point(*to_xy([lon], [lat])[0])
        region = region.union(anchor.buffer(radius)).union(shortest_line(anchor, county).buffer(margin))
    prepare(county)
    prepare(region)

    trips = bus_trips(gtfs).filter(pl.col("service_id").is_in(list(services_on(gtfs["calendar"], gtfs["calendar_dates"], day))))
    if trips["shape_id"].null_count():
        raise ValueError("Some bus trips have no shape")
    pts = (
        gtfs["shapes"]
        .join(trips.select("shape_id").unique(), on="shape_id", how="semi")
        .with_columns(pl.col("shape_pt_lat", "shape_pt_lon").cast(pl.Float64), pl.col("shape_pt_sequence").cast(pl.Int32))
        .sort("shape_id", "shape_pt_sequence")
    )
    paths: dict[str, Path2D] = {}  # every shape near the map: all of their buses are counted …
    enter: set[str] = set()        # … but only the shapes that enter the county add lines to it
    for (shape_id,), g in pts.group_by("shape_id", maintain_order=True):
        path = Path2D.of(to_xy(g["shape_pt_lon"].to_numpy(), g["shape_pt_lat"].to_numpy()))
        dense = path.at(np.arange(0, path.s[-1], STEP_M))
        if contains_xy(region, dense[:, 0], dense[:, 1]).any():
            paths[shape_id] = path
        if contains_xy(county, dense[:, 0], dense[:, 1]).any():
            enter.add(shape_id)
    near = trips.filter(pl.col("shape_id").is_in(list(paths)))
    hudson = near.filter(pl.col("shape_id").is_in(list(enter)))
    err(f"{hudson.height} trips on {hudson['route_id'].n_unique()} routes enter the county, on {len(enter)} shapes")

    weight = dict(hudson.group_by("shape_id").len().iter_rows())
    net = build_network({k: paths[k] for k in enter}, weight, region)
    beside = add_beside(net, paths, weight, cross_gates(net, paths)[1])
    err(f"Network: {len(net.xy)} lines ({beside} of them ramps or lanes beside others), {sum(len(x) for x in net.xy) * STEP_M / 1000:.0f} km (one way)")
    crossings, _ = cross_gates(net, paths)
    by_shape: dict[str, list[Pattern]] = defaultdict(list)
    for p in load_patterns(gtfs, near, paths):
        by_shape[p.shape_id].append(p)

    stop_names = dict(gtfs["stops"].select("stop_id", "stop_name").iter_rows())
    features = []
    unused = 0
    for xy, heading, line in zip(net.xy, net.heading, crossings):
        for a, b, g in split_runs(line):
            buses = measure(line[g], by_shape, spans(line, a, b))
            if not buses.height:
                unused += 1
                continue
            part = xy[a:min(b + 1, len(xy))]
            features.append({
                "type": "Feature",
                "id": len(features),
                "geometry": {"type": "LineString", "coordinates": to_lonlat(np.array(LineString(part).simplify(SIMPLIFY_M).coords))},
                "properties": {
                    **name_segment(line[g], (g - a) * STEP_M, (b - g) * STEP_M, by_shape, stop_names),
                    "dir": None,
                    "gate": to_lonlat(xy[g:g + 1])[0],
                    "bearing": round(float(np.degrees(np.arctan2(heading[g][0], heading[g][1])) % 360)),
                    "length_m": round((len(part) - 1) * STEP_M),
                    "in_county": bool(contains_xy(county, *xy[g])),
                    **summarize(buses),
                },
            })
    if unused:
        err(f"Dropped {unused} segments that no trip uses between its first and last stops")
    link_opposites(features)
    found = Streets.read(streets)
    err(named_from(name_streets(features, found)))

    info = gtfs["feed_info"].row(0, named=True)
    collection = {
        "type": "FeatureCollection",
        "metadata": {
            "source": "NJ TRANSIT static GTFS (bus, G2)",
            "feed_version": info["feed_version"],
            "feed_start": f"{min(listed)}",
            "feed_end": f"{max(listed)}",
            "service_day": f"{day}",
            "service_day_label": f"{day:%A, %B} {day.day}, {day.year}",
            "bus_trips_statewide": listed[day].trips,
            "bus_trips_in_county": hudson.height,
            "routes_in_county": hudson["route_id"].n_unique(),
            "periods": {k: {"label": label, "start": h0, "end": h1} for k, (label, h0, h1) in PERIODS.items()},
            "near_stop_m": NEAR_STOP_M,
            "tolerance_m": TOLERANCE_M,
            "same_m": SAME_M,
            "dominant_share": round(DOMINANT, 2),
            "frequent_min": FREQUENT_MIN,
            "sched_mph": "`{period}_sched_mph`: scheduled mph over each segment, from its first gate to its last: total distance over total scheduled time of the trips crossing it in the period, interpolated along each trip's shape between its stops' times (whole minutes)",
            "names": names_metadata(found),
        },
        "features": features,
    }
    out.write_text(json.dumps(collection, separators=(",", ":")) + "\n")
    err(f"Wrote {len(features)} segments ({out.stat().st_size / 1e6:.1f} MB) to {out}")


@cli.command()
@option('-c', '--combined', is_flag=True, help="Rank by all buses, including those that don't stop nearby")
@option('-n', '--num', default=10, help="Streets to list")
@option('-p', '--period', type=Choice(list(PERIODS)), default="am", help="Period to rank by")
@argument("geojson", default=DEFAULT_OUT, type=Path)
def top(
    combined: bool,
    num: int,
    period: str,
    geojson: Path,
) -> None:
    """List the busiest segment of each street and direction in the county."""
    suffix = "" if combined else "_s"
    best: dict[tuple, dict] = {}
    for f in json.loads(geojson.read_text())["features"]:
        p = f["properties"]
        key = p["street"] or "(no stops)", p["dir"]
        if p["in_county"] and p[f"{period}_n{suffix}"] > best.get(key, {}).get(f"{period}_n{suffix}", 0):
            best[key] = {**p, "id": f["id"]}
    print("id\tstreet\tdirection\tfrom\tto\tbuses/h\tstopping/h\teven headway\tscheduled headway\tmix\troutes")
    for p in sorted(best.values(), key=lambda p: -p[f"{period}_n{suffix}"])[:num]:
        routes = ", ".join(f"{r['route']} ({r[period + suffix]})" for r in sorted(p["routes"], key=lambda r: -r.get(period + suffix, 0)) if r.get(period + suffix))
        print(*(p[k] if p[k] is not None else "-" for k in ("id", "street", "dir", "from", "to", f"{period}_bph", f"{period}_bph_s", f"{period}_hw{suffix}", f"{period}_shw{suffix}", f"{period}_mix{suffix}")), routes, sep="\t")


@cli.command()
@option('-c', '--corridors', default=DEFAULT_OUT, type=Path, help="`build`'s output, which gets the riders added (in place, unless -o)")
@option('-d', '--date', "day", default=f"{RIDERS_DAY}", type=date.fromisoformat, help="Service day whose trips the counts are spread over (YYYY-MM-DD)")
@option('-g', '--gtfs', "gtfs_path", default=DEFAULT_RIDERS_GTFS, type=Path, help="Static GTFS zip in force when the counts were taken: its stop codes must match theirs")
@option('-o', '--out', type=Path, help="GeoJSON to write; default: the -c file")
@option('-r', '--ridership', default=DEFAULT_RIDERSHIP, type=Path, help="`ridership.py build`'s stop-level output")
def riders(
    corridors: Path,
    day: date,
    gtfs_path: Path,
    out: Path | None,
    ridership: Path,
) -> None:
    """Add weekday riders on board to each Jersey City segment, from the April 2025 ons and offs, and check that they add up.

    Each route's riders on board, stop to stop, are a running total of its ons minus offs. Prints one row per route and direction (TSV) with the checks."""
    counts, jc_codes = read_counts(ridership)
    collection = json.loads(corridors.read_text())
    gates = np.array([f["properties"]["gate"] for f in collection["features"]])
    bounds = (*(gates.min(axis=0) - 0.01), *(gates.max(axis=0) + 0.01))
    profiles, paths, shape_routes, holes = load_profiles(gtfs_path, day, counts, jc_codes, bounds)
    if holes:
        err(f"Stops between Jersey City stops that the counts don't list, taken as having no riders: {', '.join(holes)}")
    allocate(profiles, counts)

    rows = check_profiles(profiles)
    print(*rows[0], sep="\t")
    for r in rows:
        print(*r.values(), sep="\t")
    bad = [
        f"{r['route']} to {r['to']}: {why}"
        for r in rows
        for why in (
            f"{r['left_on']} riders still on board at its end, of {r['ons']} ons" if abs(r["left_on"]) > max(MAX_MISMATCH_SHARE * r["ons"], MAX_MISMATCH) else None,
            f"{-r['lowest']} riders below zero, of {r['ons']} ons" if -r["lowest"] > max(MAX_MISMATCH_SHARE * r["ons"], MAX_MISMATCH) else None,
        )
        if why
    ]
    if bad:
        raise ValueError("Counts don't add up:\n  " + "\n  ".join(bad))

    covered = segment_riders(collection["features"], profiles, paths, shape_routes)
    with ZipFile(gtfs_path) as z:
        version = max(i.date_time for i in z.infolist())
    collection["metadata"]["riders"] = {
        "source": "Jersey City Stop Activity, April 2025 pick (OPRA): average weekday ons and offs by route and stop",
        "schedule": f"NJ TRANSIT public bus GTFS, files dated {datetime(*version):%Y-%m-%d}",
        "service_day": f"{day}",
        "routes": sorted({r for r, _ in counts}, key=route_key),
        "uncounted_stops": holes,
        "units": "Average weekday riders on board, all day, summed over the counted routes. `riders_at_least`: some route passes through Jersey City, so its riders riding straight through are missing",
    }
    (out or corridors).write_text(json.dumps(collection, separators=(",", ":")) + "\n")
    err(f"Riders on {covered} segments; wrote {out or corridors}")


@cli.command("osm-fetch")
@option('-c', '--corridors', default=DEFAULT_OUT, type=Path, help="Segments whose streets to fetch")
@option('-o', '--out', default=DEFAULT_OSM_RAW, type=Path, help="Overpass JSON to write")
@option('-s', '--segment', "segments", multiple=True, type=int, help="Only this segment's streets (its `id`; repeatable), e.g. ones an earlier download didn't reach")
def osm_fetch(corridors: Path, out: Path, segments: tuple[int, ...]) -> None:
    """Download the streets around the segments from OpenStreetMap (Overpass API), for `osm-extract`."""
    features = json.loads(corridors.read_text())["features"]
    if segments:
        features = [f for f in features if f["id"] in segments]
        missing = set(segments) - {f["id"] for f in features}
        if missing:
            raise ValueError(f"No segments {sorted(missing)} in {corridors}")
    query = overpass_query(features)
    err(f"Asking Overpass for {query.count('way[')} boxes of streets")
    with urlopen(Request(OVERPASS, data=urlencode({"data": query}).encode(), headers=OVERPASS_HEADERS), timeout=900) as r:
        body = r.read()
    doc = json.loads(body)
    if "remark" in doc:
        raise ValueError(f"Overpass: {doc['remark']}")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(body)
    err(f"Wrote {sum(e['type'] == 'way' for e in doc['elements'])} ways ({len(body) / 1e6:.1f} MB), as of {doc['osm3s']['timestamp_osm_base']}, to {out}")


@cli.command("osm-extract")
@option('-c', '--corridors', default=DEFAULT_OUT, type=Path, help="Segments whose streets to keep")
@option('-i', '--input', "raws", default=[DEFAULT_OSM_RAW], multiple=True, type=Path, help="`osm-fetch`'s Overpass JSON (repeatable: the downloads are merged)")
@option('-o', '--out', default=DEFAULT_OSM, type=Path, help="GeoJSON to write")
def osm_extract(corridors: Path, raws: tuple[Path, ...], out: Path) -> None:
    """Keep the OpenStreetMap ways near the segments, with the tags that name them, for `names` and `build`."""
    doc = merge_overpass([json.loads(raw.read_text()) for raw in raws])
    collection = extract_streets(doc, json.loads(corridors.read_text())["features"])
    write_lines(out, collection)
    err(f"Wrote {len(collection['features'])} ways ({out.stat().st_size / 1e6:.1f} MB) to {out}")


@cli.command()
@option('-c', '--corridors', default=DEFAULT_OUT, type=Path, help="`build`'s output, whose segments get named (in place, unless -o)")
@option('-o', '--out', type=Path, help="GeoJSON to write; default: the -c file")
@option('-s', '--streets', default=DEFAULT_OSM, type=Path, help="`osm-extract`'s OpenStreetMap streets")
def names(corridors: Path, out: Path | None, streets: Path) -> None:
    """Name each segment after the OpenStreetMap street it runs along, as `build` does: after `osm-extract`, or for a file
    `build` wrote before it named them so."""
    collection = json.loads(corridors.read_text())
    found = Streets.read(streets)
    sources = name_streets(collection["features"], found)
    collection["metadata"]["names"] = names_metadata(found)
    (out or corridors).write_text(json.dumps(collection, separators=(",", ":")) + "\n")
    err(f"{named_from(sources)}; wrote {out or corridors}")


if __name__ == "__main__":
    cli()
