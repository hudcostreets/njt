#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["click", "numpy", "polars", "shapely"]
# ///
"""How fast buses really go on the frequency map's segments, from the archive's bus movement (`/api/tracks`).

Method:

1. For each weekday given, read every bus's movement from its hourly files (`../workers/lib/tracks.ts`): each trip's
   positions, about every 15 seconds, cleaned of GPS errors and simplified to within 10 m.
2. Put two gates across each directed segment of `corridors.geojson`, `END_M` in from each end and `GATE_M` to each
   side of the line, or halfway to another segment heading the same way (`PARALLEL_DEG`), such as an express lane
   beside a street, so that a bus on one isn't timed on the other. A bus passes the segment when it crosses the first gate and then the second, on the same trip,
   heading the segment's way (within `MAX_TURN_DEG`), on a route that runs on it, and without going much further
   than the segment between the two (`DETOUR`, `DETOUR_M`): a bus on a road beside the segment, or one that turns
   off and comes back, doesn't pass it.
3. A pass's speed is the distance between the gates over the time between the two crossings. Stops, lights and
   traffic all count: it's the speed a rider gets. A pass that includes the bus waiting at the start or end of its
   trip (at a terminal, say) doesn't count.
4. A segment's speed in a period is the total distance over the total time of every pass whose midpoint is in the
   period, so a slow pass counts for as long as it took. Segments with fewer than `MIN_RUNS` passes get none.
"""
import gzip
import json
import struct
import sys
from datetime import UTC, date, datetime, timedelta
from functools import cache, partial
from math import cos, radians
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

import numpy as np
import polars as pl
from click import Choice, argument, group, option
from shapely import STRtree, LineString, Point, get_parts, linestrings

err = partial(print, file=sys.stderr)

HERE = Path(__file__).resolve().parent
DEFAULT_CORRIDORS = HERE / "corridors.geojson"
CACHE = HERE.parent / "tmp/tracks"
API = "https://njt.hccs.dev/api/tracks"
ET = ZoneInfo("America/New_York")

# The archive starts 2026-12-19, so its first weekdays are the week before Christmas. Mon-Wed of that week, before
# the holidays begin; rebuild with ordinary weekdays (`-d`) once there are some.
DEFAULT_DAYS = ("2026-12-21", "2026-12-22", "2026-12-23")

# Same projection as `corridors.py`
LON0, LAT0 = -74.06, 40.74
M_PER_DEG_LAT = 111_045.0
M_PER_DEG_LON = 111_320.0 * cos(radians(LAT0))

GATE_M = 20.0         # a gate reaches this far to each side of the segment's line, …
PARALLEL_DEG = 45.0   # … or halfway to a segment it crosses that heads within this of the same way (a lane beside it), …
MIN_GATE_M = 4.0      # … but at least this far
END_M = 15.0          # gates sit this far in from each end of a segment, or a sixth of its length if that's shorter
MAX_TURN_DEG = 60.0   # a bus crossing a gate must head within this of the segment's direction
STILL_M = 30.0        # a bus within this of where its trip starts (or ends) is waiting there, not moving
WAIT_M, WAIT_S = 15.0, 240.0  # a bus that moves slower than this per this long, for at least this long, is laid over (or a pass is broken), not in traffic
DUPLICATE_S = 20.0    # an hour's file repeats the minutes either side of it: crossings this close are one crossing
MAX_PASS_S = 1800.0   # longer between gates than this, and it's not one pass
DETOUR, DETOUR_M = 1.5, 50.0  # a bus that goes further than this times the distance between gates, plus this, between them went another way
MAX_MPH = 65.0        # faster is an error
MIN_RUNS = 8          # fewer passes than this in a period, and the segment gets no speed for it
MPH = 2.236936        # per m/s

MAGIC = 0x54544A4E    # 'NJTT'
ORIGIN_LAT, ORIGIN_LON, SCALE = 40.0, -74.0, 1e5


def to_xy(lon: np.ndarray, lat: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    return (np.asarray(lon) - LON0) * M_PER_DEG_LON, (np.asarray(lat) - LAT0) * M_PER_DEG_LAT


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


def decode(data: bytes) -> tuple[list[list], np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """One hour's file → its tracks' `[vehicle, route, start, points]`, each point's track, and times, lons, lats"""
    if data[:2] == b"\x1f\x8b":
        data = gzip.decompress(data)
    magic, n = struct.unpack_from("<II", data)
    if magic != MAGIC:
        raise ValueError(f"Not a tracks file (magic {magic:#x})")
    header = json.loads(data[8:8 + n])
    counts = np.array([t[3] for t in header["tracks"]], np.int64)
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
    return header["tracks"], track, t, lon, lat


def utc_hours(day: date, first: int, last: int) -> list[datetime]:
    """UTC hours covering Eastern hours `first` to `last` (inclusive) of `day`"""
    return [datetime(day.year, day.month, day.day, h, tzinfo=ET).astimezone(ZoneInfo("UTC")) for h in range(first, last + 1)]


@cache
def revisions() -> dict[str, int]:
    """Each hour's builder revision (`/api/tracks`' `rev`), by `YYYY-MM-DD/HH`, so a rebuilt hour is fetched again"""
    with urlopen(Request(API, headers={"User-Agent": "njt-speeds"})) as r:
        hours = json.load(r)["hours"]
    return {f"{datetime.fromtimestamp(h['start'], UTC):%Y-%m-%d/%H}": h.get("rev", 1) for h in hours if "until" not in h}


def hour_path(hour: datetime) -> Path:
    rev = revisions().get(f"{hour:%Y-%m-%d/%H}", 1)
    return CACHE / f"{hour:%Y-%m-%d}" / f"{hour:%H}.r{rev}.bin"


def fetch_hour(hour: datetime) -> Path:
    """Download one hour's file to `tmp/tracks/`, once per revision of it"""
    path = hour_path(hour)
    if path.exists():
        return path
    url = f"{API}/{hour:%Y-%m-%d}/{hour:%H}?v=r{revisions().get(f'{hour:%Y-%m-%d/%H}', 1)}"
    try:
        with urlopen(Request(url, headers={"User-Agent": "njt-speeds"})) as r:
            data = r.read()
    except HTTPError as e:
        raise RuntimeError(f"{url}: HTTP {e.code}") from e
    path.parent.mkdir(parents=True, exist_ok=True)
    path.with_suffix(".tmp").write_bytes(data)
    path.with_suffix(".tmp").rename(path)
    err(f"Fetched {url} ({len(data) / 1e6:.1f} MB)")
    return path


def gates(features: list[dict]) -> pl.DataFrame:
    """Two gates across each segment: `in` near its start, `out` near its end. Each side of a gate stops halfway to
    the first segment it meets that heads the same way, as an express lane or ramp beside a street does"""
    lines = []
    for f in features:
        x, y = to_xy(*np.array(f["geometry"]["coordinates"]).T)
        lines.append(LineString(np.column_stack([x, y])))
    tree = STRtree(lines)
    parallel = cos(radians(PARALLEL_DEG))
    rows = []
    for i, line in enumerate(lines):
        length = line.length
        end = min(END_M, length / 6)
        for kind, d in (("in", end), ("out", length - end)):
            p, a, b = line.interpolate(d), line.interpolate(max(d - 3, 0)), line.interpolate(min(d + 3, length))
            ux, uy = b.x - a.x, b.y - a.y
            norm = np.hypot(ux, uy)
            ux, uy = ux / norm, uy / norm
            # To the right of the segment's direction
            nx, ny = uy, -ux
            right = left = GATE_M
            full = LineString([(p.x + nx * GATE_M, p.y + ny * GATE_M), (p.x - nx * GATE_M, p.y - ny * GATE_M)])
            for j in tree.query(full, predicate="intersects"):
                if j == i:
                    continue
                other = lines[j]
                for q in get_parts(full.intersection(other)):
                    for qx, qy in q.coords:
                        at = other.project(Point(qx, qy))
                        oa, ob = other.interpolate(max(at - 3, 0)), other.interpolate(min(at + 3, other.length))
                        vx, vy = ob.x - oa.x, ob.y - oa.y
                        vn = np.hypot(vx, vy)
                        if vn == 0 or (vx * ux + vy * uy) / vn < parallel:
                            continue
                        side = (qx - p.x) * nx + (qy - p.y) * ny
                        if side > 0:
                            right = min(right, max(MIN_GATE_M, side / 2))
                        else:
                            left = min(left, max(MIN_GATE_M, -side / 2))
            rows.append({
                "seg": i, "kind": kind, "between_m": length - 2 * end,
                "x1": p.x + nx * right, "y1": p.y + ny * right, "x2": p.x - nx * left, "y2": p.y - ny * left,
                "ux": ux, "uy": uy, "right_m": right, "left_m": left,
            })
    return pl.DataFrame(rows).with_row_index("gate")


def read_hour(path: Path, file: int, gate: pl.DataFrame, tree: STRtree, bounds: tuple[float, float, float, float]) -> tuple[pl.DataFrame, pl.DataFrame, pl.DataFrame]:
    """One hour's file (the `file`th read) → every crossing of a gate heading its segment's way (trip, gate, when,
    which track of which file, and how far along it); every long wait (trip, from, to); and every point (trip, when,
    where), to find where each trip starts and ends"""
    tracks, track, t, lon, lat = decode(path.read_bytes())
    x, y = to_xy(lon, lat)
    trip_ids = np.array([f"{v}|{r}|{st}" for v, r, st, _ in tracks], dtype=object)
    trip = trip_ids[track].astype(str)
    points = pl.DataFrame({"trip": trip, "t": t, "x": x, "y": y})
    # Pieces between a track's consecutive points; a new track starts after a gap or a GPS error
    i = np.flatnonzero(track[1:] == track[:-1])
    x1, y1, x2, y2 = x[i], y[i], x[i + 1], y[i + 1]
    # How far each point is along its track (from wherever: only differences within a track mean anything)
    along = np.zeros(len(t))
    along[i + 1] = np.hypot(x2 - x1, y2 - y1)
    along = np.cumsum(along)
    # Simplified to within 10 m, a bus standing still is one short piece, however long it stood, or one slow piece if
    # it stood and then crept on (as GPS that wanders while a bus waits does, once it's moved onto the bus's route)
    dt = t[i + 1] - t[i]
    long_wait = (dt >= WAIT_S) & (np.hypot(x2 - x1, y2 - y1) * WAIT_S < WAIT_M * dt)
    waits = pl.DataFrame({"trip": trip[i[long_wait]], "w0": t[i[long_wait]], "w1": t[i[long_wait] + 1]})
    minx, miny, maxx, maxy = bounds
    near = (np.maximum(x1, x2) >= minx) & (np.minimum(x1, x2) <= maxx) & (np.maximum(y1, y2) >= miny) & (np.minimum(y1, y2) <= maxy)
    i, x1, y1, x2, y2 = i[near], x1[near], y1[near], x2[near], y2[near]
    pieces = linestrings(np.stack([np.column_stack([x1, y1]), np.column_stack([x2, y2])], axis=1))
    piece, g = tree.query(pieces, predicate="intersects")
    gx1, gy1, gx2, gy2, ux, uy = (gate[c].to_numpy()[g] for c in ("x1", "y1", "x2", "y2", "ux", "uy"))
    rx, ry = x2[piece] - x1[piece], y2[piece] - y1[piece]
    qx, qy = gx2 - gx1, gy2 - gy1
    denom = rx * qy - ry * qx
    run = np.hypot(rx, ry)
    ok = (np.abs(denom) > 1e-9) & (run > 0)
    with np.errstate(divide="ignore", invalid="ignore"):
        s = ((gx1 - x1[piece]) * qy - (gy1 - y1[piece]) * qx) / denom
        heading = (rx * ux + ry * uy) / run
    ok &= (s >= 0) & (s <= 1) & (heading >= cos(radians(MAX_TURN_DEG)))
    at = i[piece[ok]]
    cross = pl.DataFrame({
        "trip": trip[at], "gate": g[ok].astype(np.uint32), "t": t[at] + s[ok] * (t[at + 1] - t[at]),
        "src": (file << 32) + track[at].astype(np.int64), "along": along[at] + s[ok] * run[ok],
    })
    return cross, waits, points


def still_ends(points: pl.DataFrame) -> pl.DataFrame:
    """For each trip, when it stops waiting where it starts (`left`), and when it starts waiting where it ends (`arrived`)"""
    points = points.unique(["trip", "t"]).sort(["trip", "t"])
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


def local_hour(tracks_dir: Path, hour: datetime) -> Path:
    """One hour's file in a local build (`pnpm tracks:local`), keyed as in R2"""
    path = tracks_dir / "derived/tracks/v1" / f"{hour:%Y-%m-%d}" / f"{hour:%H}.bin.gz"
    if not path.exists():
        raise FileNotFoundError(path)
    return path


def passes(days: list[date], gate: pl.DataFrame, routes: pl.DataFrame, first_hour: int, last_hour: int, tracks_dir: Path | None = None) -> pl.DataFrame:
    """Every pass of a segment (trip, seg, distance and times between its gates) on `days`; `routes`: the routes on
    each segment (seg, route)"""
    tree = STRtree(linestrings(np.stack([gate.select("x1", "y1").to_numpy(), gate.select("x2", "y2").to_numpy()], axis=1)))
    pad = GATE_M + 5
    bounds = (
        min(gate["x1"].min(), gate["x2"].min()) - pad, min(gate["y1"].min(), gate["y2"].min()) - pad,
        max(gate["x1"].max(), gate["x2"].max()) + pad, max(gate["y1"].max(), gate["y2"].max()) + pad,
    )
    found = []
    for day in days:
        paths = [local_hour(tracks_dir, h) if tracks_dir else fetch_hour(h) for h in utc_hours(day, first_hour, last_hour)]
        hours = [read_hour(p, file, gate, tree, bounds) for file, p in enumerate(paths)]
        cross = pl.concat([h[0] for h in hours])
        waits = pl.concat([h[1] for h in hours]).unique()
        ends = still_ends(pl.concat([h[2] for h in hours]))
        cross = (
            cross.sort(["trip", "gate", "t"])
            # The same crossing, seen in two hours' files
            .filter((pl.col("t") - pl.col("t").shift(1).over(["trip", "gate"])).fill_null(DUPLICATE_S + 1) > DUPLICATE_S)
            .join(gate.select("gate", "seg", "kind", "between_m"), on="gate")
            .sort(["trip", "seg", "t"])
            .with_columns(
                prev_kind=pl.col("kind").shift(1).over(["trip", "seg"]),
                prev_t=pl.col("t").shift(1).over(["trip", "seg"]),
                prev_src=pl.col("src").shift(1).over(["trip", "seg"]),
                prev_along=pl.col("along").shift(1).over(["trip", "seg"]),
            )
        )
        paired = (
            cross.filter((pl.col("kind") == "out") & (pl.col("prev_kind") == "in"))
            .with_columns(
                route=pl.col("trip").str.split("|").list.get(1),
                # How far the bus went between the gates, when both crossings are on one file's track
                went=pl.when(pl.col("src") == pl.col("prev_src")).then(pl.col("along") - pl.col("prev_along")),
            )
        )
        day_passes = (
            paired.join(routes, on=["seg", "route"], how="semi")
            .filter(pl.col("went").is_null() | (pl.col("went") <= DETOUR * pl.col("between_m") + DETOUR_M))
            .select("trip", "seg", "between_m", t_in="prev_t", t_out="t")
            .join(ends, on="trip", how="left")
            .with_columns(day=pl.lit(day))
            .with_row_index("pass")
        )
        astray = len(paired) - len(day_passes)
        n = len(day_passes)
        waited = (
            day_passes.select("pass", "trip", "t_in", "t_out").join(waits, on="trip")
            .filter((pl.col("w0") < pl.col("t_out")) & (pl.col("w1") > pl.col("t_in")))
            .select("pass").unique()
        )
        day_passes = day_passes.join(waited, on="pass", how="anti").drop("pass").filter(
            (pl.col("t_out") > pl.col("t_in")) & (pl.col("t_out") - pl.col("t_in") <= MAX_PASS_S)
            & (pl.col("left").is_null() | (pl.col("t_in") >= pl.col("left")))
            & (pl.col("arrived").is_null() | (pl.col("t_out") <= pl.col("arrived")))
            & (pl.col("between_m") / (pl.col("t_out") - pl.col("t_in")) * MPH <= MAX_MPH)
        )
        err(f"{day}: {len(day_passes):,} passes ({astray:,} dropped as off route or astray; {n - len(day_passes):,} for a long wait, waiting at an end of the trip, or too fast)")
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
    gate = gates(features)
    routes = pl.DataFrame(
        [{"seg": i, "route": r["route"]} for i, f in enumerate(features) for r in f["properties"]["routes"]],
        schema={"seg": pl.Int64, "route": pl.Utf8},
    )
    found = passes(day_list, gate, routes, first_hour, last_hour, tracks_dir).with_columns(hour=et_hour((pl.col("t_in") + pl.col("t_out")) / 2))
    if passes_out:
        found.write_parquet(passes_out)
    period = pl.lit(None, pl.Utf8)
    for pid, p in periods.items():
        period = pl.when((pl.col("hour") >= p["start"]) & (pl.col("hour") < p["end"])).then(pl.lit(pid)).otherwise(period)
    totals = (
        found.with_columns(period=period).filter(pl.col("period").is_not_null())
        .group_by("seg", "period")
        .agg(runs=pl.len(), m=pl.col("between_m").sum(), s=(pl.col("t_out") - pl.col("t_in")).sum())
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
        "units": "mph between two gates across each segment, near its ends: total distance over total time of every bus that passed in the period, stops and waits included. `{period}_runs`: how many passes",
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
