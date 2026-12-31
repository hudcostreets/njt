"""`uv run --with pytest --with click --with numpy --with polars --with scipy --with shapely pytest corridors`"""
from collections import Counter
from copy import deepcopy

import numpy as np

from corridors import Path2D, Streets, extract_streets, merge_overpass, name_streets, osm_street, ramp_end, route_ref, short_name, street_key, to_lonlat, ways_along


def path(*xy: tuple[float, float]) -> Path2D:
    return Path2D.of(np.array(xy, float))


def way(tags: dict[str, str], *xy: tuple[float, float]) -> tuple[dict[str, str], list[tuple[float, float]]]:
    """An OpenStreetMap way through points in metres; ways through the same point share a node"""
    return tags, [tuple(p) for p in to_lonlat(np.array(xy, float))]


def segment(i: int, street: str | None, opp: int | None, *xy: tuple[float, float], at: tuple[str | None, str | None] = (None, None)) -> dict:
    """A `corridors.geojson` feature as `build` names it from its stops, before `name_streets`"""
    coords = to_lonlat(np.array(xy, float))
    return {
        "type": "Feature",
        "id": i,
        "geometry": {"type": "LineString", "coordinates": coords},
        "properties": {"street": street, "from": at[0], "to": at[1], "near": None, "dir": None, "gate": coords[0], "opp": opp},
    }


def named(features: list[dict]) -> list[tuple[str | None, str | None, str | None]]:
    return [(f["properties"]["street"], f["properties"]["from"], f["properties"]["to"]) for f in features]


def test_short_names():
    names = [
        "John F. Kennedy Boulevard",
        "John F Kennedy Boulevard",
        "Martin Luther King Drive",
        "Martin Luther King Jr. Drive",
        "Dr. Martin Luther King Jr. Boulevard",
        "New Jersey Turnpike Eastern Spur",
        "Frank E. Rodgers Boulevard South",
        "Enterprise Ave South",
        "Park Avenue South",
        "Raymond Plaza West",
        "Avenue C",
        "Boulevard East",
        "Seaview Drive Extension",
        "West Side Avenue",
        "Broad Street / Kenneth A. Gibson Boulevard",
        "Garden Terrace",
        "Lincoln Tunnel Helix",
    ]
    short = [
        "JFK Blvd",
        "JFK Blvd",
        "Martin Luther King Jr Dr",
        "Martin Luther King Jr Dr",
        "Martin Luther King Jr Blvd",
        "NJ Tpke Eastern Spur",
        "Frank E. Rodgers Blvd S",
        "Enterprise Ave S",
        "Park Ave S",
        "Raymond Plaza West",
        "Avenue C",
        "Boulevard East",
        "Seaview Dr Extension",
        "West Side Ave",
        "Broad St",
        "Garden Ter",
        "Lincoln Tunnel Helix",
    ]
    assert [short_name(n) for n in names] == short
    assert [short_name(n) for n in short] == short


def test_spellings_of_one_street_share_a_key():
    assert [street_key(n) for n in (
        "Westside Ave", "W Side Avenue",
        "Ave C", "Avenue C",
        "Bergen Tpke", "Bergen Turnpike",
        "Martin Luther King Jr Dr", "Martin Luther King Drive",
        "Enterprise Ave N", "Enterprise Avenue North",
        "Broad Ave", "Broad St",
    )] == [
        "westsideave", "westsideave",
        "avec", "avec",
        "bergentpke", "bergentpke",
        "martinlutherkingdr", "martinlutherkingdr",
        "enterpriseavenorth", "enterpriseavenorth",
        "broadave", "broadst",
    ]


def test_route_numbers():
    assert [route_ref(r) for r in ("US 1;US 9", "US 1 Truck;US 9 Truck", "I 280", "NJ 495", "NJ 3;US 46")] == [
        "US 1/9", "US 1/9 Truck", "I-280", "NJ 495", "NJ 3 / US 46",
    ]


def test_a_segment_runs_along_the_nearest_way_heading_its_way():
    streets = Streets.of([
        # 0: two-way, 3 m off
        way({"highway": "primary", "name": "Main Street"}, (0, 0), (200, 0)),
        # 1: the other carriageway: 1 m off, but one-way the other way
        way({"highway": "primary", "name": "Main Street Westbound", "oneway": "yes"}, (200, 4), (0, 4)),
        # 2: a cross street, 5 m off where it crosses
        way({"highway": "residential", "name": "Cross Street"}, (100, -50), (100, 50)),
        # 3: a service road 23 m off
        way({"highway": "service"}, (0, -20), (200, -20)),
    ])
    assert ways_along(streets, path((0, 3), (200, 3))).tolist() == [0] * 20
    # Going the other way, the other carriageway is nearer
    assert ways_along(streets, path((200, 3), (0, 3))).tolist() == [1] * 20


def test_a_one_way_street_counts_only_heading_its_way():
    streets = Streets.of([
        # One-way against the order of its nodes: eastward
        way({"highway": "secondary", "name": "Up Street", "oneway": "-1"}, (200, 2), (0, 2)),
        # Westward
        way({"highway": "secondary", "name": "Down Street", "oneway": "yes"}, (200, -1), (0, -1)),
        # A motorway is one-way unless it's tagged otherwise: eastward
        way({"highway": "motorway", "ref": "I 280"}, (0, -40), (200, -40)),
    ])
    assert ways_along(streets, path((0, 0), (200, 0))).tolist() == [0] * 20
    assert ways_along(streets, path((200, 0), (0, 0))).tolist() == [1] * 20
    assert ways_along(streets, path((0, -38), (200, -38))).tolist() == [2] * 20
    assert ways_along(streets, path((200, -38), (0, -38))).tolist() == [-1] * 20


def test_a_segment_takes_the_name_it_runs_along_for_half_its_length():
    streets = Streets.of([
        way({"highway": "primary", "name": "Main Street"}, (0, 0), (200, 0)),
        way({"highway": "residential", "name": "Side Avenue"}, (200, 0), (200, 300)),
    ])
    # 120 m along Main St, then 80 m up Side Ave
    turn = osm_street(streets, path((80, 1), (199, 1), (199, 81)))
    # 60 m along Main St, then 140 m nowhere
    off = osm_street(streets, path((140, 1), (199, 1), (260, 1), (260, 140)))
    assert [(o.name, o.other, o.votes) for o in (turn, off)] == [
        ("Main St", None, Counter({"Main St": 12, "Side Ave": 8})),
        # Up to 15 m past where Main St ends counts as on it
        (None, None, Counter({"Main St": 7})),
    ]


RAMPS = [
    way({"highway": "motorway", "ref": "NJ 3"}, (-200, 0), (0, 0), (200, 0)),
    # Off NJ 3, forking at (60, 40): one branch to Paterson Plank Rd, one to Other Rd, each a turn of about 30°
    way({"highway": "motorway_link"}, (0, 0), (60, 40)),
    way({"highway": "motorway_link", "destination": "Secaucus"}, (60, 40), (100, 100)),
    way({"highway": "motorway_link"}, (60, 40), (140, 80)),
    way({"highway": "primary", "name": "Paterson Plank Road"}, (100, 100), (100, 200), (100, 280), (100, 400)),
    way({"highway": "primary", "name": "Other Road"}, (140, 80), (300, 80)),
    # Off Paterson Plank Rd and back onto it; and one that joins no street
    way({"highway": "primary_link"}, (100, 200), (60, 240), (100, 280)),
    way({"highway": "trunk_link"}, (-300, -300), (-300, -100)),
]


def test_a_ramp_is_labeled_by_the_streets_it_joins():
    streets = Streets.of(RAMPS)
    found = [osm_street(streets, line) for line in (
        path((60, 40), (100, 100)),
        path((0, 0), (60, 40)),
        path((100, 200), (60, 240), (100, 280)),
        path((-300, -300), (-300, -100)),
    )]
    assert [(o.name, o.other, o.ramp) for o in found] == [
        (None, "Ramp from NJ 3 to Paterson Plank Rd", True),
        # Where it forks, it can't tell which way a bus goes
        (None, "Ramp from NJ 3", True),
        (None, "Ramp off and back onto Paterson Plank Rd", True),
        (None, "Ramp", True),
    ]
    # Each street at the fork, and how far a bus turns onto it
    assert {k: round(v) for k, v in found[1].ends[1].items()} == {"Paterson Plank Rd": 34, "Other Rd": 27}


def test_a_ramp_ends_on_the_street_a_bus_turns_onto():
    turns = {"Lighting Way": 93.0, "Island Blvd": 0.0}
    assert [ramp_end(turns), ramp_end(turns, {"lightingway"}), ramp_end({"A St": 30.0, "B St": 40.0}), ramp_end({})] == [
        "Island Blvd",
        # One a segment beside that end of it is on
        "Lighting Way",
        # Too near to tell apart
        None,
        None,
    ]


def test_a_ramp_ends_on_the_street_the_next_segment_is_on():
    streets = Streets.of(RAMPS)
    features = [
        segment(0, None, None, (0, 0), (60, 40)),
        # The next segment: the rest of the ramp, then 200 m of Paterson Plank Rd
        segment(1, None, None, (60, 40), (100, 100), (100, 300)),
        # One that starts there too, but heads back the way the ramp came: no bus goes on to it
        segment(2, "Other Rd", None, (60, 41), (-400, -200)),
    ]
    name_streets(features, streets)
    assert [f["properties"]["street"] for f in features] == ["Ramp from NJ 3 to Paterson Plank Rd", "Paterson Plank Rd", "Other Rd"]


def test_names_come_from_the_street_a_segment_runs_along_else_its_stops():
    streets = Streets.of([
        way({"highway": "primary", "name": "John F. Kennedy Boulevard"}, (0, 0), (0, 400)),
        way({"highway": "service", "name": "Bus Lane D"}, (100, 0), (100, 400)),
        way({"highway": "residential", "name": "West Side Avenue"}, (200, 0), (200, 400)),
        way({"highway": "service", "name": "Mall Drive"}, (300, 0), (300, 400)),
    ])
    features = [
        # Both directions of JFK Blvd, one named from stops at the corner of 32nd St ("32ND ST AT JFK BLVD")
        segment(0, "32nd St", 1, (2, 0), (2, 400), at=("JFK Blvd", "JFK Blvd")),
        segment(1, "JFK Blvd", 0, (-2, 400), (-2, 0), at=("34th St", "30th St")),
        # A terminal's bus lane, whose stops name the terminal; a service road no stop names
        segment(2, "Journal Square Transportation Center", None, (101, 0), (101, 400)),
        segment(3, None, None, (301, 0), (301, 400)),
        # West Side Ave, named from OpenStreetMap; and a street it doesn't have, named "Westside Ave" by stops
        segment(4, None, None, (201, 0), (201, 400)),
        segment(5, "Westside Ave", None, (1000, 0), (1000, 400)),
        # Both directions of a street OpenStreetMap doesn't have: one named by stops, one not
        segment(6, "Harmon Cove Towers", 7, (2000, 0), (2000, 400)),
        segment(7, None, 6, (2010, 400), (2010, 0)),
    ]
    name_streets(features, streets)
    assert named(features) == [
        ("JFK Blvd", "32nd St", "32nd St"),
        ("JFK Blvd", "34th St", "30th St"),
        ("Journal Square Transportation Center", None, None),
        ("Mall Dr", None, None),
        ("West Side Ave", None, None),
        ("West Side Ave", None, None),
        ("Harmon Cove Towers", None, None),
        ("Harmon Cove Towers", None, None),
    ]
    again = deepcopy(features)
    name_streets(again, streets)
    assert again == features


def test_both_directions_of_a_street_get_one_name():
    streets = Streets.of([
        way({"highway": "primary", "name": "Main Street"}, (0, 0), (200, 0)),
        way({"highway": "residential", "name": "Side Avenue"}, (200, 0), (200, 300)),
        way({"highway": "residential", "name": "Quiet Lane"}, (-20, 500), (300, 500)),
    ])
    features = [
        # Around the corner: 90 m along Main St and 120 m up Side Ave, and back: 100 m down Side Ave and 110 m along
        # Main St. Each runs along a different one more, so both take the one they run along more together.
        segment(0, "Main St", 1, (110, 1), (199, 1), (199, 121)),
        segment(1, "Main St", 0, (201, 101), (201, -1), (90, -1)),
        # Two that are each other's opposites, on different streets
        segment(2, None, 3, (0, 499), (200, 499)),
        segment(3, "Shore Rd", 2, (200, 520), (0, 520)),
    ]
    name_streets(features, streets)
    assert [f["properties"]["street"] for f in features] == ["Side Ave", "Side Ave", "Quiet Ln", "Shore Rd"]


def test_extract_keeps_the_stretches_of_ways_near_segments():
    seg = segment(0, None, None, (0, 0), (500, 0))
    nodes = lambda *xy: [{"lon": lon, "lat": lat} for lon, lat in to_lonlat(np.array(xy, float))]
    coords = lambda *xy: to_lonlat(np.array(xy, float))
    doc = {
        "osm3s": {"timestamp_osm_base": "2026-12-31T15:31:21Z"},
        "elements": [
            # Crosses the segment, and goes on far from it
            {"type": "way", "id": 2, "geometry": nodes((100, -500), (100, -40), (100, 40), (100, 500)), "tags": {"highway": "residential", "name": "Cross Street", "surface": "asphalt"}},
            # Along it, 20 m off, then 100 m off, then along it again
            {"type": "way", "id": 1, "geometry": nodes((0, 20), (200, 20), (220, 100), (280, 100), (300, 20), (500, 20)), "tags": {"highway": "service", "oneway": "yes"}},
            {"type": "way", "id": 3, "geometry": nodes((0, 100), (500, 100)), "tags": {"highway": "primary", "name": "Far Street"}},
        ],
    }
    out = extract_streets(doc, [seg])
    assert [(f["id"], f["geometry"], f["properties"]) for f in out["features"]] == [
        (1, {"type": "MultiLineString", "coordinates": [coords((0, 20), (200, 20), (220, 100)), coords((280, 100), (300, 20), (500, 20))]}, {"highway": "service", "oneway": "yes"}),
        (2, {"type": "LineString", "coordinates": coords((100, -40), (100, 40))}, {"highway": "residential", "name": "Cross Street"}),
    ]


def test_downloads_merge_with_the_newest_copy_of_each_way():
    way = lambda id, name: {"type": "way", "id": id, "geometry": [], "tags": {"highway": "residential", "name": name}}
    older = {"osm3s": {"timestamp_osm_base": "2026-12-30T21:41:00Z"}, "elements": [way(1, "Old Name"), way(2, "Second St")]}
    newer = {"osm3s": {"timestamp_osm_base": "2026-12-31T15:31:21Z"}, "elements": [way(3, "Third St"), way(1, "New Name")]}
    assert merge_overpass([newer, older]) == {
        "osm3s": {"timestamp_osm_base": "2026-12-30T21:41:00Z"},
        "elements": [way(1, "New Name"), way(2, "Second St"), way(3, "Third St")],
    }
