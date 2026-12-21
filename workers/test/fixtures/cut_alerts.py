#!/usr/bin/env -S uv run --script
# /// script
# dependencies = ["gtfs-realtime-bindings", "protobuf"]
# ///
"""Cut a test fixture from a real alerts snapshot: three distinct alerts, and the first repeated, as NJT does.

Usage: cut_alerts.py <snapshot.pb> <out.pb>"""
import sys
from google.transit import gtfs_realtime_pb2 as rt

src, out = sys.argv[1:3]
m = rt.FeedMessage(); m.ParseFromString(open(src, 'rb').read())
small = rt.FeedMessage(); small.header.CopyFrom(m.header)
multi = [e for e in m.entity if len({ie.route_id for ie in e.alert.informed_entity}) > 1]
picked, ids = [], set()
for e in multi[:1] + list(m.entity):
    if e.id not in ids and len(picked) < 3:
        picked.append(e); ids.add(e.id)
for e in picked + picked[:1]:
    small.entity.add().CopyFrom(e)
open(out, 'wb').write(small.SerializeToString())
print(out, len(small.SerializeToString()), [(e.id, sorted({ie.route_id for ie in e.alert.informed_entity})) for e in small.entity])
