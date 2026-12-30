"""`uv run --with pytest --with click --with numpy --with polars --with shapely pytest corridors`"""
from speeds import LAT0, LON0, M_PER_DEG_LAT, M_PER_DEG_LON, gates


def segment(*xy: tuple[float, float]) -> dict:
    """A segment through points given in meters east and north of the projection's origin"""
    return {"geometry": {"type": "LineString", "coordinates": [[LON0 + x / M_PER_DEG_LON, LAT0 + y / M_PER_DEG_LAT] for x, y in xy]}}


def test_gates_stop_halfway_to_a_lane_heading_the_same_way():
    features = [
        segment((0, 0), (200, 0)),     # a street, eastbound
        segment((0, -15), (200, -15)), # an express lane beside it, 15 m to its right
        segment((200, 10), (0, 10)),   # the street's other direction, 10 m to its left: heads the other way
        segment((5, -30), (25, 30)),   # a street crossing both at 72°, through the first gates
    ]
    sides = [(r["seg"], r["kind"], round(r["right_m"], 6), round(r["left_m"], 6)) for r in gates(features).iter_rows(named=True)]
    assert sides == [
        (0, "in", 7.5, 20.0), (0, "out", 7.5, 20.0),
        (1, "in", 20.0, 7.5), (1, "out", 20.0, 7.5),
        (2, "in", 20.0, 20.0), (2, "out", 20.0, 20.0),
        (3, "in", 20.0, 20.0), (3, "out", 20.0, 20.0),
    ]


def test_gates_reach_at_least_min_gate_m():
    features = [segment((0, 0), (200, 0)), segment((0, 3), (200, 3))]
    sides = [(r["seg"], r["kind"], round(r["right_m"], 6), round(r["left_m"], 6)) for r in gates(features).iter_rows(named=True)]
    assert sides == [(0, "in", 20.0, 4.0), (0, "out", 20.0, 4.0), (1, "in", 4.0, 20.0), (1, "out", 4.0, 20.0)]
