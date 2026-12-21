#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["click", "numpy", "polars", "pyyaml", "scipy", "shapely"]
# ///
"""DRAFT BRT lines (`lines.yml`) → `lines.geojson`: each line's street geometry, stations, and today's service along it.

For each line:

1. **Geometry:** each piece is the busiest stop pattern of a route and direction on the typical weekday that
   `../corridors/corridors.geojson` measures, cut along its schedule shape between two of its stops. Pieces are joined
   in order.
2. **Buses today:** the corridor segments that run along the line (most of their length within `ALONG_M`, heading the
   same way or the opposite), and their stopping buses an hour, weighted by length, each direction separately.
3. **Routes along it:** for each route on those segments, the share of the line's length it runs.
4. **Riders:** Jersey City stops (April 2025, weekday ons + offs) within `NEAR_M` of the line, counting only the routes
   that run along at least `MAIN_SHARE` of it, so that a hub like Journal Square counts only the riders of this line's
   routes. Other towns have no stop counts.
5. **Stations:** stops of the line's main routes within `NEAR_M`, merged when `SAME_PLACE_M` apart along the line (the
   two sides of a street). From each end, the next station is the busiest place `SPACING_M` along: most riders where
   counted, else most buses stopping.
"""
import json
import re
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import date
from functools import partial
from pathlib import Path

import numpy as np
import polars as pl
import yaml
from click import argument, group, option
from shapely import LineString, Point, distance, line_locate_point, points
from shapely.geometry import shape

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "corridors"))
from corridors import (  # noqa: E402
    DEFAULT_GTFS, Path2D, bus_trips, match_stops, read_gtfs, services_on, to_lonlat, to_xy,
)

err = partial(print, file=sys.stderr)

DEFAULT_LINES = HERE / "lines.yml"
DEFAULT_OUT = HERE / "lines.geojson"
CORRIDORS = HERE.parent / "corridors/corridors.geojson"
STOPS = HERE.parent / "ridership/stops.geojson"
RIDERS_SOURCE = "jc-2025-04"

M_PER_MI = 1609.344
ALONG_M = 15.0          # a corridor segment runs along the line if it stays this close …
ALONG_SHARE = 0.8       # … for this share of its length
ALIGNED_COS = 0.7       # … heading within ~45° of the line (either way)
NEAR_M = 35.0           # stops this close to the line are on it
SAME_PLACE_M = 90.0     # stops this close along the line are one station
SPACING_M = (0.4 * M_PER_MI, 0.6 * M_PER_MI)
MAIN_SHARE = 0.25       # a route is one of a line's own if it runs this share of its length …
MAIN_MIN_BPH = 1.0      # … and at least this many buses an hour, midday
LISTED_SHARE = 0.1      # routes running less of it aren't listed
MAX_JOIN_GAP_M = 150.0  # pieces must start this close to where the last one ended
PROFILE_STEP_M = M_PER_MI / 4


def title(s: str) -> str:
    """"BERGENLINE AVE AT 32ND ST" → "Bergenline Ave at 32nd St", as the site's `titleCase`"""
    small, abbreviations = {"at", "of", "the", "and"}, {"jfk", "mlk", "nj", "ny", "hblr"}
    words = s.lower().split()
    return " ".join(
        w.upper() if w in abbreviations
        else w if i > 0 and w in small or re.fullmatch(r"\d+(st|nd|rd|th)", w)
        else re.sub(r"^\(?.", lambda m: m.group(0).upper(), w)
        for i, w in enumerate(words)
    )


# Stop names shortened for station labels
PLACES = {
    "Journal Square Transportation Center": "Journal Square",
    "Belmont Avenue": "Belmont Ave",
}


def ordinal(n: int) -> str:
    return f"{n}{'th' if 10 <= n % 100 <= 20 else {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th')}"


def place(stop_name: str) -> str:
    """A stop's cross street, or its own name: "JFK BLVD AT SIP AVE" → "Sip Ave" """
    name = re.sub(r"\s*\(.*$", "", stop_name)
    parts = re.split(r" AT | BTW ", name, maxsplit=1)
    name = parts[1] if len(parts) == 2 else re.sub(r" LANE \d+$", "", name)
    name = title(re.sub(r"\s+\d+'\s*[NSEW].*$", "", name).strip())
    # The schedule has "51TH ST"
    name = re.sub(r"\b(\d+)(st|nd|rd|th)\b", lambda m: ordinal(int(m.group(1))), name)
    name = re.sub(r"\bMc([a-z])", lambda m: f"Mc{m.group(1).upper()}", name)
    return PLACES.get(name, name)


@dataclass
class Piece:
    route: str
    direction: str
    shape_id: str
    trips: int
    xy: np.ndarray
    stops: list[str]


def busiest_pattern(
    gtfs: dict[str, pl.DataFrame],
    trips: pl.DataFrame,
    shapes: dict[str, Path2D],
    stop_xy: dict[str, np.ndarray],
    spec: dict,
) -> Piece:
    route, direction = str(spec["route"]), str(spec["direction"])
    mine = trips.filter((pl.col("route_id") == route) & (pl.col("direction_id") == direction))
    if not mine.height:
        raise ValueError(f"No trips for route {route} direction {direction}")
    seqs = (
        gtfs["stop_times"].join(mine.select("trip_id", "shape_id"), on="trip_id")
        .with_columns(pl.col("stop_sequence").cast(pl.Int32))
        .sort("trip_id", "stop_sequence")
        .group_by("trip_id", maintain_order=True).agg("stop_id", pl.first("shape_id"))
    )
    counts = Counter((shape_id, tuple(stop_ids)) for _, stop_ids, shape_id in seqs.iter_rows())
    (shape_id, stop_ids), n = max(counts.items(), key=lambda kv: (kv[1], kv[0]))
    path = shapes[shape_id]
    stop_s, off = match_stops(path, np.array([stop_xy[s] for s in stop_ids]))
    if off.max() > 60:
        err(f"route {route}: a stop is {off.max():.0f}m from its shape")
    i = stop_ids.index(str(spec["from"])) if "from" in spec else 0
    j = stop_ids.index(str(spec["to"])) if "to" in spec else len(stop_ids) - 1
    if j <= i:
        raise ValueError(f"route {route}: `to` must come after `from`")
    a, b = stop_s[i], stop_s[j]
    inside = (path.s > a) & (path.s < b)
    xy = np.vstack([path.at(np.array([a])), path.xy[inside], path.at(np.array([b]))])
    return Piece(route, direction, shape_id, n, xy, list(stop_ids[i:j + 1]))


def joined(pieces: list[Piece], line_id: str) -> np.ndarray:
    xy = pieces[0].xy
    for p in pieces[1:]:
        gap = float(np.hypot(*(p.xy[0] - xy[-1])))
        if gap > MAX_JOIN_GAP_M:
            raise ValueError(f"{line_id}: route {p.route} starts {gap:.0f}m from where the last piece ended")
        xy = np.vstack([xy, p.xy])
    keep = np.concatenate([[True], np.hypot(*np.diff(xy, axis=0).T) > 0.01])
    return xy[keep]


def weighted_quantile(values: np.ndarray, weights: np.ndarray, q: float) -> float:
    order = np.argsort(values)
    cum = np.cumsum(weights[order])
    return float(values[order][np.searchsorted(cum, q * cum[-1])])


@dataclass
class Along:
    """A corridor segment running along a line"""
    feature: dict
    sign: int       # +1 the line's way, -1 the opposite
    at: float       # median position along the line
    lo: float       # the stretch of the line it covers
    hi: float


def along(line: LineString, path: Path2D, corridors: list[dict]) -> list[Along]:
    """Corridor segments running along `line`"""
    out = []
    for f in corridors:
        seg = to_xy(*np.array(f["geometry"]["coordinates"]).T)
        sp = Path2D.of(seg)
        if sp.s[-1] < 1:
            continue
        s = np.linspace(0, sp.s[-1], max(3, int(sp.s[-1] / 10) + 1))
        pts = sp.at(s)
        close = distance(points(pts), line) <= ALONG_M
        if close.mean() < ALONG_SHARE:
            continue
        at = line_locate_point(line, points(pts[close]))
        cos = (sp.heading(s[close]) * path.heading(at)).sum(axis=1)
        if abs(cos.mean()) < ALIGNED_COS:
            continue
        out.append(Along(f, 1 if cos.mean() > 0 else -1, float(np.median(at)), float(at.min()), float(at.max())))
    return out


def service(matched: list[Along], length: float) -> dict:
    """Stopping buses an hour along the line, by period and direction, length-weighted. Stretches where buses never stop
    (a viaduct, a highway ramp) are left out, so they don't read as gaps in service; `coverage` is the share left."""
    out = {}
    for sign, name in ((1, "fwd"), (-1, "back")):
        segs = [
            m.feature["properties"] for m in matched
            if m.sign == sign and any(m.feature["properties"][f"{k}_bph_s"] for k in ("am", "md", "pm", "ev"))
        ]
        if not segs:
            out[name] = None
            continue
        w = np.array([p["length_m"] for p in segs])
        stats = {"coverage": round(float(w.sum() / length), 2)}
        for period in ("am", "md", "pm", "ev"):
            v = np.array([p[f"{period}_bph_s"] or 0.0 for p in segs])
            stats[period] = {
                "avg": round(float((v * w).sum() / w.sum()), 1),
                "p10": round(weighted_quantile(v, w, 0.1), 1),
                "p90": round(weighted_quantile(v, w, 0.9), 1),
                "max": round(float(v.max()), 1),
            }
        out[name] = stats
    return out


def routes_along(matched: list[Along], length: float, names: dict[str, str], md_hours: float) -> list[dict]:
    """Each route's share of the line's length (averaged over the two directions), and its midday buses an hour"""
    run = defaultdict(lambda: {1: 0.0, -1: 0.0})
    md = defaultdict(list)
    for m in matched:
        p, d = m.feature["properties"], m.sign
        for r in p["routes"]:
            stopping = sum(r.get(f"{k}_s", 0) or 0 for k in ("am", "md", "pm", "ev"))
            if stopping:
                run[r["route"]][d] += p["length_m"]
                md[r["route"]].append((r.get("md_s", 0) or 0) / md_hours)
    rows = []
    for route, by_dir in run.items():
        share = (by_dir[1] + by_dir[-1]) / 2 / length
        if share >= LISTED_SHARE:
            rows.append({"route": route, "name": names.get(route, ""), "share": round(share, 2), "md_bph": round(float(np.median(md[route])), 1)})
    return sorted(rows, key=lambda r: (-r["share"], r["route"]))


def profile(matched: list[Along], length: float, step_m: float = PROFILE_STEP_M) -> list[dict]:
    """Midday stopping buses an hour in each `step_m` of the line, each direction (weighted by how much of the step each
    segment covers; null: none does)"""
    acc = defaultdict(lambda: {1: [0.0, 0.0], -1: [0.0, 0.0]})
    for m in matched:
        bph = m.feature["properties"]["md_bph_s"] or 0
        for i in range(int(m.lo // step_m), int(m.hi // step_m) + 1):
            w = min(m.hi, (i + 1) * step_m) - max(m.lo, i * step_m)
            if w > 0:
                a = acc[i][m.sign]
                a[0] += bph * w
                a[1] += w
    return [
        {d_name: (round(acc[i][d][0] / acc[i][d][1], 1) if acc[i][d][1] else None) for d, d_name in ((1, "fwd"), (-1, "back"))}
        for i in range(int(length // step_m) + 1)
    ]


def street_summary(name: str, rider_street: str, corridors: list[dict], riders: dict[str, dict]) -> dict:
    """A street's midday stopping buses an hour (length-weighted, both directions) and Jersey City riders, for `also`"""
    segs = [f["properties"] for f in corridors if f["properties"]["street"] == name]
    if not segs:
        raise ValueError(f"No corridor segments on {name!r}")
    w = np.array([p["length_m"] for p in segs])
    v = np.array([p["md_bph_s"] or 0.0 for p in segs])
    jc = [r["wk"] for r in riders.values() if r["street"] == rider_street]
    return {
        "md_bph": round(float((v * w).sum() / w.sum()), 1),
        "md_bph_max": round(float(v.max()), 1),
        "length_m": round(float(w.sum() / 2)),
        # null: no Jersey City stops on it, so no counts
        "jc_riders_wk": sum(jc) if jc else None,
    }


def streets_along(matched: list[Along], min_m: float = 250.0) -> list[str]:
    """Street names in order along the line, skipping short stretches"""
    runs: list[list] = []
    for m in sorted((m for m in matched if m.sign == 1), key=lambda m: m.at):
        f = m.feature
        street = f["properties"]["street"]
        if not street:
            continue
        if runs and runs[-1][0] == street:
            runs[-1][1] += f["properties"]["length_m"]
        else:
            runs.append([street, f["properties"]["length_m"]])
    out = []
    for street, m in runs:
        if m >= min_m and (not out or out[-1] != street):
            out.append(street)
    return out


@dataclass
class Place:
    s: float
    names: Counter
    stop_codes: list[str]
    riders: int | None   # all routes' weekday ons + offs, where counted
    buses: int           # buses stopping a day, on the line's main routes
    all_buses: int       # … on every route: a transfer point stands out


def places_along(
    line: LineString,
    main: set[str],
    stop_rows: dict[str, dict],
    served: dict[str, Counter],
    riders: dict[str, dict],
) -> list[Place]:
    cands = []
    for code, routes in served.items():
        if not routes.keys() & main:
            continue
        pt = Point(stop_rows[code]["xy"])
        if line.distance(pt) > NEAR_M:
            continue
        r = riders.get(code)
        cands.append((line.project(pt), code, r["wk"] if r else None, sum(n for rt, n in routes.items() if rt in main), sum(routes.values())))
    cands.sort()
    places: list[Place] = []
    for s, code, wk, buses, all_buses in cands:
        name = place(stop_rows[code]["name"])
        if places and s - places[-1].s <= SAME_PLACE_M:
            p = places[-1]
            p.stop_codes.append(code)
            p.names[name] += 1
            p.riders = None if wk is None and p.riders is None else (p.riders or 0) + (wk or 0)
            p.buses += buses
            p.all_buses += all_buses
        else:
            places.append(Place(s, Counter({name: 1}), [code], wk, buses, all_buses))
    return places


def stations(places: list[Place], length: float) -> list[Place]:
    """Ends, then the busiest place in each window `SPACING_M` past the last station"""
    if not places:
        return []
    lo, hi = SPACING_M
    rank = lambda p: (p.riders is not None, p.riders or 0, p.all_buses)
    first = max((p for p in places if p.s <= places[0].s + SAME_PLACE_M * 2), key=rank)
    last = max((p for p in places if p.s >= places[-1].s - SAME_PLACE_M * 2), key=rank)
    chosen = [first]
    while True:
        s0 = chosen[-1].s
        if last.s - s0 < hi:
            break
        window = [p for p in places if s0 + lo <= p.s <= s0 + hi]
        if not window:
            later = [p for p in places if p.s > s0 + lo and p.s < last.s - lo / 2]
            if not later:
                break
            window = [later[0]]
        chosen.append(max(window, key=rank))
    if last is chosen[-1]:
        return chosen
    # Too close to the end: the end station replaces the last one picked
    if len(chosen) > 1 and last.s - chosen[-1].s < lo:
        chosen[-1] = last
    else:
        chosen.append(last)
    return chosen


@group()
def cli() -> None:
    """DRAFT BRT lines, for discussion"""


@cli.command()
@option('-g', '--gtfs', "gtfs_path", default=DEFAULT_GTFS, type=Path, help="Static GTFS zip (G2; the one `corridors.geojson` was built from)")
@option('-l', '--lines', "lines_path", default=DEFAULT_LINES, type=Path, help="Line definitions")
@option('-o', '--out', default=DEFAULT_OUT, type=Path, help="GeoJSON to write")
def build(gtfs_path: Path, lines_path: Path, out: Path) -> None:
    """Build `lines.geojson` from `lines.yml`"""
    spec_file = yaml.safe_load(lines_path.read_text())
    defs = spec_file["lines"]
    corridors = json.loads(CORRIDORS.read_text())
    meta = corridors["metadata"]
    gtfs = read_gtfs(gtfs_path, "routes", "trips", "calendar", "calendar_dates", "feed_info", "stops", "stop_times", "shapes")
    version = gtfs["feed_info"]["feed_version"][0]
    if version != meta["feed_version"]:
        raise ValueError(f"GTFS is {version}, but corridors.geojson was built from {meta['feed_version']}")
    day = date.fromisoformat(meta["service_day"])
    on = services_on(gtfs["calendar"], gtfs["calendar_dates"], day)
    trips = bus_trips(gtfs).filter(pl.col("service_id").is_in(list(on)))
    err(f"{trips.height} bus trips on {day}")

    stops = gtfs["stops"].with_columns(pl.col("stop_lat", "stop_lon").cast(pl.Float64))
    xy = to_xy(stops["stop_lon"], stops["stop_lat"])
    stop_xy = dict(zip(stops["stop_id"], xy))
    stop_rows = {sid: {"name": name, "xy": p} for sid, name, p in zip(stops["stop_id"], stops["stop_name"], xy)}
    served: dict[str, Counter] = defaultdict(Counter)
    for stop_id, route in gtfs["stop_times"].join(trips.select("trip_id", "route_id"), on="trip_id").select("stop_id", "route_id").iter_rows():
        served[stop_id][route] += 1

    shape_ids = set(trips["shape_id"])
    sh = (
        gtfs["shapes"].filter(pl.col("shape_id").is_in(list(shape_ids)))
        .with_columns(pl.col("shape_pt_lat", "shape_pt_lon").cast(pl.Float64), pl.col("shape_pt_sequence").cast(pl.Int32))
        .sort("shape_id", "shape_pt_sequence")
        .group_by("shape_id", maintain_order=True).agg("shape_pt_lon", "shape_pt_lat")
    )
    shapes = {sid: Path2D.of(to_xy(np.array(lon), np.array(lat))) for sid, lon, lat in sh.iter_rows()}
    names = dict(zip(gtfs["routes"]["route_id"], gtfs["routes"]["route_long_name"]))

    county = [f for f in corridors["features"] if f["properties"]["in_county"]]
    riders = {
        f["properties"]["stop_code"]: f["properties"]
        for f in json.loads(STOPS.read_text())["features"]
        if f["properties"]["source"] == RIDERS_SOURCE and f["properties"]["wk"]
    }
    rider_xy = {code: to_xy(*np.array([shape(f["geometry"]).coords[0]]).T)[0] for code, f in (
        (f["properties"]["stop_code"], f) for f in json.loads(STOPS.read_text())["features"] if f["properties"]["source"] == RIDERS_SOURCE
    )}

    features = []
    for spec in defs:
        pieces = [busiest_pattern(gtfs, trips, shapes, stop_xy, p) for p in spec["pieces"]]
        xy_line = joined(pieces, spec["id"])
        line = LineString(xy_line)
        path = Path2D.of(xy_line)
        length = float(path.s[-1])
        matched = along(line, path, county)
        md = meta["periods"]["md"]
        routes = routes_along(matched, length, names, md["end"] - md["start"])
        main = {r["route"] for r in routes if r["share"] >= MAIN_SHARE and r["md_bph"] >= MAIN_MIN_BPH} | {p.route for p in pieces}

        # Riders of the main routes at Jersey City stops on the line
        on_line = [c for c, p in rider_xy.items() if c in riders and line.distance(Point(p)) <= NEAR_M]
        line_riders = sum(
            sum(sum(r["wk"]) for r in riders[c]["routes"] if r["route"] in main and r.get("wk"))
            for c in on_line
        )
        all_riders = sum(riders[c]["wk"] for c in on_line)
        jc_at = [line.project(Point(rider_xy[c])) for c in on_line]
        jc_m = max(jc_at) - min(jc_at) if jc_at else 0.0

        places = places_along(line, main, stop_rows, served, riders)
        chosen = stations(places, length)
        gaps = np.diff([p.s for p in chosen])
        err(
            f"{spec['id']}: {length / M_PER_MI:.1f} mi, {len(matched)} segments, {len(chosen)} stations "
            f"(gaps {gaps.min() / M_PER_MI:.2f}-{gaps.max() / M_PER_MI:.2f} mi), riders {line_riders} of {all_riders} "
            f"at {len(on_line)} JC stops; main routes {sorted(main)}"
        )
        props = {
            "kind": "line",
            "id": spec["id"],
            "name": spec["name"],
            "color": spec["color"],
            "why": " ".join(spec["why"].split()),
            "pieces": [{"route": p.route, "direction": int(p.direction), "shape_id": p.shape_id, "trips": p.trips} for p in pieces],
            "from": spec.get("from") or place(stop_rows[pieces[0].stops[0]]["name"]),
            "to": spec.get("to") or place(stop_rows[pieces[-1].stops[-1]]["name"]),
            "streets": streets_along(matched),
            "length_m": round(length),
            "service": service(matched, length),
            "routes": routes,
            "main_routes": sorted(main, key=lambda r: (len(r), r)),
            "riders": {"wk": line_riders, "all_routes_wk": all_riders, "stops": len(on_line), "jc_m": round(jc_m)},
            "stations": len(chosen),
            "profile": profile(matched, length),
        }
        features.append({"type": "Feature", "properties": props, "geometry": {"type": "LineString", "coordinates": to_lonlat(xy_line)}})
        for i, p in enumerate(chosen):
            pt = path.at(np.array([p.s]))
            features.append({
                "type": "Feature",
                "properties": {
                    "kind": "station",
                    "line": spec["id"],
                    "index": i,
                    "name": p.names.most_common(1)[0][0],
                    "stop_codes": p.stop_codes,
                    "riders": p.riders,
                    "buses": p.buses,
                    "all_buses": p.all_buses,
                    "at_m": round(p.s),
                },
                "geometry": {"type": "Point", "coordinates": to_lonlat(pt)[0]},
            })

    fc = {
        "type": "FeatureCollection",
        "metadata": {
            "draft": True,
            "feed_version": version,
            "service_day": meta["service_day"],
            "service_day_label": meta["service_day_label"],
            "periods": meta["periods"],
            "riders_source": "NJ TRANSIT stop activity, Jersey City, April 2025: average weekday ons + offs",
            "near_m": NEAR_M,
            "spacing_mi": [0.4, 0.6],
            "main_share": MAIN_SHARE,
            "profile_step_m": round(PROFILE_STEP_M, 1),
            "also": [
                {"street": a["street"], "note": " ".join(a["note"].split()), **street_summary(a["street"], a.get("riders_street", a["street"].upper()), county, riders)}
                for a in spec_file.get("also", [])
            ],
        },
        "features": features,
    }
    out.write_text(json.dumps(fc, separators=(",", ":")) + "\n")
    err(f"Wrote {out}: {len(defs)} lines, {sum(1 for f in features if f['properties']['kind'] == 'station')} stations")


if __name__ == "__main__":
    cli()
