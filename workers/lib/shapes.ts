/**
 * Bus routes' shapes, so tracks (`tracks.ts`) can follow the streets a bus drove between its reports instead of
 * cutting straight across corners.
 *
 * Product (`buildShapes` in `../schedule/build.ts`, one per G2 bus schedule version, at `shapesKey(version)`): every
 * shape in `shapes.txt`, simplified to `TOLERANCE_M` and encoded as a Google polyline (1e-5°), and each trip's shape.
 *
 * Snapping (`snapTrack`): each report is placed at a distance along its trip's shape, by a Viterbi pass over the
 * places the shape comes within `RADIUS_M` of it. Moving from one place to the next should take about as far along
 * the shape as the reports are apart, and never more than a bus can go, so a shape that loops or uses a street twice
 * resolves to the pass the bus was on. Reports along the shape are moved onto it, with the shape's corners between
 * them; reports away from it (a detour) are left as they were.
 */
import { parseShapesKey, SHAPES_PREFIX, shapesKey } from './keys';
import type { Point } from './tracks';

/** Where G2 bus schedule versions are stored */
export const BUS_STATIC = 'static/bus-g2/';

const { abs, cos, floor, hypot, max, min, PI, round } = Math;

/** Shapes are simplified to within this */
export const TOLERANCE_M = 2;
/** A report this close to its trip's shape may be on it: GPS strays this far now and then */
export const RADIUS_M = 35;
/**
 * GPS puts a bus on its route within this, nearly always (half of reports within 3.4 m, 90% within 11 m). A chain of
 * reports half of which are further off, or with two in a row further off, is on a road beside the shape's.
 */
export const CLOSE_M = 15;
/** GPS can put a stopped bus this far back along its shape */
const BACK_M = 25;
/** As fast as a bus goes (`tracks.ts`' FAST, 78 mph) */
const MAX_SPEED = 35;
const SLACK_M = 2 * RADIUS_M;
const M_PER_DEG = 111_320;
const PRECISION = 1e5;

/** One schedule version's shapes, as stored */
export interface ShapesProduct {
	about: string;
	schedule: { feed: string; version: string; key: string; published: string; stored: string };
	/** Each shape was simplified to within this many meters */
	tolerance: number;
	/** `shape_id` → Google encoded polyline (lat, lon; precision 1e-5) */
	shapes: Record<string, string>;
	/** `trip_id` → `shape_id` */
	trips: Record<string, string>;
}

export function encodePolyline(lat: ArrayLike<number>, lon: ArrayLike<number>): string {
	let out = '';
	let plat = 0;
	let plon = 0;
	const put = (delta: number) => {
		let v = delta < 0 ? ~(delta << 1) : delta << 1;
		for (; v >= 0x20; v >>= 5) out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
		out += String.fromCharCode(v + 63);
	};
	for (let i = 0; i < lat.length; i++) {
		const a = round(lat[i] * PRECISION);
		const b = round(lon[i] * PRECISION);
		put(a - plat);
		put(b - plon);
		plat = a;
		plon = b;
	}
	return out;
}

export function decodePolyline(s: string): { lat: Float64Array; lon: Float64Array } {
	const lat: number[] = [];
	const lon: number[] = [];
	let pos = 0;
	const take = (): number => {
		let shift = 0;
		let v = 0;
		for (;;) {
			const b = s.charCodeAt(pos++) - 63;
			v |= (b & 0x1f) << shift;
			shift += 5;
			if (b < 0x20) return v & 1 ? ~(v >> 1) : v >> 1;
		}
	};
	let a = 0;
	let b = 0;
	while (pos < s.length) {
		a += take();
		b += take();
		lat.push(a / PRECISION);
		lon.push(b / PRECISION);
	}
	return { lat: Float64Array.from(lat), lon: Float64Array.from(lon) };
}

/** Distance from (px, py) to the segment (ax, ay)–(bx, by) */
function toSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
	const dx = bx - ax;
	const dy = by - ay;
	const len2 = dx * dx + dy * dy;
	const f = len2 ? max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
	return hypot(px - ax - f * dx, py - ay - f * dy);
}

/** Douglas-Peucker in meters, by distance to segments (so a shape's spurs and U-turns stay) */
export function simplifyPath(lat: ArrayLike<number>, lon: ArrayLike<number>, tol = TOLERANCE_M): { lat: number[]; lon: number[] } {
	const n = lat.length;
	if (n < 3) return { lat: Array.from(lat), lon: Array.from(lon) };
	const kx = cos((lat[0] * PI) / 180) * M_PER_DEG;
	const x = (i: number) => lon[i] * kx;
	const y = (i: number) => lat[i] * M_PER_DEG;
	const keep = new Uint8Array(n);
	keep[0] = keep[n - 1] = 1;
	const stack: [number, number][] = [[0, n - 1]];
	while (stack.length) {
		const [i, j] = stack.pop()!;
		let worst = tol;
		let at = -1;
		for (let k = i + 1; k < j; k++) {
			const off = toSegment(x(k), y(k), x(i), y(i), x(j), y(j));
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
	const out = { lat: [] as number[], lon: [] as number[] };
	for (let i = 0; i < n; i++) {
		if (!keep[i]) continue;
		out.lat.push(lat[i]);
		out.lon.push(lon[i]);
	}
	return out;
}

/** A place along a shape: `d` meters from its start, `off` meters from the report */
export interface Along {
	d: number;
	off: number;
}

/** One shape's geometry, in meters on a plane tangent at its start */
export class Shape {
	readonly lat: Float64Array;
	readonly lon: Float64Array;
	readonly x: Float64Array;
	readonly y: Float64Array;
	/** Distance along the shape to each point */
	readonly cum: Float64Array;
	private kx: number;

	constructor(lat: ArrayLike<number>, lon: ArrayLike<number>) {
		const n = lat.length;
		this.lat = Float64Array.from(lat);
		this.lon = Float64Array.from(lon);
		this.kx = cos((this.lat[0] * PI) / 180) * M_PER_DEG;
		this.x = this.lon.map((v) => v * this.kx);
		this.y = this.lat.map((v) => v * M_PER_DEG);
		this.cum = new Float64Array(n);
		for (let i = 1; i < n; i++) this.cum[i] = this.cum[i - 1] + hypot(this.x[i] - this.x[i - 1], this.y[i] - this.y[i - 1]);
	}

	static decode(polyline: string): Shape {
		const { lat, lon } = decodePolyline(polyline);
		return new Shape(lat, lon);
	}

	get length(): number {
		return this.cum[this.cum.length - 1];
	}

	xy(lat: number, lon: number): [number, number] {
		return [lon * this.kx, lat * M_PER_DEG];
	}

	/** The first point further along than `d` */
	after(d: number): number {
		let lo = 0;
		let hi = this.cum.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (this.cum[mid] > d) hi = mid;
			else lo = mid + 1;
		}
		return lo;
	}

	/** [lat, lon] `d` meters along */
	at(d: number): [number, number] {
		const n = this.cum.length;
		if (n === 1 || d <= 0) return [this.lat[0], this.lon[0]];
		const i = min(this.after(d), n - 1);
		const len = this.cum[i] - this.cum[i - 1];
		const f = len ? (d - this.cum[i - 1]) / len : 0;
		return [this.lat[i - 1] + f * (this.lat[i] - this.lat[i - 1]), this.lon[i - 1] + f * (this.lon[i] - this.lon[i - 1])];
	}

	/**
	 * Where the shape comes closest to (px, py), once for each stretch of it that comes within `radius`, looking only at
	 * its segments that overlap `lo`–`hi` meters along it
	 */
	candidates(px: number, py: number, radius = RADIUS_M, lo = -Infinity, hi = Infinity): Along[] {
		const { x, y, cum } = this;
		const out: Along[] = [];
		if (cum.length === 1) {
			const off = hypot(px - x[0], py - y[0]);
			return off <= radius && lo <= 0 && hi >= 0 ? [{ d: 0, off }] : [];
		}
		let best: Along | null = null;
		const start = lo === -Infinity ? 0 : max(0, this.after(lo) - 1);
		for (let k = start; k < cum.length - 1 && cum[k] <= hi; k++) {
			const dx = x[k + 1] - x[k];
			const dy = y[k + 1] - y[k];
			const len2 = dx * dx + dy * dy;
			const f = len2 ? max(0, min(1, ((px - x[k]) * dx + (py - y[k]) * dy) / len2)) : 0;
			const off = hypot(px - x[k] - f * dx, py - y[k] - f * dy);
			if (off > radius) {
				if (best) out.push(best);
				best = null;
				continue;
			}
			const d = cum[k] + f * (cum[k + 1] - cum[k]);
			if (!best || off < best.off) best = { d, off };
		}
		if (best) out.push(best);
		return out.filter((c) => c.d >= lo && c.d <= hi);
	}
}

/**
 * Each point's distance along `shape`, or null where it's off it. Points are matched in chains: a chain runs while each
 * point is near the shape and could have got there from the one before, and while its points stay `CLOSE_M` from it
 * but for one at a time. A chain of one point is left off the shape. Returns the distances (never decreasing within a
 * chain), each point's chain (-1: none), and how far each matched point is from the shape.
 */
export function matchShape(points: readonly Point[], shape: Shape): { d: (number | null)[]; chain: Int32Array; off: Float64Array } {
	const n = points.length;
	const d: (number | null)[] = new Array(n).fill(null);
	const chain = new Int32Array(n).fill(-1);
	const off = new Float64Array(n).fill(NaN);
	let chains = 0;
	// The chain so far: each point's index, places, costs, and which place before each came from
	let idx: number[] = [];
	let places: Along[][] = [];
	let costs: number[][] = [];
	let from: number[][] = [];

	const finish = () => {
		if (idx.length >= 2) {
			const last = costs[costs.length - 1];
			let k = last.indexOf(min(...last));
			const picked: Along[] = new Array(idx.length);
			for (let i = idx.length - 1; i >= 0; i--) {
				picked[i] = places[i][k];
				k = from[i][k];
			}
			// Two or more reports in a row this far off: the bus is on a road beside the shape's, so the chain breaks there
			const far = (i: number) => picked[i].off > CLOSE_M;
			const beside = picked.map((_, i) => far(i) && ((i > 0 && far(i - 1)) || (i < picked.length - 1 && far(i + 1))));
			let a = 0;
			for (let b = 0; b <= picked.length; b++) {
				if (b < picked.length && !beside[b]) continue;
				const offs = picked.slice(a, b).map((p) => p.off).sort((x, y) => x - y);
				if (b - a >= 2 && offs[offs.length >> 1] <= CLOSE_M) {
					let prev = -Infinity;
					for (let i = a; i < b; i++) {
						prev = max(prev, picked[i].d);
						d[idx[i]] = prev;
						chain[idx[i]] = chains;
						off[idx[i]] = picked[i].off;
					}
					chains++;
				}
				a = b + 1;
			}
		}
		idx = [];
		places = [];
		costs = [];
		from = [];
	};

	const start = (i: number, here: Along[]) => {
		idx = [i];
		places = [here];
		costs = [here.map((p) => p.off)];
		from = [here.map(() => -1)];
	};

	for (let i = 0; i < n; i++) {
		const p = points[i];
		const [px, py] = shape.xy(p[1], p[2]);
		if (idx.length) {
			const j = idx[idx.length - 1];
			const q = points[j];
			const prev = places[places.length - 1];
			const prevCost = costs[costs.length - 1];
			const dt = p[0] - q[0];
			const reach = MAX_SPEED * dt + SLACK_M;
			const lo = min(...prev.map((c) => c.d)) - BACK_M;
			const hi = max(...prev.map((c) => c.d)) + reach;
			const [qx, qy] = shape.xy(q[1], q[2]);
			const straight = hypot(px - qx, py - qy);
			const here: Along[] = [];
			const cost: number[] = [];
			const back: number[] = [];
			for (const c of shape.candidates(px, py, RADIUS_M, lo, hi)) {
				let best = Infinity;
				let arg = -1;
				for (let k = 0; k < prev.length; k++) {
					const dd = c.d - prev[k].d;
					if (dd < -BACK_M || dd > reach) continue;
					const total = prevCost[k] + abs(dd - straight) + c.off;
					if (total < best) {
						best = total;
						arg = k;
					}
				}
				if (arg < 0) continue;
				here.push(c);
				cost.push(best);
				back.push(arg);
			}
			if (here.length) {
				idx.push(i);
				places.push(here);
				costs.push(cost);
				from.push(back);
				continue;
			}
			finish();
		}
		const here = shape.candidates(px, py);
		if (here.length) start(i, here);
	}
	finish();
	return { d, chain, off };
}

/**
 * A trip's points, with those along its shape moved onto it and the shape's corners put in between them, timed as if
 * the bus went at a steady speed from one report to the next. Times stay whole seconds, each later than the last.
 */
export function snapTrack(points: readonly Point[], shape: Shape): Point[] {
	const { d, chain } = matchShape(points, shape);
	const out: Point[] = [];
	for (let i = 0; i < points.length; i++) {
		const p = points[i];
		const di = d[i];
		if (di === null) {
			out.push([p[0], p[1], p[2]]);
			continue;
		}
		const dj = i > 0 ? d[i - 1] : null;
		if (dj !== null && chain[i - 1] === chain[i] && di > dj) {
			const t0 = points[i - 1][0];
			const span = p[0] - t0;
			let last = t0;
			for (let v = shape.after(dj); v < shape.cum.length && shape.cum[v] < di; v++) {
				const t = round(t0 + ((shape.cum[v] - dj) / (di - dj)) * span);
				if (t <= last || t >= p[0]) continue;
				out.push([t, shape.lat[v], shape.lon[v]]);
				last = t;
			}
		}
		out.push([p[0], ...shape.at(di)]);
	}
	return out;
}

/** Shapes of one or more schedule versions, decoded as they're asked for */
export class Shapes {
	private decoded = new Map<string, Shape>();

	private products: Pick<ShapesProduct, 'shapes' | 'trips'>[];

	/** `products`: the version in effect first, then the others to try for trips it doesn't have */
	constructor(products: Pick<ShapesProduct, 'shapes' | 'trips'>[]) {
		this.products = products;
	}

	/** The trip's shape, from the first version that has the trip */
	shape(trip: string): Shape | undefined {
		for (let v = 0; v < this.products.length; v++) {
			const p = this.products[v];
			const id = p.trips[trip];
			if (id === undefined) continue;
			const key = `${v}\u0000${id}`;
			let s = this.decoded.get(key);
			if (!s) this.decoded.set(key, (s = Shape.decode(p.shapes[id])));
			return s;
		}
		return undefined;
	}
}

/** A stored bus schedule version, and when it was stored (epoch ms) */
export interface StoredVersion {
	version: string;
	stored: number;
}

/**
 * Versions to look in for an hour's trips (`hour`, epoch ms), best first: the newest stored by the hour's end, then
 * the ones before it, newest first, then any stored later, oldest first
 */
export function versionsFor(versions: StoredVersion[], hour: number, hourMs = 3_600_000): string[] {
	const sorted = [...versions].sort((a, b) => a.stored - b.stored);
	const cut = floor(hour + hourMs);
	const before = sorted.filter((v) => v.stored <= cut).reverse();
	const after = sorted.filter((v) => v.stored > cut);
	return [...before, ...after].map((v) => v.version);
}

/** Where shapes products and schedule versions are kept: R2 in the Worker, files when built locally */
export interface ShapesStore {
	/** Every object under `prefix`, with when it was written (epoch ms) */
	list(prefix: string): Promise<{ key: string; uploaded: number }[]>;
	/** An object's bytes as stored, or null if there's none */
	get(key: string): Promise<Uint8Array<ArrayBuffer> | null>;
}

export async function gunzip(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
	return new Uint8Array(await new Response(new Response(bytes).body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

/** Products already read, by version: an isolate builds hour after hour from the same few */
const loaded = new Map<string, ShapesProduct>();
const KEEP = 3;
/** The last hour's shapes, with the shapes it decoded, for the next hour that uses the same versions */
let last: { shapes: Shapes; versions: string[] } | null = null;

/**
 * The shapes for an hour (`hour`, epoch ms): the products of the versions `versionsFor` picks, up to `KEEP` of them,
 * or none if no version has one yet
 */
export async function shapesFor(store: ShapesStore, hour: number): Promise<{ shapes: Shapes; versions: string[] } | null> {
	const [statics, products] = await Promise.all([store.list(BUS_STATIC), store.list(SHAPES_PREFIX)]);
	const have = new Set(products.map((o) => parseShapesKey(o.key)));
	const stored = statics
		.map((o) => ({ version: o.key.slice(BUS_STATIC.length).replace(/\.zip$/, ''), stored: o.uploaded }))
		.filter((v) => have.has(v.version));
	const versions = versionsFor(stored, hour).slice(0, KEEP);
	if (!versions.length) return null;
	if (last?.versions.join() === versions.join()) return last;
	for (const v of [...loaded.keys()]) if (!versions.includes(v)) loaded.delete(v);
	const list = await Promise.all(versions.map(async (v) => {
		let p = loaded.get(v);
		if (!p) {
			const bytes = await store.get(shapesKey(v));
			if (!bytes) throw new Error(`${shapesKey(v)} vanished`);
			loaded.set(v, (p = JSON.parse(new TextDecoder().decode(await gunzip(bytes))) as ShapesProduct));
		}
		return p;
	}));
	last = { shapes: new Shapes(list), versions };
	return last;
}
