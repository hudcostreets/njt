import { describe, expect, test } from 'vitest';
import type { Fix } from '../lib/gtfsrt';
import { bytesSource, GtfsZip } from '../lib/gtfs';
import { decodePolyline, encodePolyline, matchShape, Shape, snapTrack, versionsFor } from '../lib/shapes';
import { type Point, TrackBuilder } from '../lib/tracks';
import { buildShapes } from '../schedule/build';
import { makeZip } from './make-zip';

const { cos, PI, round } = Math;

// Meters east (x) and north (y) of a point in Jersey City, and back
const LAT0 = 40.72;
const LON0 = -74.05;
const KX = cos((LAT0 * PI) / 180) * 111_320;
const ll = (x: number, y: number): [number, number] => [LAT0 + y / 111_320, LON0 + x / KX];
const shapeOf = (...xy: [number, number][]): Shape => {
	const pts = xy.map(([x, y]) => ll(x, y));
	return new Shape(pts.map((p) => p[0]), pts.map((p) => p[1]));
};
const pings = (...p: [t: number, x: number, y: number][]): Point[] => p.map(([t, x, y]) => [t, ...ll(x, y)]);
/** Points back in meters, to the decimeter */
const meters = (points: readonly Point[]): [number, number, number][] =>
	points.map(([t, lat, lon]) => [t, round(((lon - LON0) * KX) * 10) / 10 + 0, round(((lat - LAT0) * 111_320) * 10) / 10 + 0]);

describe('polylines', () => {
	test("encode Google's example", () => {
		expect(encodePolyline([38.5, 40.7, 43.252], [-120.2, -120.95, -126.453])).toBe('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
	});

	test('decode it back', () => {
		const { lat, lon } = decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
		expect([[...lat], [...lon]]).toEqual([[38.5, 40.7, 43.252], [-120.2, -120.95, -126.453]]);
	});
});

describe('snapTrack', () => {
	// East 200 m, then north 200 m
	const L = shapeOf([0, 0], [200, 0], [200, 200]);

	test('goes around a corner, at a steady speed from one report to the next', () => {
		// 100 m along, then 300 m along: the corner, 200 m along, is half way
		expect(meters(snapTrack(pings([0, 100, 3], [20, 203, 100]), L))).toEqual([
			[0, 100, 0],
			[10, 200, 0],
			[20, 200, 100],
		]);
	});

	test('leaves a report off the shape where it was, and starts again after it', () => {
		const straight = shapeOf([0, 0], [1000, 0]);
		expect(meters(snapTrack(pings([0, 100, 2], [10, 200, 2], [20, 300, 120], [30, 400, -3], [40, 500, 3]), straight))).toEqual([
			[0, 100, 0],
			[10, 200, 0],
			[20, 300, 120],
			[30, 400, 0],
			[40, 500, 0],
		]);
	});

	test('leaves one report near the shape between two off it', () => {
		const straight = shapeOf([0, 0], [1000, 0]);
		expect(meters(snapTrack(pings([0, 100, 90], [10, 200, 5], [20, 300, 90]), straight))).toEqual([
			[0, 100, 90],
			[10, 200, 5],
			[20, 300, 90],
		]);
	});

	test('follows a street that the shape uses both ways, onto the right side as the bus comes back', () => {
		// North 500 m, across 10 m, south 500 m
		const back = shapeOf([0, 0], [0, 500], [10, 500], [10, 0]);
		const track = pings([0, 3, 100], [10, 3, 200], [20, 3, 300], [30, 3, 400], [40, 3, 470], [60, 7, 420], [70, 7, 320], [80, 7, 220]);
		expect(matchShape(track, back).d.map((d) => (d === null ? null : round(d)))).toEqual([100, 200, 300, 400, 470, 590, 690, 790]);
		expect(meters(snapTrack(track, back))).toEqual([
			[0, 0, 100],
			[10, 0, 200],
			[20, 0, 300],
			[30, 0, 400],
			[40, 0, 470],
			[45, 0, 500],
			[47, 10, 500],
			[60, 10, 420],
			[70, 10, 320],
			[80, 10, 220],
		]);
	});

	test('leaves a bus on a road beside the shape where it was', () => {
		const straight = shapeOf([0, 0], [1000, 0]);
		expect(meters(snapTrack(pings([0, 100, 30], [10, 200, 28], [20, 300, 31], [30, 400, 29]), straight))).toEqual([
			[0, 100, 30],
			[10, 200, 28],
			[20, 300, 31],
			[30, 400, 29],
		]);
	});

	test('moves one stray report onto the shape, but not two in a row', () => {
		const straight = shapeOf([0, 0], [1000, 0]);
		expect(meters(snapTrack(pings([0, 100, 2], [10, 200, 25], [20, 300, 2], [30, 400, 20], [40, 500, 22], [50, 600, 2], [60, 700, 3]), straight))).toEqual([
			[0, 100, 0],
			[10, 200, 0],
			[20, 300, 0],
			[30, 400, 20],
			[40, 500, 22],
			[50, 600, 0],
			[60, 700, 0],
		]);
	});

	test("doesn't go back along the shape for GPS jitter", () => {
		const straight = shapeOf([0, 0], [1000, 0]);
		expect(meters(snapTrack(pings([0, 100, 2], [10, 110, 2], [20, 95, 2], [30, 130, 2]), straight))).toEqual([
			[0, 100, 0],
			[10, 110, 0],
			[20, 110, 0],
			[30, 130, 0],
		]);
	});
});

describe('TrackBuilder with shapes', () => {
	const L = shapeOf([0, 0], [200, 0], [200, 200]);
	const HOUR = 1797717600;
	const fix = (t: number, x: number, y: number, trip = '26921041'): Fix => {
		const [lat, lon] = ll(x, y);
		return { vehicle: '5712', route: '87', trip, start: '16:30:00', t: HOUR + t, lat, lon };
	};
	const build = (lookup?: { shape(trip: string): Shape | undefined }) => {
		const b = new TrackBuilder(HOUR, lookup);
		for (const f of [fix(0, 100, 3), fix(20, 203, 100), fix(40, 203, 160)]) b.add(f.t, [f]);
		return { tracks: [...b.tracks()].map((t) => ({ ...t, points: meters(t.points.map(([t, lat, lon]) => [t - HOUR, lat, lon])) })), snapped: b.snapped };
	};

	test("draws a trip along its shape's corner, and simplifies it as before", () => {
		// The bus slows after 20 s, so that report stays
		expect(build({ shape: (trip) => (trip === '26921041' ? L : undefined) })).toEqual({
			tracks: [{ vehicle: '5712', route: '87', start: '16:30:00', trip: '26921041', points: [[0, 100, 0], [10, 200, 0], [20, 200, 100], [40, 200, 160]] }],
			snapped: { yes: 1, no: 0 },
		});
	});

	test('leaves a trip with no shape as it was', () => {
		const plain = build();
		expect(plain).toEqual({
			tracks: [{ vehicle: '5712', route: '87', start: '16:30:00', trip: '26921041', points: [[0, 100, 3], [20, 203, 100], [40, 203, 160]] }],
			snapped: { yes: 0, no: 0 },
		});
		expect(build({ shape: () => undefined })).toEqual({ tracks: plain.tracks, snapped: { yes: 0, no: 1 } });
	});
});

describe('buildShapes', () => {
	test('simplifies each shape in sequence order, and keeps the trips whose shape it has', async () => {
		const csv = (rows: string[]) => new TextEncoder().encode(`${rows.join('\n')}\n`);
		const zip = await GtfsZip.open(bytesSource(await makeZip([
			// `a` is listed out of order, and its middle point is in line with the others
			['shapes.txt', csv(['shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence', 'a,40.7002,-74.05,3', 'a,40.7,-74.05,1', 'a,40.7001,-74.05,2', 'b,40.71,-74.06,1', 'b,40.71,-74.05,2'])],
			['trips.txt', csv(['trip_id,route_id,shape_id', '1,87,a', '2,87,b', '3,87,', '4,87,c'])],
		])));
		expect(await buildShapes(zip)).toEqual({
			tolerance: 2,
			shapes: { a: encodePolyline([40.7, 40.7002], [-74.05, -74.05]), b: encodePolyline([40.71, 40.71], [-74.06, -74.05]) },
			trips: { 1: 'a', 2: 'b' },
		});
	});
});

describe('versionsFor', () => {
	const versions = [
		{ version: 'v1', stored: Date.parse('2026-12-19T21:07:49Z') },
		{ version: 'v2', stored: Date.parse('2026-12-24T05:07:48Z') },
		{ version: 'v0', stored: Date.parse('2026-12-10T00:00:00Z') },
	];

	test('the newest stored by the end of the hour, then older, then newer', () => {
		expect(versionsFor(versions, Date.parse('2026-12-22T22:00:00Z'))).toEqual(['v1', 'v0', 'v2']);
		expect(versionsFor(versions, Date.parse('2026-12-24T04:00:00Z'))).toEqual(['v1', 'v0', 'v2']);
		expect(versionsFor(versions, Date.parse('2026-12-24T05:00:00Z'))).toEqual(['v2', 'v1', 'v0']);
		expect(versionsFor(versions, Date.parse('2026-12-01T00:00:00Z'))).toEqual(['v0', 'v1', 'v2']);
	});
});
