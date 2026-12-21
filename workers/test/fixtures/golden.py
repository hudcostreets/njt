#!/usr/bin/env -S uv run --script
# /// script
# dependencies = ["gtfs-realtime-bindings", "protobuf"]
# ///
"""Write `golden.json`: what Google's protobuf bindings (not our decoder) make of the fixtures, and the trip tables
rebuilt from them by the rules in `lib/tables.ts`.

Usage: golden.py <fixtures dir>"""
import glob, json, sys
from google.transit import gtfs_realtime_pb2 as rt

fx = sys.argv[1]
def ev(e): return {'time': e.time, 'scheduled': e.scheduled_time}
decoded, tables_in = {}, []
for p in sorted(glob.glob(f'{fx}/trips-*.pb')):
    m = rt.FeedMessage(); m.ParseFromString(open(p, 'rb').read())
    ups = []
    for e in m.entity:
        tu = e.trip_update
        ups.append({
            'trip': tu.trip.trip_id, 'date': tu.trip.start_date, 'route': tu.trip.route_id, 'rel': tu.trip.schedule_relationship,
            'vehicle': tu.vehicle.label, 'timestamp': tu.timestamp, 'delay': tu.delay,
            'stops': [{'seq': s.stop_sequence, 'stop': s.stop_id, 'rel': s.schedule_relationship,
                       'arrival': ev(s.arrival) if s.HasField('arrival') else None,
                       'departure': ev(s.departure) if s.HasField('departure') else None} for s in tu.stop_time_update],
        })
    decoded[p.split('/')[-1]] = {'timestamp': m.header.timestamp, 'updates': ups}
    tables_in.append((m.header.timestamp, m))

# Tables, by the rules in lib/tables.ts
pred, stops, trips = [], {}, {}
for ts, m in tables_in:
    for e in m.entity:
        tu = e.trip_update
        tk = (tu.trip.trip_id, tu.trip.start_date)
        t = trips.setdefault(tk, {'trip_id': tk[0], 'start_date': tk[1], 'route_id': tu.trip.route_id, 'vehicle': None, 'first_seen': ts, 'last_seen': ts, 'n_obs': 0, 'canceled_first': None, 'canceled_last': None, 'rel': 0, 'delay': 0, 'feed_version': 'V'})
        t.update(last_seen=ts, rel=tu.trip.schedule_relationship, delay=tu.delay); t['n_obs'] += 1
        if tu.vehicle.label: t['vehicle'] = tu.vehicle.label
        if tu.trip.schedule_relationship == 3:
            t['canceled_first'] = t['canceled_first'] or ts; t['canceled_last'] = ts
        for s in tu.stop_time_update:
            e2 = s.arrival if s.HasField('arrival') else s.departure if s.HasField('departure') else None
            time = e2.time if e2 is not None and e2.time else None
            k = tk + (s.stop_sequence,)
            r = stops.get(k)
            if r is None or r['time'] != time:
                pred.append({'trip_id': k[0], 'start_date': k[1], 'stop_sequence': k[2], 'ts': ts, 'time': time})
            if r is None:
                r = stops[k] = {'trip_id': k[0], 'start_date': k[1], 'stop_sequence': k[2], 'stop_id': s.stop_id, 'rel': 0, 'sched': None, 'time': time, 'dep_sched': None, 'dep_time': None, 'first_seen': ts, 'last_seen': ts, 'changed_at': ts, 'n_obs': 0}
            elif r['time'] != time:
                r.update(time=time, changed_at=ts)
            r.update(last_seen=ts, rel=s.schedule_relationship); r['n_obs'] += 1
            if e2 is not None and e2.scheduled_time: r['sched'] = e2.scheduled_time
key3 = lambda r: (r['trip_id'], r['start_date'], r['stop_sequence'])
tables = {
    'trips': sorted(trips.values(), key=lambda r: (r['trip_id'], r['start_date'])),
    'stop_times': sorted(stops.values(), key=key3),
    'predictions': sorted(pred, key=lambda r: key3(r) + (r['ts'],)),
}

m = rt.FeedMessage(); m.ParseFromString(open(glob.glob(f'{fx}/alerts-*.pb')[0], 'rb').read())
alerts = [{
    'id': e.id,
    'periods': [[p.start, p.end] for p in e.alert.active_period],
    'routes': [ie.route_id for ie in e.alert.informed_entity if ie.route_id],
    'stops': [ie.stop_id for ie in e.alert.informed_entity if ie.stop_id],
    'trips': [ie.trip.trip_id for ie in e.alert.informed_entity if ie.HasField('trip')],
    'cause': e.alert.cause, 'effect': e.alert.effect,
    'header': e.alert.header_text.translation[0].text if e.alert.header_text.translation else '',
    'description': e.alert.description_text.translation[0].text if e.alert.description_text.translation else '',
    'url': e.alert.url.translation[0].text if e.alert.url.translation else '',
} for e in m.entity]
json.dump({'trips': decoded, 'tables': tables, 'alerts': alerts}, open(f'{fx}/golden.json', 'w'), indent=1)
print({k: len(v) for k, v in tables.items()}, len(alerts), 'alerts')
