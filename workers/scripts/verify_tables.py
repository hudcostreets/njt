#!/usr/bin/env -S uv run --script
# /// script
# dependencies = ["gtfs-realtime-bindings", "protobuf", "pyarrow", "pandas"]
# ///
"""Rebuild an hour's trip tables from raw snapshots with Google's protobuf bindings, and compare with the parquet files.

Usage (after `pnpm tables:local 2026-12-19T21`): verify_tables.py ../tmp/archive/wal/trips/2026-12-19 ../tmp/derived 2026-12-19 21"""
import glob, sys
import pandas as pd, pyarrow.parquet as pq
from google.transit import gtfs_realtime_pb2 as rt

snap_dir, derived, date, hh = sys.argv[1:5]
pred, stops, trips = [], {}, {}
for p in sorted(glob.glob(f'{snap_dir}/{hh}*.pb')):
    m = rt.FeedMessage(); m.ParseFromString(open(p, 'rb').read())
    ts = m.header.timestamp
    for e in m.entity:
        tu = e.trip_update
        tk = (tu.trip.trip_id, tu.trip.start_date)
        t = trips.setdefault(tk, dict(trip_id=tk[0], start_date=tk[1], route_id=tu.trip.route_id, vehicle=None, first_seen=ts, n_obs=0, canceled_first=None, canceled_last=None))
        t.update(last_seen=ts, rel=tu.trip.schedule_relationship, delay=tu.delay); t['n_obs'] += 1
        if tu.vehicle.label: t['vehicle'] = tu.vehicle.label
        if tu.trip.schedule_relationship == 3:
            t['canceled_first'] = t['canceled_first'] or ts; t['canceled_last'] = ts
        for s in tu.stop_time_update:
            ev = s.arrival if s.HasField('arrival') else s.departure if s.HasField('departure') else None
            time = ev.time if ev is not None and ev.time else None
            k = tk + (s.stop_sequence,)
            r = stops.get(k)
            if r is None or r['time'] != time:
                pred.append(dict(trip_id=k[0], start_date=k[1], stop_sequence=k[2], ts=ts, time=time))
            if r is None:
                r = stops[k] = dict(trip_id=k[0], start_date=k[1], stop_sequence=k[2], first_seen=ts, n_obs=0, sched=None, changed_at=ts, time=time)
            elif r['time'] != time:
                r.update(time=time, changed_at=ts)
            r.update(last_seen=ts, stop_id=s.stop_id or r.get('stop_id'), rel=s.schedule_relationship); r['n_obs'] += 1
            if ev is not None and ev.scheduled_time: r['sched'] = ev.scheduled_time

def check(name, ref, keys):
    got = pq.read_table(f'{derived}/{name}/v1/{date}/{hh}.parquet').to_pandas()
    ref = pd.DataFrame(ref)[[c for c in got.columns if c in pd.DataFrame(ref).columns]]
    got = got[ref.columns]
    ref = ref.sort_values(keys, kind='stable').reset_index(drop=True)
    for c in ref.columns:
        if ref[c].dtype == object and got[c].dtype != object: ref[c] = ref[c].astype('float64'); got[c] = got[c].astype('float64')
        elif got[c].dtype != ref[c].dtype: got[c] = got[c].astype('float64'); ref[c] = ref[c].astype('float64')
    pd.testing.assert_frame_equal(got, ref, check_dtype=False)
    print(f'{name}: {len(got)} rows, {len(ref.columns)} columns match')

check('trips', list(trips.values()), ['trip_id', 'start_date'])
check('stop_times', list(stops.values()), ['trip_id', 'start_date', 'stop_sequence'])
check('predictions', pred, ['trip_id', 'start_date', 'stop_sequence', 'ts'])
