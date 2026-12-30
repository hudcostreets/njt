/**
 * Bus movement, compact enough to animate in a browser: one file per UTC hour, built from that hour's `vehicles`
 * snapshots by `../tracks`, and drawn by the site's `/replay` page (which imports `decodeTracks`).
 *
 * A file also holds the minutes just before and after its hour (`LEAD_S`, `TAIL_S`), so a player needs only the file
 * for the moment it's showing: trails reach back into the lead, and buses keep moving up to the hour's end.
 *
 * Layout: `NJTT`, u32 (little-endian) length of a JSON `Header`, the header, then all tracks' points as varints:
 * every Δt (seconds), then every Δlat, then every Δlon (zigzag, 1e-5°, about a meter). Each track starts from
 * `header.from` and `ORIGIN`. Stored gzipped.
 */
import type { Fix } from './gtfsrt';
import { type Shape, snapTrack } from './shapes';

const { cos, hypot, PI, round } = Math;

export const HOUR_S = 3600;
export const LEAD_S = 300;
export const TAIL_S = 90;
/** Counts of buses, for the site's timeline, are averages over bins this long */
export const BIN_S = 300;
/**
 * What a built hour's file was made with (its `rev` metadata): files without it, or with an older one, are built again.
 * 2: tracks follow their trips' shapes (`shapes.ts`).
 * 3: each track names its trip (`trip_id`), so it can be matched to the trip's shape after the fact.
 */
export const TRACKS_REV = 3;

/** A bus that goes quiet for longer than this disappears, rather than gliding to wherever it turns up */
const MAX_GAP_S = 150;
/** Faster than a bus on a highway (78 mph): either GPS was frozen until now, as in the Lincoln Tunnel, or it's an error */
const FAST = 35;
/** Never real (123 mph), even allowing for report times that are several seconds off */
const IMPOSSIBLE = 55;
/** GPS wobble moves a parked bus less than this */
const JUMP_M = 300;
const STILL_M = 15;
/** Points are dropped if the bus would still be drawn within this far of where it was, when it was */
const TOLERANCE_M = 10;

const SCALE = 1e5;
const ORIGIN = { lat: 40, lon: -74 };
const M_PER_DEG = 111_320;

/** [epoch seconds, lat, lon], then anything that should travel with it */
export type Point = readonly [t: number, lat: number, lon: number, ...rest: unknown[]];

export interface Track {
	vehicle: string;
	route: string;
	/** The trip's scheduled start, `HH:MM:SS` */
	start: string;
	/** The trip's `trip_id` */
	trip: string;
	points: Point[];
}

interface Header {
	/** Epoch seconds that the points' times count from */
	from: number;
	/** [vehicle, route, start, number of points, trip]; files before `TRACKS_REV` 3 have no trip */
	tracks: [string, string, string, number, string?][];
}

export const meters = ([, lat1, lon1]: Point, [, lat2, lon2]: Point): number =>
	hypot((lon2 - lon1) * cos((lat1 * PI) / 180), lat2 - lat1) * M_PER_DEG;

/** Split one vehicle's reports where it can't be followed, and repair what GPS got wrong */
export function cleanRuns<P extends Point>(points: P[]): P[][] {
	const runs: P[][] = [];
	let run: P[] = [];
	const speed = (a: Point, b: Point): number => meters(a, b) / (b[0] - a[0]);
	for (let i = 0; i < points.length; i++) {
		const p = points[i];
		const last = run[run.length - 1];
		if (last && p[0] - last[0] > MAX_GAP_S) {
			runs.push(run);
			run = [];
		} else if (last && meters(last, p) > JUMP_M && speed(last, p) > FAST) {
			// Frozen, then a leap: it was moving all along, so drop the repeats of where it froze
			let held = run.length - 1;
			while (held > 0 && meters(run[held - 1], last) < STILL_M) held--;
			if (speed(run[held], p) <= IMPOSSIBLE) {
				run.length = held + 1;
			} else {
				const next = points[i + 1];
				// One stray point
				if (next && next[0] - last[0] <= MAX_GAP_S && speed(last, next) <= FAST) continue;
				runs.push(run);
				run = [];
			}
		}
		run.push(p);
	}
	if (run.length) runs.push(run);
	return runs.filter((r) => r.length > 1);
}

/** Douglas-Peucker in space and time: what's kept, played back at constant speed between points, stays within
 *  `TOLERANCE_M` of every report */
export function simplify<P extends Point>(points: P[]): P[] {
	const keep = new Uint8Array(points.length);
	keep[0] = keep[points.length - 1] = 1;
	const stack: [number, number][] = [[0, points.length - 1]];
	while (stack.length) {
		const [i, j] = stack.pop()!;
		const a = points[i];
		const b = points[j];
		let worst = TOLERANCE_M;
		let at = -1;
		for (let k = i + 1; k < j; k++) {
			const f = (points[k][0] - a[0]) / (b[0] - a[0]);
			const off = meters([0, a[1] + f * (b[1] - a[1]), a[2] + f * (b[2] - a[2])], points[k]);
			if (off > worst) {
				worst = off;
				at = k;
			}
		}
		if (at > 0) {
			keep[at] = 1;
			stack.push([i, at], [at, j]);
		}
	}
	return points.filter((_, i) => keep[i]);
}

interface Trip { route: string; trip: string; start: string }
type TripPoint = readonly [t: number, lat: number, lon: number, trip: Trip];

/** One vehicle's reports, packed: a weekday rush hour has ~400k, and a Worker 128 MB */
class Reports {
	private data = new Float64Array(3 * 64);
	private n = 0;
	/** Each trip, and the index of its first report */
	private trips: { at: number; trip: Trip }[] = [];

	add({ t, lat, lon, route, trip, start }: Fix): void {
		// Until a bus reports again, snapshots repeat its last report
		if (this.n && t <= this.data[3 * (this.n - 1)]) return;
		if (3 * this.n === this.data.length) {
			const grown = new Float64Array(2 * this.data.length);
			grown.set(this.data);
			this.data = grown;
		}
		this.data.set([t, lat, lon], 3 * this.n);
		const last = this.trips[this.trips.length - 1]?.trip;
		if (last?.trip !== trip || last.route !== route) this.trips.push({ at: this.n, trip: { route, trip, start } });
		this.n++;
	}

	points(): TripPoint[] {
		return this.trips.flatMap(({ at, trip }, i) => {
			const end = this.trips[i + 1]?.at ?? this.n;
			return Array.from({ length: end - at }, (_, k): TripPoint => {
				const j = 3 * (at + k);
				return [this.data[j], this.data[j + 1], this.data[j + 2], trip];
			});
		});
	}
}

/** Each trip's shape, if it has one (`shapes.ts`' `Shapes`) */
export interface ShapeLookup {
	shape(trip: string): Shape | undefined;
}

/** Collects one hour's snapshots, oldest first */
export class TrackBuilder {
	private vehicles = new Map<string, Reports>();
	private seen = Array.from({ length: HOUR_S / BIN_S }, () => ({ snapshots: 0, buses: 0 }));
	/** Tracks drawn along their trip's shape, and not (no shape known), for logs */
	readonly snapped = { yes: 0, no: 0 };

	private hour: number;
	private shapes?: ShapeLookup;

	/** `hour`: epoch seconds. With `shapes`, tracks follow their trips' shapes between reports. */
	constructor(hour: number, shapes?: ShapeLookup) {
		this.hour = hour;
		this.shapes = shapes;
	}

	add(headerTs: number, fixes: Iterable<Fix>): void {
		let buses = 0;
		for (const fix of fixes) {
			buses++;
			if (fix.t < this.hour - LEAD_S) continue;
			let reports = this.vehicles.get(fix.vehicle);
			if (!reports) this.vehicles.set(fix.vehicle, (reports = new Reports()));
			reports.add(fix);
		}
		const bin = this.seen[Math.floor((headerTs - this.hour) / BIN_S)];
		if (bin) {
			bin.snapshots++;
			bin.buses += buses;
		}
	}

	/** Average buses on the road in each `BIN_S` of the hour; null where there are no snapshots */
	counts(): (number | null)[] {
		return this.seen.map(({ snapshots, buses }) => (snapshots ? round(buses / snapshots) : null));
	}

	/** One at a time, to save memory */
	*tracks(): Generator<Track> {
		for (const vehicle of [...this.vehicles.keys()].sort()) {
			for (const run of cleanRuns(this.vehicles.get(vehicle)!.points())) {
				// One track per trip, each running on to the next one's first point
				for (let i = 0; i < run.length - 1; ) {
					const { route, start, trip } = run[i][3];
					let j = i + 1;
					while (j < run.length - 1 && run[j][3] === run[i][3]) j++;
					const points = run.slice(i, j + 1);
					const shape = this.shapes && trip ? this.shapes.shape(trip) : undefined;
					if (this.shapes) this.snapped[shape ? 'yes' : 'no']++;
					const kept = simplify(shape ? snapTrack(points, shape) : points);
					yield { vehicle, route, start, trip, points: kept.map(([t, lat, lon]) => [t, lat, lon]) };
					i = j;
				}
			}
		}
	}
}

const MAGIC = 0x54544a4e; // 'NJTT'

class Varints {
	private buf = new Uint8Array(1 << 16);
	private n = 0;

	add(value: number): void {
		if (this.n + 5 > this.buf.length) {
			const grown = new Uint8Array(2 * this.buf.length);
			grown.set(this.buf);
			this.buf = grown;
		}
		for (; value > 0x7f; value >>>= 7) this.buf[this.n++] = (value & 0x7f) | 0x80;
		this.buf[this.n++] = value;
	}

	addSigned(value: number): void {
		this.add(value < 0 ? -2 * value - 1 : 2 * value);
	}

	bytes(): Uint8Array {
		return this.buf.subarray(0, this.n);
	}
}

export function encodeTracks(tracks: Iterable<Track>, from: number): Uint8Array {
	const header: Header = { from, tracks: [] };
	const columns = [new Varints(), new Varints(), new Varints()] as const;
	for (const { vehicle, route, start, trip, points } of tracks) {
		header.tracks.push([vehicle, route, start, points.length, trip]);
		let last = [from, 0, 0];
		for (const [t, lat, lon] of points) {
			if (t < last[0]) throw new Error(`Time went backwards: ${t} after ${last[0]}`);
			const next = [t, round((lat - ORIGIN.lat) * SCALE), round((lon - ORIGIN.lon) * SCALE)];
			columns[0].add(next[0] - last[0]);
			columns[1].addSigned(next[1] - last[1]);
			columns[2].addSigned(next[2] - last[2]);
			last = next;
		}
	}
	const json = new TextEncoder().encode(JSON.stringify(header));
	const prefix = new Uint8Array(8);
	new DataView(prefix.buffer).setUint32(0, MAGIC, true);
	new DataView(prefix.buffer).setUint32(4, json.length, true);
	const parts = [prefix, json, ...columns.map((c) => c.bytes())];
	const buf = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
	let pos = 0;
	for (const part of parts) {
		buf.set(part, pos);
		pos += part.length;
	}
	return buf;
}

/** Flat arrays, as WebGL wants them */
export interface DecodedTracks {
	/** Epoch seconds that `times` count from */
	from: number;
	vehicles: string[];
	routes: string[];
	starts: string[];
	/** Each track's `trip_id`; null in files from before `TRACKS_REV` 3 */
	trips: (string | null)[];
	/** Track `i`'s points are `offsets[i]` to `offsets[i + 1]` */
	offsets: Uint32Array;
	times: Float32Array;
	/** lon, lat, lon, lat… */
	positions: Float64Array;
}

export function decodeTracks(buf: Uint8Array): DecodedTracks {
	const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	if (buf.length < 8 || view.getUint32(0, true) !== MAGIC) throw new Error('Not a tracks file');
	let pos = 8 + view.getUint32(4, true);
	const { from, tracks } = JSON.parse(new TextDecoder().decode(buf.subarray(8, pos))) as Header;
	const offsets = new Uint32Array(tracks.length + 1);
	tracks.forEach(([, , , n], i) => { offsets[i + 1] = offsets[i] + n; });
	const total = offsets[tracks.length];
	const times = new Float32Array(total);
	const positions = new Float64Array(2 * total);
	const varint = (): number => {
		let value = 0;
		for (let shift = 0; ; shift += 7) {
			if (pos >= buf.length) throw new Error('Truncated tracks file');
			const byte = buf[pos++];
			value |= (byte & 0x7f) << shift;
			if (byte < 0x80) return value >>> 0;
		}
	};
	for (let i = 0; i < tracks.length; i++) {
		let t = 0;
		for (let k = offsets[i]; k < offsets[i + 1]; k++) times[k] = t += varint();
	}
	for (const [axis, origin] of [[1, ORIGIN.lat], [0, ORIGIN.lon]] as const) {
		for (let i = 0; i < tracks.length; i++) {
			let q = 0;
			for (let k = offsets[i]; k < offsets[i + 1]; k++) {
				const z = varint();
				q += z & 1 ? -((z + 1) / 2) : z / 2;
				positions[2 * k + axis] = origin + q / SCALE;
			}
		}
	}
	if (pos !== buf.length) throw new Error(`${buf.length - pos} bytes left over`);
	return {
		from,
		vehicles: tracks.map((t) => t[0]),
		routes: tracks.map((t) => t[1]),
		starts: tracks.map((t) => t[2]),
		trips: tracks.map((t) => t[4] ?? null),
		offsets,
		times,
		positions,
	};
}
