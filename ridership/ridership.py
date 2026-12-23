#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["click", "openpyxl", "shapely"]
# ///
"""NJ TRANSIT bus ridership by stop and by route, from files released under OPRA (see README.md).

`fetch` downloads the source files, `build` writes `stops.geojson` and `routes.json` (and their CSV copies, as `csv` does), `top` ranks stops or streets. `build` needs `pdftotext` (poppler) on `$PATH`.
"""
import csv
import json
import re
import sys
from calendar import monthrange
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime
from functools import partial
from hashlib import sha256
from io import TextIOWrapper
from pathlib import Path
from subprocess import run
from urllib.request import Request, urlopen
from zipfile import ZipFile

from click import Choice, group, option
from openpyxl import load_workbook
from shapely.geometry import Point, shape

err = partial(print, file=sys.stderr)

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
DEFAULT_SRC = ROOT / "tmp/ridership/src"
DEFAULT_G2 = ROOT / "tmp/gtfs/g2/bus_g2.zip"
DEFAULT_PUBLIC = ROOT / "tmp/gtfs/bus_data.zip"
DEFAULT_BOUNDARY = ROOT / "corridors/hudson.geojson"
STOPS_OUT = HERE / "stops.geojson"
ROUTES_OUT = HERE / "routes.json"
STOPS_CSV = HERE / "stops.csv"
ROUTES_CSV = HERE / "routes.csv"

# Local name → (Google Drive file id, sha256)
FILES = {
    "jc-stop-activity-2025-04.xlsx": ("1jFxbqnsvhPd6A4BIL_3oHuQw0LLXT0NJ", "8da220a2cc92e2669c6f63ef3efa9d1531486a7c3c1c4f9b6932fbca103ec53f"),
    "njt-bus-ridership-2018-2023.xlsx": ("1pzzqymiCp-RIF2apUoC384xxYqUuFTg3", "f141eae18c2cc9e3efbfa242bc9163a4835babf2097c5cf12988dc50adf29eea"),
    "route-stop-2019-04-saturday.pdf": ("1HGZrcGcdWvOZNbcEHQwiwYVVlf6eLkxb", "95d654a042640c12a99389abea2a677ed77e94b612fa21e0f7ceaa5475f21ad6"),
    "route-stop-2019-04-sunday.pdf": ("1pKuJHuLriA7qj8nkxTV9nQ1d7A8eDaN0", "ae1a92a4069d10213c339a7a329baa1b04ffa950e5eb94da5f26089bef33df41"),
    "route-stop-2019-04-weekday.pdf": ("1QtKjIGsc1MaywDhORMZx_2Qn7DBiCNY3", "44f67aa9e208ca118afa3da3677585415c9ffc7b85caaa7a1f2935b1eced5678"),
}

# The public bus schedule in force when the Jersey City counts were taken, as the Wayback Machine saved it. `corridors.py riders` spreads the counts over its trips: local name (under `tmp/gtfs/`) → (URL, sha256)
SCHEDULES = {
    "bus_data-2025-04-06.zip": ("https://web.archive.org/web/20250406120428id_/https://content.njtransit.com/sites/default/files/developers-resources/bus_data.zip", "0c12d0ced28bc1066cc272e1c0af8aec6fd007c1be6607cf7ab564a8c2c5fb53"),
}

DAYS = {"wk": "weekday", "sat": "saturday", "sun": "sunday"}
JC, RT = "jc-2025-04", "rt-2019-04"
SOURCES = {
    JC: "Jersey City Stop Activity, April 2025 pick: 24 bus routes, at their Jersey City stops only",
    RT: "Ridership by Route and Stop, April 2019: 12 Newark-area routes, end to end. Only route 1 has stops in Hudson County",
}

# Each printed 2019 figure is a whole number, so a column of n of them can drift from its printed total. This bound is ~4σ.
ROUNDING_SIGMAS = 4.0

MONTHS = [date(2000, m, 1).strftime("%b") for m in range(1, 13)]
YEARS = range(2018, 2024)
# Left out: the source lists these averages against the wrong routes (its own monthly totals contradict them).
SCRAMBLED = {(2018, 10)}
SUSPECT = {
    "2019-11": "Averages run ~11% below the workbook's own monthly totals, on nearly every route",
    "2020-03": "Averages don't match the monthly totals (service and ridership collapsed mid-month)",
}


@dataclass
class Stop:
    """One stop, as one source reports it."""
    source: str
    code: str
    name: str
    town: str | None = None
    street: str | None = None
    at: str | None = None
    heading: str | None = None
    # route → day type → [ons, offs]
    routes: dict[str, dict[str, list[int]]] = field(default_factory=lambda: defaultdict(dict))

    def add(self, route: str, day: str, on: int, off: int) -> None:
        cell = self.routes[route].setdefault(day, [0, 0])
        cell[0] += on
        cell[1] += off

    def total(self, day: str) -> tuple[int, int] | None:
        """Ons and offs over all routes, or `None` if the source has no figures for that day type."""
        cells = [r[day] for r in self.routes.values() if day in r]
        return (sum(c[0] for c in cells), sum(c[1] for c in cells)) if cells else None


def whole(v: float) -> int:
    if v != int(v):
        raise ValueError(f"Expected a whole number: {v}")
    return int(v)


def read_jc(path: Path) -> tuple[dict[str, Stop], list[str]]:
    """Stops in the 2025 workbook, and the codes of those listed without any ridership."""
    header, *rows = load_workbook(path, data_only=True).active.iter_rows(max_col=16, values_only=True)
    expected = ("County", "Town", "On Street", "Direction", "At Street", "Stop Num", "Route", "Wk On", "Wk Off", "Wk Total", "Sat On", "Sat Off", "Sat Total", "Sun On", "Sun Off", "Sun Total")
    if header != expected:
        raise ValueError(f"Unexpected columns: {header}")
    stops: dict[str, Stop] = {}
    empty = []
    for _, town, street, heading, at, num, route, *figures in rows:
        code = num.rstrip("#")  # 20 stop numbers end in "#", which the file doesn't explain
        if route is None:
            if any(f is not None for f in figures):
                raise ValueError(f"Stop {num} has ridership but no route")
            empty.append(code)
            continue
        stop = stops.setdefault(code, Stop(JC, code, f"{street} AT {at}", town.title(), street, at, heading))
        for i, day in enumerate(DAYS):
            on, off, total = figures[3 * i:3 * i + 3]
            if total is None:
                continue
            if on + off != total:
                raise ValueError(f"Stop {num}, route {route}, {day}: {on} + {off} != {total}")
            stop.add(str(whole(route)), day, whole(on), whole(off))
    return stops, [c for c in empty if c not in stops]


def count(s: str) -> int:
    return 0 if s == "." else int(s.replace(",", ""))


ROW_2019 = re.compile(r"^\s*\d+\s+(.*?)\s+([NSEWX])\s+(\d{3,6})\s+(?:[\d,]+|\.)\s+([\d,]+|\.)\s+([\d,]+|\.)\s")
TOTAL_2019 = re.compile(r"^All Stops\s+Total\s+([\d,]+|\.)\s+([\d,]+|\.)\s")
FURNITURE_2019 = re.compile(r"\s*(New Jersey Transit|Ridership by Route|Average \w+ Boardings|Ramp Event|All Day|Stop  |Sort Stop|Average  |Maximum  |11-Oct-19|This information is the property)")


def read_2019(src: Path) -> tuple[dict[str, Stop], list[dict]]:
    """Stops in the three 2019 PDFs, and each route + direction's extracted vs. printed totals."""
    stops: dict[str, Stop] = {}
    checks = []
    for day, name in DAYS.items():
        pdf = src / f"route-stop-2019-04-{name}.pdf"
        text = run(["pdftotext", "-layout", str(pdf), "-"], check=True, capture_output=True, text=True).stdout
        table, rows = None, []
        for page in text.split("\f"):
            if not page.strip():
                continue
            lines = page.split("\n")
            if f"Average {name.title()} Boardings" not in lines[2]:
                raise ValueError(f"{pdf.name}: not a {name} page: {lines[2]}")
            key = re.search(r"(\S+): ", lines[1])[1], re.search(r"(inbound|outbound) - ", lines[2], re.I)[1].lower()
            if rows and key != table:
                raise ValueError(f"{pdf.name}: {table} ended without a total")
            table = key
            for line in lines[3:]:
                if m := ROW_2019.match(line):
                    stop_name, heading, code, on, off = m.groups()
                    rows.append((code, count(on), count(off)))
                    if heading == "X":  # timing points and loops, not stops
                        if count(on) or count(off):
                            raise ValueError(f"{pdf.name}: riders at non-stop {code}")
                        continue
                    stops.setdefault(code, Stop(RT, code, stop_name, heading=heading)).add(key[0], day, count(on), count(off))
                elif m := TOTAL_2019.match(line):
                    got = [sum(r[i] for r in rows) for i in (1, 2)]
                    want = [count(m[1]), count(m[2])]
                    limit = ROUNDING_SIGMAS * (len(rows) / 12) ** 0.5
                    if any(abs(g - w) > limit for g, w in zip(got, want)):
                        raise ValueError(f"{pdf.name}: {key}: extracted {got}, printed {want}")
                    checks.append(dict(day=day, route=key[0], direction=key[1], rows=len(rows), extracted=got, printed=want))
                    rows = []
                elif line.strip() and not FURNITURE_2019.match(line):
                    raise ValueError(f"{pdf.name}: unrecognized line: {line}")
        if rows:
            raise ValueError(f"{pdf.name}: {table} ended without a total")
    return stops, checks


def read_gtfs_stops(path: Path) -> dict[str, dict[str, str]]:
    with ZipFile(path) as z, z.open("stops.txt") as f:
        return {r["stop_code"]: r for r in csv.DictReader(TextIOWrapper(f, "utf-8-sig"))}


def read_routes(path: Path) -> tuple[dict[str, dict], dict[str, int]]:
    """Average riders per day by route, day type, year and month; plus how often the averages agree with the monthly totals."""
    book = load_workbook(path, data_only=True)
    routes: dict[str, dict] = defaultdict(lambda: dict(carriers=set(), **{k: {str(y): [None] * 12 for y in YEARS} for k in (*DAYS, "total")}))

    def number(v: object) -> float | None:
        # August 2020 has cells holding a single space
        return None if v is None or (isinstance(v, str) and not v.strip()) else float(v)

    header, *rows = book["Totals"].iter_rows(values_only=True)
    months = [(j, c.year, c.month) for j, c in enumerate(header) if isinstance(c, datetime)]
    for row in rows:
        if row[2] is not None:
            for j, year, month in months:
                routes[str(whole(row[2]))]["total"][str(year)][month - 1] = number(row[j])

    for month, title in enumerate(MONTHS, 1):
        rows = list(book[title].iter_rows(values_only=True))
        at = next(i for i, r in enumerate(rows) if "Routes" in r)
        names = rows[at]
        route_col = names.index("Routes")
        carrier_col = names.index("Carrier") if "Carrier" in names else None
        # October also has "vs 2019" / "vs 2022" columns, whose headings are text
        blocks = [(j, int(y)) for j, y in enumerate(rows[at - 1]) if isinstance(y, (int, float)) and y in YEARS]
        if [y for _, y in blocks] != list(reversed(YEARS)):
            raise ValueError(f"{title}: unexpected years: {blocks}")
        for j, year in blocks:
            if names[j:j + 3] != ("Weekday", "Saturday", "Sunday"):
                raise ValueError(f"{title} {year}: unexpected columns: {names[j:j + 3]}")
        for row in rows[at + 1:]:
            if row[route_col] is None:
                continue
            route = routes[str(whole(row[route_col]))]
            if carrier_col is not None and row[carrier_col] != "Not in Index":
                route["carriers"].add(row[carrier_col])
            for j, year in blocks:
                if (year, month) not in SCRAMBLED:
                    for k, day in enumerate(DAYS):
                        route[day][str(year)][month - 1] = number(row[j + k])

    agreement = dict(within_5pct=0, off=0)
    for r in routes.values():
        for year in YEARS:
            for month in range(1, 13):
                wk, sat, sun, total = (r[k][str(year)][month - 1] for k in (*DAYS, "total"))
                if wk is None or not total or f"{year}-{month:02}" in SUSPECT:
                    continue
                n = [date(year, month, d).weekday() for d in range(1, monthrange(year, month)[1] + 1)]
                implied = wk * sum(d < 5 for d in n) + (sat or 0) * n.count(5) + (sun or 0) * n.count(6)
                agreement["within_5pct" if abs(implied / total - 1) < 0.05 else "off"] += 1
    return routes, agreement


def mean(values: list[float | None]) -> int | None:
    known = [v for v in values if v is not None]
    return round(sum(known) / len(known)) if known else None


def routes_json(routes: dict[str, dict]) -> dict:
    out = {}
    for route in sorted(routes, key=int):
        r = routes[route]
        years = [str(y) for y in YEARS if any(v for k in (*DAYS, "total") for v in r[k][str(y)])]
        if not years:
            continue
        out[route] = dict(
            carriers=sorted(r["carriers"]),
            by_year={y: {d: mean(r[d][y]) for d in DAYS} for y in years},
            by_month={y: {k: [v if v is None else round(v) for v in r[k][y]] for k in (*DAYS, "total")} for y in years},
        )
    return dict(
        source="NJT Bus Ridership 2018-2023",
        units="wk / sat / sun: average riders per day of that type. total: riders in the month. null: not in the source",
        by_year="Plain mean of that year's monthly averages, skipping nulls: computed here, not in the source",
        excluded={f"{y}-{m:02}": "Averages are listed against the wrong routes in the source; the totals are kept" for y, m in SCRAMBLED},
        suspect=SUSPECT,
        routes=out,
    )


def write_csvs(
    routes_json: Path,
    stops_geojson: Path,
    routes_csv: Path,
    stops_csv: Path,
) -> None:
    """Flat copies of the outputs, for spreadsheets: a row per route and month, and a row per stop and route."""
    doc = json.loads(routes_json.read_text())
    flags = {**{m: "excluded" for m in doc["excluded"]}, **{m: "suspect" for m in doc["suspect"]}}
    with routes_csv.open("w", newline="") as f:
        out = csv.writer(f, lineterminator="\n")
        out.writerow(["route", "carriers", "month", *DAYS, "total", "flag"])
        rows = 0
        for route, r in doc["routes"].items():
            for year, months in r["by_month"].items():
                for i in range(12):
                    values = [months[k][i] for k in (*DAYS, "total")]
                    if all(v is None for v in values):
                        continue
                    month = f"{year}-{i + 1:02}"
                    out.writerow([route, "; ".join(r["carriers"]), month, *values, flags.get(month, "")])
                    rows += 1
    err(f"{routes_csv}: {rows:,} route-months, {routes_csv.stat().st_size:,} bytes")

    features = json.loads(stops_geojson.read_text())["features"]
    place = ["source", "stop_code", "name", "source_name", "town", "street", "at", "dir", "hudson"]
    with stops_csv.open("w", newline="") as f:
        out = csv.writer(f, lineterminator="\n")
        out.writerow([*place, "lon", "lat", "route", *(f"{d}_{k}" for d in DAYS for k in ("on", "off"))])
        rows = 0
        for feat in features:
            p = feat["properties"]
            lon, lat = feat["geometry"]["coordinates"]
            for r in p["routes"]:
                counts = [v for d in DAYS for v in (r.get(d) or [None, None])]
                out.writerow([*(p[k] for k in place), lon, lat, r["route"], *counts])
                rows += 1
    err(f"{stops_csv}: {rows:,} stop-routes, {stops_csv.stat().st_size:,} bytes")


def feature(stop: Stop, row: dict[str, str], feed: str, hudson: bool) -> dict:
    props = dict(source=stop.source, stop_code=stop.code, name=row["stop_name"].rstrip("#"), source_name=stop.name, town=stop.town, street=stop.street, at=stop.at, dir=stop.heading, hudson=hudson, coords_from=feed)
    for day in DAYS:
        total = stop.total(day)
        props |= {f"{day}_on": total and total[0], f"{day}_off": total and total[1], day: total and sum(total)}
    props["routes"] = [dict(route=r, **stop.routes[r]) for r in sorted(stop.routes, key=int)]
    lon, lat = (round(float(row[k]), 6) for k in ("stop_lon", "stop_lat"))
    return dict(type="Feature", id=f"{stop.source}/{stop.code}", geometry=dict(type="Point", coordinates=[lon, lat]), properties=props)


@group()
def cli() -> None:
    pass


@cli.command()
@option('-g', '--gtfs', default=ROOT / "tmp/gtfs", type=Path, help="Directory for the old schedule `corridors.py riders` uses")
@option('-s', '--src', default=DEFAULT_SRC, type=Path, help="Directory for the source files")
def fetch(gtfs: Path, src: Path) -> None:
    """Download the source files from HCCS's public Drive folder, and the schedule they were counted under from the Wayback Machine, and check that none has changed."""
    wanted = [(src / name, f"https://drive.usercontent.google.com/download?id={file_id}&export=download&confirm=t", digest) for name, (file_id, digest) in FILES.items()]
    wanted += [(gtfs / name, url, digest) for name, (url, digest) in SCHEDULES.items()]
    for path, url, digest in wanted:
        path.parent.mkdir(parents=True, exist_ok=True)
        if not path.exists():
            with urlopen(Request(url, headers={"User-Agent": "njt-ridership"})) as r:
                path.write_bytes(r.read())
        actual = sha256(path.read_bytes()).hexdigest()
        if actual != digest:
            raise ValueError(f"{path}: expected sha256 {digest}, got {actual}")
        err(f"{path}: OK")


@cli.command()
@option('-b', '--boundary', default=DEFAULT_BOUNDARY, type=Path, help="GeoJSON with the county polygon")
@option('-g', '--g2', default=DEFAULT_G2, type=Path, help="G2 static GTFS zip, looked up first for coordinates")
@option('-p', '--public', default=DEFAULT_PUBLIC, type=Path, help="Public static GTFS zip, looked up second")
@option('-r', '--routes-out', default=ROUTES_OUT, type=Path, help="Route-level JSON to write")
@option('-s', '--src', default=DEFAULT_SRC, type=Path, help="Directory with the source files (see `fetch`)")
@option('-t', '--stops-out', default=STOPS_OUT, type=Path, help="Stop-level GeoJSON to write")
def build(
    boundary: Path,
    g2: Path,
    public: Path,
    routes_out: Path,
    src: Path,
    stops_out: Path,
) -> None:
    """Extract, check and geocode the source files."""
    feeds = {"g2": read_gtfs_stops(g2), "public": read_gtfs_stops(public)}
    hudson = shape(json.loads(boundary.read_text())["features"][0]["geometry"])
    jc, empty = read_jc(src / "jc-stop-activity-2025-04.xlsx")
    rt, checks = read_2019(src)
    worst = max(abs(g - w) for c in checks for g, w in zip(c["extracted"], c["printed"]))
    err(f"2019: {len(checks)} route/direction/day tables match their printed totals to within {worst} riders")

    features, coverage = [], {}
    for source, stops in ((JC, jc), (RT, rt)):
        missing = []
        for code in sorted(stops):
            stop = stops[code]
            feed = next((name for name, rows in feeds.items() if code in rows), None)
            if feed is None:
                missing.append(stop)
                continue
            row = feeds[feed][code]
            features.append(feature(stop, row, feed, hudson.covers(Point(float(row["stop_lon"]), float(row["stop_lat"])))))
        riders = {d: sum(sum(t) for s in stops.values() if (t := s.total(d))) for d in DAYS}
        lost = {d: sum(sum(t) for s in missing if (t := s.total(d))) for d in DAYS}
        coverage[source] = dict(
            about=SOURCES[source],
            stops=len(stops),
            placed=len(stops) - len(missing),
            routes=sorted({r for s in stops.values() for r in s.routes}, key=int),
            ons_plus_offs=riders,
            unplaced=dict(stops=[s.code for s in missing], ons_plus_offs=lost),
        )
        err(f"{source}: placed {len(stops) - len(missing)} of {len(stops)} stops; unplaced stops have {lost['wk']:,} of {riders['wk']:,} weekday ons + offs")
        for s in missing:
            err(f"  no coordinates: {s.code} {s.name}: {s.total('wk')}")
    coverage[JC]["listed_without_ridership"] = empty

    head = json.dumps(dict(units="Average ons / offs per day. null: the source has no figures for that day type", sources=coverage))
    body = ",\n".join(json.dumps(f, separators=(",", ":")) for f in features)
    stops_out.write_text(f'{{"type":"FeatureCollection","meta":{head},"features":[\n{body}\n]}}\n')
    err(f"{stops_out}: {len(features):,} features, {stops_out.stat().st_size:,} bytes")

    routes, agreement = read_routes(src / "njt-bus-ridership-2018-2023.xlsx")
    doc = routes_json(routes)
    lines = ",\n".join(f"{json.dumps(k)}:{json.dumps(v, separators=(',', ':'))}" for k, v in doc.pop("routes").items())
    routes_out.write_text(f'{json.dumps(doc)[:-1]},"routes":{{\n{lines}\n}}}}\n')
    err(f"Route averages vs. monthly totals: {agreement['within_5pct']:,} route-months within 5%, {agreement['off']:,} not")
    err(f"{routes_out}: {routes_out.stat().st_size:,} bytes")
    write_csvs(routes_out, stops_out, routes_out.with_suffix(".csv"), stops_out.with_suffix(".csv"))


@cli.command("csv")
@option('-r', '--routes-json', default=ROUTES_OUT, type=Path, help="`build`'s route-level JSON")
@option('-R', '--routes-csv', default=ROUTES_CSV, type=Path, help="Route-level CSV to write")
@option('-s', '--stops-geojson', default=STOPS_OUT, type=Path, help="`build`'s stop-level GeoJSON")
@option('-S', '--stops-csv', default=STOPS_CSV, type=Path, help="Stop-level CSV to write")
def csvs(
    routes_json: Path,
    routes_csv: Path,
    stops_geojson: Path,
    stops_csv: Path,
) -> None:
    """Rewrite the CSV copies of `build`'s outputs, without the source files."""
    write_csvs(routes_json, stops_geojson, routes_csv, stops_csv)


@cli.command()
@option('-d', '--day', type=Choice(list(DAYS)), default="wk", help="Day type to rank by")
@option('-g', '--geojson', default=STOPS_OUT, type=Path, help="`build`'s stop-level output")
@option('-n', '--num', default=10, help="How many to list")
@option('-s', '--source', type=Choice(list(SOURCES)), default=JC, help="Which release to rank")
@option('-S', '--streets', is_flag=True, help="Add up each street, both directions (Jersey City 2025 only)")
def top(
    day: str,
    geojson: Path,
    num: int,
    source: str,
    streets: bool,
) -> None:
    """Rank stops, or whole streets, by average daily ons + offs."""
    if streets and source != JC:
        raise ValueError(f"{source} doesn't give streets")
    props = [f["properties"] for f in json.loads(geojson.read_text())["features"]]
    props = [p for p in props if p["source"] == source and p[day] is not None]
    if streets:
        by_street = defaultdict(list)
        for p in props:
            by_street[p["street"]].append(p)
        print("street\tons\toffs\ttotal\tstops")
        ranked = sorted(by_street.items(), key=lambda kv: -sum(p[day] for p in kv[1]))
        for street, ps in ranked[:num]:
            print(street, *(sum(p[k] for p in ps) for k in (f"{day}_on", f"{day}_off", day)), len(ps), sep="\t")
        return
    print("stop\tname\tdir\tons\toffs\ttotal\troutes")
    for p in sorted(props, key=lambda p: -p[day])[:num]:
        routes = sorted(((sum(r[day]), r["route"]) for r in p["routes"] if day in r), reverse=True)
        print(p["stop_code"], p["source_name"], p["dir"], p[f"{day}_on"], p[f"{day}_off"], p[day], ", ".join(f"{r} ({n})" for n, r in routes), sep="\t")


if __name__ == "__main__":
    cli()
