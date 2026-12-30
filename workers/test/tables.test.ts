import { readdirSync, readFileSync } from 'node:fs';
import { parquetMetadata, parquetReadObjects } from 'hyparquet';
import { describe, expect, test } from 'vitest';
import { type Alert, parseHeader, readAlerts, readTripUpdates } from '../lib/gtfsrt';
import { BundleWriter, type Snapshot } from '../lib/bundle';
import { bundleKey, type Feed, parseTableKey, parseWalKey, tableKey } from '../lib/keys';
import { toParquet } from '../lib/parquet';
import { type AlertSnapshot, alertsTable, type Table, TripTables } from '../lib/tables';
import { buildHour, versionsAt } from '../tables/build';
import { unbuilt } from '../tables/index';
import { type Obj, type Store } from '../lib/wal';

// Real snapshots, cut down to a few trips and alerts (`fixtures/cut_{trips,alerts}.py`), and what Google's protobuf
// bindings make of them (`golden.json`, from `fixtures/golden.py`)
const FIXTURES = new URL('./fixtures/', import.meta.url);
const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(name, FIXTURES)));
const TRIP_FILES = readdirSync(FIXTURES).filter((f) => f.startsWith('trips-')).sort();
const ALERT_FILE = readdirSync(FIXTURES).find((f) => f.startsWith('alerts-'))!;
const golden = JSON.parse(new TextDecoder().decode(fixture('golden.json')));

const rows = (t: Table): Record<string, unknown>[] =>
	Array.from({ length: t.rows }, (_, i) => Object.fromEntries(t.columns.map((c) => [c.name, c.at(i)])));

describe('readTripUpdates', () => {
	test.each(TRIP_FILES)('%s matches the protobuf bindings', (name) => {
		const buf = fixture(name);
		expect({ timestamp: parseHeader(buf).timestamp, updates: [...readTripUpdates(buf)] }).toEqual(golden.trips[name]);
	});

	test('a negative delay', () => {
		const delays = [...readTripUpdates(fixture(TRIP_FILES[0]))].map((u) => [u.trip, u.delay]);
		expect(delays).toEqual([['26920307', -136], ['27048074', 277], ['27048075', 0]]);
	});
});

describe('readAlerts', () => {
	test('matches the protobuf bindings, repeated entity included', () => {
		expect([...readAlerts(fixture(ALERT_FILE))]).toEqual(golden.alerts);
	});
});

const tripTables = (feedVersion = 'V') => {
	const tables = new TripTables();
	for (const name of TRIP_FILES) {
		const buf = fixture(name);
		tables.add(parseHeader(buf).timestamp, readTripUpdates(buf), feedVersion);
	}
	return tables.tables();
};

describe('TripTables', () => {
	test('trips, stop_times and predictions match a rebuild by the protobuf bindings', () => {
		const { trips, stop_times, predictions } = tripTables();
		expect({ trips: rows(trips), stop_times: rows(stop_times), predictions: rows(predictions) }).toEqual(golden.tables);
	});

	test('a cancelled trip has no stops, and is cancelled from first to last sighting', () => {
		const canceled = rows(tripTables().trips).filter((r) => r.rel === 3);
		expect(canceled).toEqual([{
			trip_id: '27048075', start_date: '20261220', route_id: '551', vehicle: null,
			first_seen: 1797800410, last_seen: 1797800540, n_obs: 3, canceled_first: 1797800410, canceled_last: 1797800540,
			rel: 3, delay: 0, feed_version: 'V',
		}]);
	});

	test('predictions keep only changes: a stop whose time never moves has one row', () => {
		const counts = rows(tripTables().predictions).reduce<Record<string, number>>((acc, r) => {
			const k = `${r.trip_id}/${r.stop_sequence}`;
			acc[k] = (acc[k] ?? 0) + 1;
			return acc;
		}, {});
		expect(counts).toEqual({
			'26920307/4': 1, '26920307/5': 1,
			'27048074/1': 3, '27048074/2': 3, '27048074/3': 3, '27048074/4': 1, '27048074/5': 1,
		});
	});
});

describe('toParquet', () => {
	test('round-trips through hyparquet, with times as unsigned 32-bit ints', async () => {
		const { stop_times } = tripTables();
		const buf = toParquet(stop_times, { hour: '2026-12-20T21:00:00.000Z' });
		const file = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
		expect(await parquetReadObjects({ file })).toEqual(golden.tables.stop_times);
		const meta = parquetMetadata(file);
		expect(meta.schema.map((e) => [e.name, e.type, e.converted_type, e.repetition_type])).toEqual([
			['root', undefined, undefined, undefined],
			['trip_id', 'BYTE_ARRAY', 'UTF8', 'REQUIRED'],
			['start_date', 'BYTE_ARRAY', 'UTF8', 'REQUIRED'],
			['stop_sequence', 'INT32', undefined, 'REQUIRED'],
			['stop_id', 'BYTE_ARRAY', 'UTF8', 'REQUIRED'],
			['rel', 'INT32', undefined, 'REQUIRED'],
			['sched', 'INT32', 'UINT_32', 'OPTIONAL'],
			['time', 'INT32', 'UINT_32', 'OPTIONAL'],
			['dep_sched', 'INT32', 'UINT_32', 'OPTIONAL'],
			['dep_time', 'INT32', 'UINT_32', 'OPTIONAL'],
			['first_seen', 'INT32', 'UINT_32', 'REQUIRED'],
			['last_seen', 'INT32', 'UINT_32', 'REQUIRED'],
			['changed_at', 'INT32', 'UINT_32', 'REQUIRED'],
			['n_obs', 'INT32', undefined, 'REQUIRED'],
		]);
		expect(meta.key_value_metadata).toEqual([{ key: 'hour', value: '2026-12-20T21:00:00.000Z' }]);
	});

	test('times past 2038 survive', async () => {
		const t: Table = { rows: 2, columns: [{ name: 't', kind: 'u32', nullable: false, at: (i) => [2_147_483_647, 4_000_000_000][i] }] };
		const buf = toParquet(t);
		expect(await parquetReadObjects({ file: buf.buffer as ArrayBuffer })).toEqual([{ t: 2_147_483_647 }, { t: 4_000_000_000 }]);
	});

	test('a table bigger than a row group', async () => {
		const n = 250_001;
		const t: Table = { rows: n, columns: [{ name: 'i', kind: 'i32', nullable: false, at: (i) => i }] };
		const buf = toParquet(t);
		const file = buf.buffer as ArrayBuffer;
		expect(parquetMetadata(file).row_groups.map((g) => Number(g.num_rows))).toEqual([100_000, 100_000, 50_001]);
		const read = await parquetReadObjects({ file });
		expect(read.length).toBe(n);
		expect([read[0], read[99_999], read[100_000], read[n - 1]]).toEqual([{ i: 0 }, { i: 99_999 }, { i: 100_000 }, { i: n - 1 }]);
	});
});

const alert = (id: string, description: string, routes = ['87']): Alert => ({
	id, periods: [[1797800000, 1797900000]], routes, stops: [], trips: [], cause: 1, effect: 8, header: routes[0], description, url: '',
});

describe('alertsTable', () => {
	const H = 1797800400; // 2026-12-20T21:00:00Z
	const a = alert('1', 'Route 87 detoured');
	const b = alert('2', 'The 4:40 PM 551 will not operate', ['551', '551', '554']);
	const b2 = alert('2', 'The 4:40 PM 551 will not operate due to operator availability', ['551']);

	test('in effect from the lead-in snapshot or when they appear, until a snapshot lacks them', () => {
		const snaps: AlertSnapshot[] = [
			{ polledAt: H - 3000, alerts: [] },
			{ polledAt: H - 600, alerts: [a] }, // the lead-in: `a` was in effect at the hour's start
			{ polledAt: H + 300, alerts: [a, a, b] }, // NJT repeats entities
			{ polledAt: H + 1200, alerts: [b2] }, // `a` ends; `b`'s text changes, which makes it a new row
			{ polledAt: H + 2400, alerts: [b2, a] }, // `a` comes back
			{ polledAt: H + 3600, alerts: [] }, // next hour: ignored
		];
		const at = (r: Record<string, unknown>) => [r.alert_id, r.routes, r.description, r.from, r.until];
		expect(rows(alertsTable(snaps, H, H + 3600)).map(at)).toEqual([
			['1', '87', 'Route 87 detoured', H, H + 1200],
			['2', '551,554', 'The 4:40 PM 551 will not operate', H + 300, H + 1200],
			['2', '551', 'The 4:40 PM 551 will not operate due to operator availability', H + 1200, null],
			['1', '87', 'Route 87 detoured', H + 2400, null],
		]);
	});

	test('every column of one row', () => {
		expect(rows(alertsTable([{ polledAt: H + 5, alerts: [b] }], H, H + 3600))).toEqual([{
			alert_id: '2', routes: '551,554', stops: null, trips: null, active_start: 1797800000, active_end: 1797900000, periods: 1,
			cause: 1, effect: 8, header: '551', description: 'The 4:40 PM 551 will not operate', url: null, from: H + 5, until: null,
		}]);
	});
});

describe('tableKey', () => {
	test('one file per table per UTC hour, and back', () => {
		const hour = Date.parse('2026-12-20T21:00:00Z');
		expect(tableKey('predictions', hour + 1234)).toBe('derived/predictions/v1/2026-12-20/21.parquet');
		expect(parseTableKey('derived/predictions/v1/2026-12-20/21.parquet')).toBe(hour);
	});
});

/** An in-memory bucket */
function memStore(objects: Record<string, { uploaded: string; data: Uint8Array }>): Store {
	return {
		async list(prefix) {
			return Object.keys(objects).filter((k) => k.startsWith(prefix)).sort().map((key): Obj => ({ key, uploaded: Date.parse(objects[key].uploaded) }));
		},
		async get(key) {
			if (!objects[key]) throw new Error(`No ${key}`);
			return objects[key].data;
		},
	};
}

describe('buildHour', () => {
	const HOUR = Date.parse('2026-12-20T21:00:00Z');
	const alerts = fixture(ALERT_FILE);
	const noAlerts = alerts.subarray(0, alerts.length - parseHeader(alerts).body.length);
	const zip = new Uint8Array([0x50, 0x4b]);
	const objects: Record<string, { uploaded: string; data: Uint8Array }> = {
		'static/bus-g2/20261218-1523-B.zip': { uploaded: '2026-12-19T21:07:44Z', data: zip },
		'static/bus-g2/20261220-2101-B.zip': { uploaded: '2026-12-20T21:01:00Z', data: zip },
		// Trip snapshots are placed by the hour of their name (their header time): the first is the hour before's
		'wal/trips/2026-12-20/205950Z-00000000.pb': { uploaded: '2026-12-20T21:00:01Z', data: fixture(TRIP_FILES[0]) },
		...Object.fromEntries(TRIP_FILES.map((f) => [`wal/trips/2026-12-20/${f.split('-').slice(2).join('-')}`, { uploaded: '2026-12-20T21:05:00Z', data: fixture(f) }])),
		// Alert snapshots are placed by when they were polled, since their header time can be old
		'wal/alerts/2026-12-20/054714Z-fba294ac.pb': { uploaded: '2026-12-20T20:30:00Z', data: alerts },
		'wal/alerts/2026-12-20/195000Z-11111111.pb': { uploaded: '2026-12-20T21:20:00Z', data: noAlerts },
		'wal/alerts/2026-12-20/214000Z-22222222.pb': { uploaded: '2026-12-20T21:40:00Z', data: alerts },
		'wal/alerts/2026-12-20/220500Z-33333333.pb': { uploaded: '2026-12-20T22:05:00Z', data: noAlerts },
	};
	const store = memStore(objects);

	test('the G2 version in effect: the latest stored before, else the first', async () => {
		const at = await versionsAt(store);
		expect([at(Date.parse('2026-12-19T20:40:00Z')), at(Date.parse('2026-12-20T21:00:59Z')), at(Date.parse('2026-12-20T21:01:00Z'))])
			.toEqual(['20261218-1523-B', '20261218-1523-B', '20261220-2101-B']);
	});

	test('one hour of each table', async () => {
		const built = await buildHour(store, HOUR, await versionsAt(store));
		expect({ inputs: built.inputs, rows: built.rows }).toEqual({
			inputs: { trips: 3, tripBytes: TRIP_FILES.reduce((n, f) => n + fixture(f).length, 0), alerts: 3 },
			rows: { trips: 3, stop_times: 7, predictions: 13, alerts: 6 },
		});
		const read = async (name: 'trips' | 'alerts') => {
			const buf = built.tables[name]!;
			return parquetReadObjects({ file: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer });
		};
		// The trip was last seen at 21:02:20, after the new version was stored
		expect((await read('trips')).map((r) => [r.trip_id, r.feed_version])).toEqual([
			['26920307', '20261220-2101-B'], ['27048074', '20261220-2101-B'], ['27048075', '20261220-2101-B'],
		]);
		const H = HOUR / 1000;
		expect((await read('alerts')).map((r) => [r.alert_id, r.from, r.until])).toEqual([
			['58899', H, H + 1200], ['58900', H, H + 1200], ['58901', H, H + 1200],
			['58899', H + 2400, null], ['58900', H + 2400, null], ['58901', H + 2400, null],
		]);
	});

	test('the same tables when every hour of snapshots is bundled', async () => {
		const bundled: Record<string, { uploaded: string; data: Uint8Array }> = {};
		const hours = new Map<string, Snapshot[]>();
		for (const [key, { uploaded, data }] of Object.entries(objects)) {
			if (!key.startsWith('wal/')) {
				bundled[key] = objects[key];
				continue;
			}
			const { hour } = parseWalKey(key);
			const feed = key.split('/')[1] as Feed;
			const bundle = bundleKey(feed, hour);
			hours.set(bundle, [...(hours.get(bundle) ?? []), { key, data, uploaded: Date.parse(uploaded), customMetadata: {} }]);
		}
		for (const [key, snapshots] of hours) {
			const writer = new BundleWriter();
			for (const s of snapshots) await writer.add(s);
			bundled[key] = { uploaded: '2026-12-24T00:00:00Z', data: await writer.finish() };
		}
		expect(Object.keys(bundled).filter((k) => k.startsWith('wal/')).sort()).toEqual([
			'wal/alerts/2026-12-20/05.tar.zst', 'wal/alerts/2026-12-20/19.tar.zst', 'wal/alerts/2026-12-20/21.tar.zst', 'wal/alerts/2026-12-20/22.tar.zst',
			'wal/trips/2026-12-20/20.tar.zst', 'wal/trips/2026-12-20/21.tar.zst',
		]);
		const versionAt = await versionsAt(store);
		expect(await buildHour(memStore(bundled), HOUR, versionAt)).toEqual(await buildHour(store, HOUR, versionAt));
	});
});

describe('unbuilt', () => {
	test('finished hours not yet built, oldest first', () => {
		const h = (s: string) => Date.parse(`${s}:00:00Z`);
		expect(unbuilt(new Set([h('2026-12-20T19')]), h('2026-12-20T18') + 5, h('2026-12-20T22') + 5 * 60_000)).toEqual([
			h('2026-12-20T18'), h('2026-12-20T20'), h('2026-12-20T21'),
		]);
	});
});
