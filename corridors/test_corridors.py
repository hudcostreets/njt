"""`uv run --with pytest --with click --with numpy --with polars --with scipy --with shapely pytest corridors`"""
import numpy as np
from shapely.geometry import box

from corridors import Network, Path2D, Pattern, add_beside, beside, build_network, cross_gates, measure, runs_along, split_runs, summarize

REGION = box(-1000, -1000, 1000, 1000)


def path(*xy: tuple[float, float]) -> Path2D:
    return Path2D.of(np.array(xy, float))


def counted(paths: dict[str, Path2D], weight: dict[str, int]) -> tuple[Network, int, list[list[list[str]]]]:
    """Build the network (adding lines beside), and each line's segments' shapes that count on them"""
    net = build_network(paths, weight, REGION)
    added = add_beside(net, paths, weight, cross_gates(net, paths)[1])
    crossings, _ = cross_gates(net, paths)
    return net, added, [[sorted(line[g]) for a, b, g in split_runs(line)] for line in crossings]


def test_beside_is_a_stretch_of_40_m_all_over_3_m_off():
    offsets = [0.5, 9, 9, 9, 0.5, 5, 5, 5, 5, 3, 3.1, 3.2, 3.3, 3.4, 3.5, 0]
    assert beside(np.array(offsets)).tolist() == [False] * 5 + [True] * 4 + [False] + [True] * 5 + [False]
    assert [runs_along(np.array(o, float)) for o in ([0.4, 1, 9, 9, 9], [3.1, 3.1, 3.1, 3.1], [2.9, 3, 3, 3, 3, 2.9])] == [True, False, True]


def test_a_lane_beside_a_street_gets_its_own_line():
    paths = {
        "street": path((0, 0), (400, 0)),
        # The same street, drawn 5 m off for 30 m of it
        "jog": path((0, 1), (180, 1), (190, 5), (210, 5), (220, 1), (400, 1)),
        # A lane 8 m beside it, heading the same way: within a gate's 12 m, so `build_network` merges it into the street
        "lane": path((0, -8), (400, -8)),
    }
    weight = {"street": 10, "jog": 5, "lane": 5}
    assert len(build_network(paths, weight, REGION).xy) == 1
    _, added, lines = counted(paths, weight)
    assert (added, lines) == (1, [[["jog", "street"]], [["lane"]]])


def test_the_lanes_line_runs_along_it():
    net, _, _ = counted({"street": path((0, 0), (400, 0)), "lane": path((0, -8), (400, -8))}, {"street": 10, "lane": 5})
    assert [x.round(6).tolist() for x in net.xy] == [
        [[x, 0] for x in range(0, 410, 10)],
        [[x, -8] for x in range(0, 410, 10)],
    ]


def test_a_lane_beside_only_part_of_a_street_gets_a_line_there():
    paths = {
        "street": path((0, 0), (800, 0)),
        # On the street, then 9 m beside it for 400 m, then back on it
        "ramp": path((0, 0), (190, 0), (200, -9), (600, -9), (610, 0), (800, 0)),
    }
    weight = {"street": 10, "ramp": 5}
    net, added, lines = counted(paths, weight)
    ramp = net.xy[1]
    assert (added, lines, ramp[[0, -1]].round(1).tolist()) == (
        1,
        # The street's line: where the ramp is on it, then beside it (where it doesn't count), then on it again
        [[["ramp", "street"], ["street"], ["ramp", "street"]], [["ramp"]]],
        # From a gate before the stretch beside to one after it, each within `SAME_M` of the street
        [[192.6, -2.3], [607.4, -2.3]],
    )


def test_scheduled_speed_over_a_segment():
    p = Pattern(
        route="1",
        shape_id="a",
        stops=["x", "y", "z"],
        stop_s=np.array([0.0, 400.0, 800.0]),
        trip_ids=["t1", "t2", "t3"],
        headsigns=["1 There"] * 3,
        # Seconds after midnight at each stop: two in the AM peak, one at midday
        times=np.array([
            [7 * 3600, 7 * 3600 + 60, 7 * 3600 + 180],
            [8 * 3600, 8 * 3600 + 120, 8 * 3600 + 240],
            [10 * 3600, 10 * 3600 + 60, 10 * 3600 + 120],
        ], float),
    )
    # The segment runs from 200 to 600 m along the shape, and its gate is at 300 m
    buses = measure({"a": 300.0}, {"a": [p]}, {"a": (200.0, 600.0)})
    assert buses.select("trip", "t", "m", "sec").rows() == [
        ("t1", 7 * 3600 + 45, 400.0, 90.0),
        ("t2", 8 * 3600 + 90, 400.0, 120.0),
        ("t3", 10 * 3600 + 45, 400.0, 60.0),
    ]
    props = summarize(buses)
    # AM: 800 m in 210 s; midday: 400 m in 60 s
    assert {k: props[f"{k}_sched_mph"] for k in ("am", "md", "pm", "ev")} == {"am": 8.5, "md": 14.9, "pm": None, "ev": None}


def test_no_scheduled_speed_past_a_trips_last_stop():
    p = Pattern(
        route="1", shape_id="a", stops=["x", "y"], stop_s=np.array([0.0, 400.0]), trip_ids=["t1"], headsigns=["1 There"],
        times=np.array([[7 * 3600, 7 * 3600 + 60]], float),
    )
    buses = measure({"a": 350.0}, {"a": [p]}, {"a": (300.0, 450.0)})
    assert (buses.height, summarize(buses)["am_sched_mph"]) == (1, None)
