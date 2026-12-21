#!/usr/bin/env -S uv run --script
# /// script
# dependencies = ["gtfs-realtime-bindings", "protobuf"]
# ///
"""Cut test fixtures from real trip-update snapshots: three consecutive snapshots, each reduced to the same three trips
(one cancelled, one with a negative delay, one whose predictions change).

Usage: cut_trips.py <dir of one day's wal/trips snapshots> <out dir>"""
import glob, os, sys
from google.transit import gtfs_realtime_pb2 as rt

trip_dir, out = sys.argv[1:3]
os.makedirs(out, exist_ok=True)
paths = sorted(glob.glob(f'{trip_dir}/*.pb'))
msgs = []
for p in paths:
    m = rt.FeedMessage(); m.ParseFromString(open(p, 'rb').read()); msgs.append(m)

def by_id(m): return {e.id: e for e in m.entity}
# Find a window of 3 consecutive snapshots containing a cancelled trip, a negative-delay trip, and a changing trip
for i in range(len(msgs) - 2):
    w = [by_id(m) for m in msgs[i:i + 3]]
    common = set(w[0]) & set(w[1]) & set(w[2])
    cancel = [k for k in common if w[0][k].trip_update.trip.schedule_relationship == 3]
    neg = [k for k in common if w[0][k].trip_update.delay < 0 and len(w[0][k].trip_update.stop_time_update) <= 12]
    def changes(k):
        a = [s.arrival.time for s in w[0][k].trip_update.stop_time_update]
        b = [s.arrival.time for s in w[1][k].trip_update.stop_time_update]
        return a != b and 4 <= len(a) <= 12 and any(s.schedule_relationship == 2 for s in w[0][k].trip_update.stop_time_update)
    chg = [k for k in common if changes(k) and k not in neg]
    if cancel and neg and chg:
        keep = sorted([cancel[0], neg[0], chg[0]])
        break
else:
    sys.exit('no window found')
for j, m in enumerate(msgs[i:i + 3]):
    small = rt.FeedMessage(); small.header.CopyFrom(m.header)
    for e in m.entity:
        if e.id in keep: small.entity.add().CopyFrom(e)
    name = os.path.basename(paths[i + j])
    open(f'{out}/trips-{j}-{name}', 'wb').write(small.SerializeToString())
    print(f'trips-{j}-{name}', len(small.SerializeToString()), 'bytes', [(e.id, e.trip_update.trip.schedule_relationship, e.trip_update.delay, len(e.trip_update.stop_time_update)) for e in small.entity])
