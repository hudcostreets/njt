import { describe, expect, test } from 'vitest';
import { type Snapshot as Full } from '../lib/bundle';
import { walGet, walList, walRead } from '../lib/wal';
import { trackHour } from '../tracks/index';
import { memStore, storeOf, tripSnapshots } from './helpers';

const all = async <T>(gen: AsyncIterable<T>): Promise<T[]> => {
	const out: T[] = [];
	for await (const x of gen) out.push(x);
	return out;
};

const H = Date.parse('2026-12-20T21:00:00Z');
const at = (s: string) => Date.parse(`2026-12-20T${s}Z`);

/** A snapshot named for `time` (`HH:MM:SS`), with some bytes */
const snap = (feed: string, time: string, n: number): Full => ({
	key: `wal/${feed}/2026-12-20/${time.replaceAll(':', '')}Z-${n.toString(16).padStart(8, '0')}.pb`,
	data: new Uint8Array([n, n + 1, n + 2]),
	uploaded: at(time) + 5000,
	customMetadata: { header_ts: `${at(time) / 1000}` },
	contentType: 'application/x-protobuf',
});
const plain = ({ key, uploaded, data }: Full) => ({ key, uploaded, data });

describe('walRead', () => {
	// Three hours; reads start and end mid-hour
	const snapshots = ['20:55:00', '20:59:59', '21:00:00', '21:30:00', '21:59:59', '22:00:00', '22:10:00'].map((t, i) => snap('trips', t, i));
	const from = at('20:59:00');
	const to = at('22:05:00');
	const expected = snapshots.slice(1, 6).map(plain);

	test('single snapshots, in a range', async () => {
		expect(await all(walRead(await storeOf(snapshots), 'trips', from, to))).toEqual(expected);
	});

	test('the same, whichever hours are bundled', async () => {
		for (const hours of [[H], [H - 3_600_000, H, H + 3_600_000], [H + 3_600_000]]) {
			const store = await storeOf(snapshots, hours.map((hour) => ({ feed: 'trips', hour })));
			expect(await all(walRead(store, 'trips', from, to))).toEqual(expected);
		}
	});

	test('a bundled hour with a late snapshot, and one also still single', async () => {
		const store = await storeOf(snapshots, [{ feed: 'trips', hour: H }]);
		const late = snap('trips', '21:15:00', 99);
		const objects = new Map<string, { uploaded: number; data: Uint8Array }>();
		for (const { key, uploaded } of await store.list('wal/')) objects.set(key, { uploaded, data: await store.get(key) });
		objects.set(late.key, { uploaded: late.uploaded, data: late.data });
		// The compactor wrote the bundle, then stopped before deleting this
		objects.set(snapshots[3].key, { uploaded: snapshots[3].uploaded, data: snapshots[3].data });
		expect(await all(walRead(memStore(objects), 'trips', from, to))).toEqual([...expected.slice(0, 2), plain(late), ...expected.slice(2)]);
	});
});

describe('walList', () => {
	test('lists single snapshots, and reads bundled ones; `walGet` reads either', async () => {
		const snapshots = ['20:30:00', '21:10:00', '21:40:00'].map((t, i) => snap('alerts', t, i));
		const store = await storeOf(snapshots, [{ feed: 'alerts', hour: H }]);
		const listed = await walList(store, 'alerts', at('20:00:00'), at('22:00:00'));
		expect(listed).toEqual([
			{ key: snapshots[0].key, uploaded: snapshots[0].uploaded },
			plain(snapshots[1]),
			plain(snapshots[2]),
		]);
		expect(await all(walGet(store, [listed[2], listed[0]]))).toEqual([plain(snapshots[2]), plain(snapshots[0])]);
	});
});

describe('readers give the same from single and bundled snapshots', () => {
	test('trip fixtures', async () => {
		const snapshots = tripSnapshots();
		const [single, bundled] = await Promise.all([storeOf(snapshots), storeOf(snapshots, [{ feed: 'trips', hour: H }])]);
		expect(await all(walRead(bundled, 'trips', H, H + 3_600_000))).toEqual(snapshots.map(plain));
		expect(await all(walRead(single, 'trips', H, H + 3_600_000))).toEqual(snapshots.map(plain));
	});

	test('tracks (`trackHour`)', async () => {
		const utf8 = (s: string): number[] => [...new TextEncoder().encode(s)];
		const varint = (n: number): number[] => {
			const out: number[] = [];
			for (; n >= 128; n = Math.floor(n / 128)) out.push((n % 128) | 128);
			return [...out, n];
		};
		const bytes = (num: number, payload: number[]): number[] => [(num << 3) | 2, ...varint(payload.length), ...payload];
		const float = (num: number, value: number): number[] => [(num << 3) | 5, ...new Uint8Array(new Float32Array([value]).buffer)];
		// A bus on route 87 going north, reported every 30 s from 20:56 to 22:02
		const snapshots: Full[] = [];
		for (let t = at('20:56:00') / 1000, i = 0; t <= at('22:02:00') / 1000; t += 30, i++) {
			const trip = bytes(1, [...bytes(1, utf8('26921041')), ...bytes(2, utf8('20:30:00')), ...bytes(5, utf8('87'))]);
			const position = bytes(2, [...float(1, 40.7 + i / 2000), ...float(2, -74.05)]);
			const vehicle = bytes(4, [...trip, ...position, 0x28, ...varint(t), ...bytes(8, bytes(1, utf8('5712')))]);
			const data = new Uint8Array([...bytes(1, [0x18, ...varint(t)]), ...bytes(2, [...bytes(1, utf8('a')), ...vehicle])]);
			const time = new Date(t * 1000).toISOString().slice(11, 19);
			snapshots.push({ ...snap('vehicles', time, i), data });
		}
		const hours = [H - 3_600_000, H, H + 3_600_000].map((hour) => ({ feed: 'vehicles' as const, hour }));
		const [single, bundled] = await Promise.all([storeOf(snapshots), storeOf(snapshots, hours)]);
		const built = await trackHour(single, H);
		// 20:56:00 (from 5 min before the hour) to 22:01:00 (to 90 s after), and a bus in each five minutes
		expect([built.snapshots, built.counts]).toEqual([131, Array(12).fill(1)]);
		expect(await trackHour(bundled, H)).toEqual(built);
		// And the hour so far
		expect(await trackHour(bundled, H, at('21:20:00'))).toEqual(await trackHour(single, H, at('21:20:00')));
	});
});
