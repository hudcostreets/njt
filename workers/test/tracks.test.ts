import { describe, expect, test } from 'vitest';
import { readVehicles, type Fix } from '../lib/gtfsrt';
import { parseTracksKey, tracksKey, walFrom } from '../lib/keys';
import { cleanRuns, decodeTracks, encodeTracks, simplify, TrackBuilder, type Point, type Track } from '../lib/tracks';
import { current, unbuilt, wholeBins } from '../tracks/index';

const utf8 = (s: string): number[] => [...new TextEncoder().encode(s)];
const bytes = (num: number, payload: number[]): number[] => [(num << 3) | 2, payload.length, ...payload];
const float = (num: number, value: number): number[] => [(num << 3) | 5, ...new Uint8Array(new Float32Array([value]).buffer)];
const HEADER = [0x0a, 0x06, 0x18, 0xe4, 0xfc, 0x96, 0xca, 0x06];

describe('readVehicles', () => {
	const trip = bytes(1, [...bytes(1, utf8('26921041')), ...bytes(2, utf8('16:30:00')), ...bytes(5, utf8('87'))]);
	const position = bytes(2, [...float(1, 40.75), ...float(2, -74.0625)]);
	const time = [0x28, 0xe4, 0xfc, 0x96, 0xca, 0x06];
	const vehicle = bytes(8, bytes(1, utf8('5712')));

	test('reads each bus, skipping any without a position', () => {
		const buf = new Uint8Array([
			...HEADER,
			...bytes(2, [...bytes(1, utf8('a')), ...bytes(4, [...trip, ...position, ...time, ...vehicle])]),
			...bytes(2, [...bytes(1, utf8('b')), ...bytes(4, [...trip, ...time, ...vehicle])]),
		]);
		expect([...readVehicles(buf)]).toEqual([
			{ vehicle: '5712', route: '87', trip: '26921041', start: '16:30:00', t: 1766178404, lat: 40.75, lon: -74.0625 },
		]);
	});
});

// About 111 m per .001° of latitude
const north = (...points: [t: number, millidegrees: number][]): Point[] => points.map(([t, d]) => [t, 40.7 + d / 1000, -74.05]);
const times = (runs: Point[][]): number[][] => runs.map((r) => r.map(([t]) => t));

describe('cleanRuns', () => {
	test('splits where a bus went quiet', () => {
		expect(times(cleanRuns(north([0, 0], [16, 1], [300, 2], [316, 3])))).toEqual([[0, 16], [300, 316]]);
	});

	test('spreads a leap over the time GPS was frozen', () => {
		// Frozen at 16 s, then 2.2 km on at 112 s
		expect(times(cleanRuns(north([0, 0], [16, 1], [32, 1], [48, 1], [64, 1], [80, 1], [96, 1], [112, 21], [128, 22])))).toEqual([[0, 16, 112, 128]]);
	});

	test('drops one stray point', () => {
		expect(times(cleanRuns(north([0, 0], [16, 1], [32, 90], [48, 2], [64, 3])))).toEqual([[0, 16, 48, 64]]);
	});

	test('splits at a leap no bus could make', () => {
		expect(times(cleanRuns(north([0, 0], [16, 1], [32, 90], [48, 91])))).toEqual([[0, 16], [32, 48]]);
	});
});

describe('simplify', () => {
	test('keeps only where the speed changes', () => {
		// Steady, then stopped, then steady
		expect(times([simplify(north([0, 0], [10, 1], [20, 2], [30, 2], [40, 2], [50, 3], [60, 4]))])).toEqual([[0, 20, 40, 60]]);
	});
});

const HOUR = 1797717600;

/** The same file as a builder before `TRACKS_REV` 3 wrote it: header entries `[vehicle, route, start, n]` */
function withoutTrips(buf: Uint8Array): Uint8Array {
	const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	const end = 8 + view.getUint32(4, true);
	const header = JSON.parse(new TextDecoder().decode(buf.subarray(8, end))) as { from: number; tracks: unknown[][] };
	const json = new TextEncoder().encode(JSON.stringify({ ...header, tracks: header.tracks.map((t) => t.slice(0, 4)) }));
	const out = new Uint8Array(8 + json.length + buf.length - end);
	out.set(buf.subarray(0, 4));
	new DataView(out.buffer).setUint32(4, json.length, true);
	out.set(json, 8);
	out.set(buf.subarray(end), 8 + json.length);
	return out;
}
const fix = (t: number, millidegrees: number, trip = 'x', route = '87'): Fix =>
	({ vehicle: '5712', route, trip, start: '17:00:00', t: HOUR + t, lat: 40.7 + millidegrees / 1000, lon: -74.05 });

describe('TrackBuilder', () => {
	test('one track per trip, running on to the next one, and average buses per bin', () => {
		const builder = new TrackBuilder(HOUR);
		builder.add(HOUR - 10, [fix(-12, 0)]);
		builder.add(HOUR + 6, [fix(4, 1)]);
		// Repeats the last report
		builder.add(HOUR + 22, [fix(4, 1)]);
		builder.add(HOUR + 38, [fix(36, 4, 'y', '86')]);
		builder.add(HOUR + 310, []);
		builder.add(HOUR + 326, [fix(52, 5, 'y', '86')]);
		const point = (t: number, d: number) => [HOUR + t, 40.7 + d / 1000, -74.05];
		expect({ tracks: [...builder.tracks()], counts: builder.counts() }).toEqual({
			tracks: [
				{ vehicle: '5712', route: '87', start: '17:00:00', trip: 'x', points: [point(-12, 0), point(4, 1), point(36, 4)] },
				{ vehicle: '5712', route: '86', start: '17:00:00', trip: 'y', points: [point(36, 4), point(52, 5)] },
			],
			counts: [1, 1, null, null, null, null, null, null, null, null, null, null],
		});
	});
});

describe('encodeTracks', () => {
	const tracks: Track[] = [
		{ vehicle: '5712', route: '87', start: '17:00:00', trip: '26921041', points: [[HOUR + 5, 40.72345, -74.06789], [HOUR + 905, 40.71, -73.99]] },
		{ vehicle: '1618', route: '504', start: '24:10:00', trip: '26700112', points: [[HOUR, 39.36135, -74.43912], [HOUR + 16, 39.36135, -74.43912]] },
	];
	const decoded = (buf: Uint8Array) => {
		const { times, positions, offsets, ...rest } = decodeTracks(buf);
		return { ...rest, offsets: [...offsets], times: [...times], positions: [...positions].map((x) => +x.toFixed(5)) };
	};
	const expected = {
		from: HOUR,
		vehicles: ['5712', '1618'],
		routes: ['87', '504'],
		starts: ['17:00:00', '24:10:00'],
		trips: ['26921041', '26700112'],
		offsets: [0, 2, 4],
		times: [5, 905, 0, 16],
		positions: [-74.06789, 40.72345, -73.99, 40.71, -74.43912, 39.36135, -74.43912, 39.36135],
	};

	test('round-trips through decodeTracks', () => {
		expect(decoded(encodeTracks(tracks, HOUR))).toEqual(expected);
	});

	test('a file from before trip ids (`TRACKS_REV` 2) decodes, with no trips', () => {
		expect(decoded(withoutTrips(encodeTracks(tracks, HOUR)))).toEqual({ ...expected, trips: [null, null] });
	});

	test('a cut-off file is rejected', () => {
		expect(() => decodeTracks(encodeTracks(tracks, HOUR).slice(0, -1))).toThrow(new Error('Truncated tracks file'));
	});
});

test('keys', () => {
	const ms = Date.parse('2026-12-20T03:00:00Z');
	expect([tracksKey(ms), parseTracksKey(tracksKey(ms)), walFrom('vehicles', ms - 300_000)]).toEqual([
		'derived/tracks/v1/2026-12-20/03.bin.gz', ms, 'wal/vehicles/2026-12-20/025500Z',
	]);
});

test('unbuilt: finished hours without a file', () => {
	const at = (s: string) => Date.parse(`2026-12-20T${s}Z`);
	expect(unbuilt(new Set([at('02:00:00')]), at('01:40:00'), at('05:01:00'))).toEqual([at('01:00:00'), at('03:00:00')]);
});

test('current: the hour going on, once five minutes of it have passed', () => {
	const at = (s: string) => Date.parse(`2026-12-20T${s}Z`);
	expect([at('05:00:00'), at('05:04:59'), at('05:05:00'), at('05:59:59')].map(current)).toEqual([null, null, at('05:00:00'), at('05:00:00')]);
});

test('wholeBins: an hour so far counts only the five minutes that are over', () => {
	const at = (s: string) => Date.parse(`2026-12-20T${s}Z`);
	const counts = [10, 11, 12, null, null, null, null, null, null, null, null, null];
	expect(wholeBins(counts, at('05:00:00'), at('05:10:02'))).toEqual([10, 11, null, null, null, null, null, null, null, null, null, null]);
	expect(wholeBins(counts, at('05:00:00'), at('05:15:00'))).toEqual(counts);
});
