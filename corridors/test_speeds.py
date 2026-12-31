"""`uv run --with pytest --with click --with numpy --with polars --with scipy --with shapely pytest corridors`"""
import json
import struct

import numpy as np
import polars as pl
import pytest

from corridors import Path2D, to_lonlat
from speeds import MAGIC, ORIGIN_LAT, ORIGIN_LON, SCALE, Track, along, covering, crossing, decode, trip_passes



def nan_none(a: np.ndarray) -> list[float | None]:
    return [None if np.isnan(v) else round(float(v), 6) for v in a]


def varint(v: int) -> bytes:
    out = bytearray()
    while True:
        b, v = v & 0x7F, v >> 7
        out.append(b | (0x80 if v else 0))
        if not v:
            return bytes(out)


def encode(entries: list[list], points: list[list[tuple[int, float, float]]], start: int) -> bytes:
    """A tracks file (`tracks.ts`' `encodeTracks`): header entries, and each track's `(t, lat, lon)`s"""
    zigzag = lambda v: (v << 1) ^ (v >> 63)
    columns = [[], [], []]
    for track in points:
        prev = (start, 0, 0)
        for t, lat, lon in track:
            here = (t, round((lat - ORIGIN_LAT) * SCALE), round((lon - ORIGIN_LON) * SCALE))
            columns[0].append(here[0] - prev[0])
            columns[1].append(zigzag(here[1] - prev[1]))
            columns[2].append(zigzag(here[2] - prev[2]))
            prev = here
    header = json.dumps({"from": start, "tracks": entries}).encode()
    return struct.pack("<II", MAGIC, len(header)) + header + b"".join(varint(v) for c in columns for v in c)


POINTS = [
    [(1_766_000_000, 40.75, -74.03), (1_766_000_020, 40.751, -74.031)],
    [(1_766_000_005, 40.72, -74.05)],
]


def decoded(data: bytes) -> tuple[list[Track], list[int], list[int], list[float], list[float]]:
    tracks, track, t, lon, lat = decode(data)
    return tracks, track.tolist(), t.tolist(), lon.round(5).tolist(), lat.round(5).tolist()


def test_decode_reads_trip_ids():
    data = encode([["7279", "126", "07:10", 2, "26953327"], ["21341", "87", "07:15", 1, "26753166"]], POINTS, 1_766_000_000)
    assert decoded(data) == (
        [Track("7279", "126", "07:10", 2, "26953327"), Track("21341", "87", "07:15", 1, "26753166")],
        [0, 0, 1],
        [1_766_000_000, 1_766_000_020, 1_766_000_005],
        [-74.03, -74.031, -74.05],
        [40.75, 40.751, 40.72],
    )


def test_decode_reads_files_from_before_trip_ids():
    data = encode([["7279", "126", "07:10", 2], ["21341", "87", "07:15", 1]], POINTS, 1_766_000_000)
    assert decoded(data) == (
        [Track("7279", "126", "07:10", 2, None), Track("21341", "87", "07:15", 1, None)],
        [0, 0, 1],
        [1_766_000_000, 1_766_000_020, 1_766_000_005],
        [-74.03, -74.031, -74.05],
        [40.75, 40.751, 40.72],
    )


def test_decode_rejects_other_header_entries():
    data = encode([["7279", "126", 2], ["21341", "87", 1]], POINTS, 1_766_000_000)
    with pytest.raises(ValueError, match=r"^Track header entry with 3 fields: \['7279', '126', 2\]$"):
        decode(data)


def segment(*xy: tuple[float, float]) -> dict:
    """A segment through points given in meters east and north of the projection's origin"""
    return {"geometry": {"type": "LineString", "coordinates": to_lonlat(np.array(xy, float))}}


def path(*xy: tuple[float, float]) -> Path2D:
    return Path2D.of(np.array(xy, float))


def rows(df: pl.DataFrame) -> list[tuple]:
    return [tuple(round(v, 1) if isinstance(v, float) else v for v in r) for r in df.iter_rows()]


def test_covering_takes_shapes_along_a_segment_its_way():
    features = [segment((0, 0), (200, 0))]
    paths = {
        "along": path((-100, 0), (300, 0)),
        "against": path((300, 0), (-100, 0)),
        # A lane 6 m beside it: through its gates (`corridors.py`'s 12 m), but off its line
        "beside": path((-100, -6), (300, -6)),
        # Turns off halfway along it
        "turns": path((-100, 0), (100, 0), (100, 200)),
        # Loops off it twice between gates: 160 m further between its first and last gates than the segment
        "loops": path((-100, 0), (58, 0), (58, 40), (62, 40), (62, 0), (138, 0), (138, 40), (142, 40), (142, 0), (300, 0)),
    }
    assert rows(covering(features, paths)) == [(0, "along", 115.0, 285.0, 170.0)]


def test_along_places_points_on_the_shape():
    shape = path((0, 0), (1000, 0))
    t = np.array([0, 10, 20, 30], float)
    d, chain, off = along(t, np.array([100, 200, 300, 400], float), np.array([2, -3, 1, 30], float), shape)
    assert (d.round(1).tolist(), chain.tolist(), off.round(1).tolist()) == ([100, 200, 300, 400], [0, 0, 0, 0], [2, 3, 1, 30])


def test_along_passes_over_one_stray_point_and_breaks_at_two():
    shape = path((0, 0), (1000, 0))
    t = np.arange(8) * 10.0
    x = np.array([100, 200, 300, 400, 500, 600, 700, 800], float)
    # 300: one report 100 m off; 600, 700: two in a row
    y = np.array([0, 0, 100, 0, 0, 100, 100, 0], float)
    d, chain, _ = along(t, x, y, shape)
    # 800, after the break, is a chain of one: off the shape too
    assert (nan_none(d), chain.tolist()) == ([100, 200, None, 400, 500, None, None, None], [0, 0, -1, 0, 0, -1, -1, -1])


def test_along_breaks_where_a_bus_couldnt_have_gone_so_far():
    shape = path((0, 0), (5000, 0))
    t = np.array([0, 10, 20, 30], float)
    # 2 km in 10 s
    d, chain, _ = along(t, np.array([100, 200, 2200, 2300], float), np.zeros(4), shape)
    assert (d.round(1).tolist(), chain.tolist()) == ([100, 200, 2200, 2300], [0, 0, 1, 1])


def test_along_evens_out_a_report_that_jumps_back():
    shape = path((0, 0), (1000, 0))
    t = np.arange(5) * 10.0
    d, chain, _ = along(t, np.array([100, 200, 260, 200, 300], float), np.zeros(5), shape)
    assert (d.round(1).tolist(), chain.tolist()) == ([100, 200, 230, 230, 300], [0, 0, 0, 0, 0])


def test_along_follows_a_shape_that_uses_a_street_twice():
    # Out along y=0, around, and back along y=10: each report goes to the pass the bus was on
    shape = path((0, 0), (500, 0), (500, 10), (0, 10))
    t = np.arange(6) * 15.0
    x = np.array([200, 300, 400, 400, 300, 200], float)
    y = np.array([0, 0, 0, 10, 10, 10], float)
    d, chain, _ = along(t, x, y, shape)
    assert (d.round(1).tolist(), chain.tolist()) == ([200, 300, 400, 610, 710, 810], [0, 0, 0, 0, 0, 0])


def test_crossing_interpolates_each_chains_first_reach():
    t = np.array([0, 10, 20, 30, 100, 110, 120], float)
    d = np.array([100, 200, 300, 300, 150, 300, np.nan])
    chain = np.array([0, 0, 0, 0, 1, 1, -1])
    assert nan_none(crossing(t, d, chain, 250)) == [15.0, 106.666667]
    assert nan_none(crossing(t, d, chain, 350)) == [None, None]


def track(trip: str, shape: str, t: list[float], x: list[float], y: list[float]) -> pl.DataFrame:
    return pl.DataFrame({"trip": trip, "shape": shape, "t": t, "x": x, "y": y})


def test_trip_passes_times_a_bus_between_a_segments_first_and_last_gates():
    features = [segment((0, 0), (200, 0))]
    paths = {"s": path((-500, 0), (700, 0))}
    cover = covering(features, paths)
    t = [0, 10, 20, 30, 40, 50]
    points = pl.concat([
        track("bus|1", "s", t, [-100, 0, 100, 200, 300, 400], [0, 3, -2, 4, 0, 0]),
        # 20 m beside the shape the whole way along the segment: on another road
        track("bus|2", "s", t, [-100, 0, 100, 200, 300, 400], [0, 20, 20, 20, 20, 0]),
    ])
    passes, off, beside = trip_passes(points, cover, paths, (0, 0, 200, 0))
    assert (rows(passes.sort("trip")), off, beside) == (
        [("bus|1", "s", 0, 170.0, 170.0, 11.5, 28.5)],
        0,
        1,
    )
