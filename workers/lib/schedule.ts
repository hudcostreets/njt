/**
 * Statewide products from one bus schedule (G2) and one rail schedule (public), for other sites to read
 * (`specs/statewide-schedule-products.md`): rail stations and line shapes, each station's timetable, a bus route and
 * stop map, and bus stops with the routes that stop at them.
 *
 * A port of cars.dont.fit's `hhvs/transit.py` (`rail`, `rail_times`, `bus_map`; Copied from
 * cdf/www/hhvs/transit.py@285bb59), streaming the bus schedule so it fits a Worker.
 */
import { addDays, Calendar, dow, GtfsZip } from './gtfs';

/** "Midday", when service is at its everyday level rather than its best: hours [9, 16) */
export const MIDDAY: [number, number] = [9, 16];
export const FREQUENT_PER_HOUR = 4;
const MIDDAY_HOURS = MIDDAY[1] - MIDDAY[0];

export interface ServiceDays {
	weekday: string;
	saturday: string;
	sunday: string;
}

/**
 * Days to describe: the earliest week whose Tuesday–Thursday, the Saturday after it and the Sunday after that each
 * run their day of the week's most common set of services in every calendar given. Holidays and their eves run
 * services of their own (Dec 24 and 31 do, in both schedules), so this avoids them without a list of holidays.
 */
export function serviceDays(...cals: Calendar[]): ServiceDays {
	const spans = cals.map((c) => new Set(c.span()));
	const days = [...spans[0]].filter((d) => spans.every((s) => s.has(d)));
	const sig = (c: Calendar, d: string) => [...c.servicesOn(d)].sort().join('|');
	// Each calendar's most common signature for each day of the week; ties go to the one seen first
	const modal = cals.map((c) => {
		const counts = new Map<number, Map<string, number>>();
		for (const d of days) {
			const s = sig(c, d);
			if (!s) continue;
			const byDow = counts.get(dow(d)) ?? new Map<string, number>();
			byDow.set(s, (byDow.get(s) ?? 0) + 1);
			counts.set(dow(d), byDow);
		}
		const out = new Map<number, string>();
		for (const [k, byDow] of counts) out.set(k, [...byDow].reduce((a, b) => (b[1] > a[1] ? b : a))[0]);
		return out;
	});
	const ordinary = (d: string) => spans.every((s) => s.has(d)) && cals.every((c, i) => sig(c, d) === modal[i].get(dow(d)));
	for (const d of days) {
		if (![2, 3, 4].includes(dow(d)) || !ordinary(d)) continue;
		const saturday = addDays(d, 6 - dow(d));
		const sunday = addDays(saturday, 1);
		if (ordinary(saturday) && ordinary(sunday)) return { weekday: d, saturday, sunday };
	}
	throw new Error(`No week with ordinary service on a weekday, Saturday and Sunday in ${days[0]}–${days.at(-1)}`);
}

/** Python's `round(x, n)` on a float: the exact binary value, rounded */
const round = (x: number, n: number) => Number(x.toFixed(n));
const r1 = (x: number) => round(x, 1);
const r5 = (x: number) => round(x, 5);

/** numpy's `round(x, 4)`, as on `np.float64`s: `x * 10⁴`, rounded half to even, `/ 10⁴` */
function npRound4(x: number): number {
	const y = x * 1e4;
	const f = Math.floor(y);
	const d = y - f;
	return (d > 0.5 || (d === 0.5 && f % 2 !== 0) ? f + 1 : f) / 1e4;
}

/** Douglas-Peucker, in degrees (0.0004 ≈ 40 m), rounded to 4 decimals */
export function simplify(coords: [number, number][], tol = 0.0004): [number, number][] {
	const n = coords.length;
	const keep = new Uint8Array(n);
	keep[0] = keep[n - 1] = 1;
	const stack: [number, number][] = [[0, n - 1]];
	while (stack.length) {
		const [i, j] = stack.pop()!;
		if (j - i < 2) continue;
		const [ax, ay] = coords[i];
		const dx = coords[j][0] - ax;
		const dy = coords[j][1] - ay;
		const len = Math.hypot(dx, dy);
		let best = -1;
		let k = -1;
		for (let m = i + 1; m < j; m++) {
			const [x, y] = coords[m];
			const dist = len === 0 ? Math.hypot(x - ax, y - ay) : Math.abs(dx * (y - ay) - dy * (x - ax)) / len;
			if (dist > best) {
				best = dist;
				k = m;
			}
		}
		if (best > tol) {
			keep[k] = 1;
			stack.push([i, k], [k, j]);
		}
	}
	const out: [number, number][] = [];
	for (let m = 0; m < n; m++) if (keep[m]) out.push([npRound4(coords[m][0]), npRound4(coords[m][1])]);
	return out;
}

const STATION_NAMES: Record<string, string> = {
	CONVENT: 'Convent Station',
	HOHOKUS: 'Ho-Ho-Kus',
	'MLK DRIVE LIGHT RAIL STATION': 'MLK Drive',
	'MOUNTAIN STATION': 'Mountain Station',
	MSU: 'Montclair State University',
	'NJPAC/CENTRE STREET LIGHT RAIL STATION': 'NJPAC/Centre Street',
	'PENN STATION LIGHT RAIL ARRIVAL': 'Newark Penn',
	'PENN STATION LIGHT RAIL DEPARTURE': 'Newark Penn',
	'SECAUCUS LOWER LEVEL': 'Secaucus Junction',
	'SECAUCUS UPPER LEVEL': 'Secaucus Junction',
	'WALTER RAND TRANSPORTATION CTR': 'Walter Rand Transportation Center',
};

const capitalize = (w: string) => w.slice(0, 1).toUpperCase() + w.slice(1).toLowerCase();

/** "LINDENWOLD" → "Lindenwold"; "45TH STREET LIGHT RAIL STATION" → "45th Street" */
export function stationName(s: string): string {
	if (s in STATION_NAMES) return STATION_NAMES[s];
	s = s.replace(/ \[RR\]$/, '');
	for (const tail of [' LIGHT RAIL STATION', ' LIGHT RAIL STA', ' HBLR STATION', ' RAILROAD STATION', ' STATION']) {
		if (s.endsWith(tail)) s = s.slice(0, -tail.length);
	}
	const words: Record<string, string> = { NJ: 'NJ', NY: 'NY', 'PHL.': 'Phila.' };
	let out = s
		.split(/\s+/)
		.filter(Boolean)
		.map((w) => words[w] ?? capitalize(w))
		.join(' ');
	for (const sep of ['-', '/']) out = out.split(sep).map((p) => p.slice(0, 1).toUpperCase() + p.slice(1)).join(sep);
	return out;
}

/** "25:10:00" → 1510: GTFS times run past 24:00 for trips that start the day before */
export function minutes(hms: string): number {
	const [h, m] = hms.split(':');
	return Number(h) * 60 + Number(m);
}

/** Code-point order, as Python sorts strings */
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function median(xs: number[]): number {
	const s = [...xs].sort((a, b) => a - b);
	const mid = s.length >> 1;
	return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Each route's shapes, one per distinct run of stops (branches, short turns): the shapes that add stops, most stops first */
function distinctShapes(stopsOf: Map<string, Set<string>>, has: (shape: string) => boolean = () => true): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const shape of [...stopsOf.keys()].sort((a, b) => stopsOf.get(b)!.size - stopsOf.get(a)!.size || cmp(a, b))) {
		const stops = stopsOf.get(shape)!;
		if (!has(shape) || [...stops].every((s) => seen.has(s))) continue;
		for (const s of stops) seen.add(s);
		out.push(shape);
	}
	return out;
}

/**
 * `want`ed shapes, simplified with tolerance `tol`. Points are held as flat arrays of numbers (8 bytes each, where a
 * `[lon, lat]` pair would take ~50), and each shape is simplified and dropped in turn: the bus schedule's chosen shapes
 * have ~1M points.
 */
async function readShapes(zip: GtfsZip, want: Set<string>, tol: number): Promise<Map<string, [number, number][]>> {
	const pts = new Map<string, { seq: number[]; lon: number[]; lat: number[] }>();
	for await (const [id, lat, lon, seq] of zip.pick('shapes.txt', ['shape_id', 'shape_pt_lat', 'shape_pt_lon', 'shape_pt_sequence'] as const)) {
		if (!want.has(id)) continue;
		let p = pts.get(id);
		if (!p) pts.set(id, (p = { seq: [], lon: [], lat: [] }));
		p.seq.push(Number(seq));
		p.lon.push(Number(lon));
		p.lat.push(Number(lat));
	}
	const out = new Map<string, [number, number][]>();
	for (const id of [...pts.keys()]) {
		const p = pts.get(id)!;
		pts.delete(id);
		const order = p.seq.map((_, i) => i);
		if (p.seq.some((s, i) => i > 0 && s < p.seq[i - 1])) order.sort((a, b) => p.seq[a] - p.seq[b]);
		out.set(id, simplify(order.map((i) => [p.lon[i], p.lat[i]] as [number, number]), tol));
	}
	return out;
}

export type Kind = 'rail' | 'light';

export interface RailStation {
	/** The schedule's `stop_id` */
	id: string;
	name: string;
	kind: Kind;
	/** [lon, lat] */
	at: [number, number];
	/** Trains stopping there on the day */
	trips: number;
	/** Their lines' names */
	lines: string[];
}

export interface RailLine {
	route: string;
	name: string;
	kind: Kind;
	/** Trains on the day under this line's name: some lines run under two route ids */
	trips: number;
	path: [number, number][];
}

/** Stations with service on `day`, and each line's shapes */
export async function railStations(zip: GtfsZip, day: string): Promise<{ stations: RailStation[]; lines: RailLine[] }> {
	const routes = await zip.all('routes.txt');
	const light = new Set(routes.filter((r) => r.route_type === '0').map((r) => r.route_id));
	const lineName = new Map(routes.map((r) => [r.route_id, r.route_long_name]));
	const services = (await Calendar.read(zip)).servicesOn(day);
	const trips = new Map<string, { route: string; shape: string }>();
	for (const t of await zip.all('trips.txt')) if (services.has(t.service_id) && lineName.has(t.route_id)) trips.set(t.trip_id, { route: t.route_id, shape: t.shape_id });
	if (!trips.size) throw new Error(`No rail trips on ${day}`);
	const atStop = new Map<string, { trips: Set<string>; routes: Set<string> }>();
	const stopsOf = new Map<string, Map<string, Set<string>>>();
	const named = new Map<string, Set<string>>();
	for await (const [trip, stop] of zip.pick('stop_times.txt', ['trip_id', 'stop_id'] as const)) {
		const t = trips.get(trip);
		if (!t) continue;
		const name = lineName.get(t.route)!;
		named.set(name, (named.get(name) ?? new Set()).add(trip));
		const s = atStop.get(stop) ?? { trips: new Set(), routes: new Set() };
		s.trips.add(trip);
		s.routes.add(t.route);
		atStop.set(stop, s);
		const byShape = stopsOf.get(t.route) ?? new Map<string, Set<string>>();
		const set = byShape.get(t.shape) ?? new Set<string>();
		set.add(stop);
		byShape.set(t.shape, set);
		stopsOf.set(t.route, byShape);
	}
	const stops = new Map((await zip.all('stops.txt')).map((s) => [s.stop_id, s]));
	const stations: RailStation[] = [...atStop.keys()]
		.sort(cmp)
		.filter((id) => stops.has(id))
		.map((id) => {
			const s = stops.get(id)!;
			const rs = [...atStop.get(id)!.routes].sort(cmp);
			return {
				id,
				name: stationName(s.stop_name),
				kind: rs.every((r) => light.has(r)) ? 'light' : 'rail',
				at: [r5(Number(s.stop_lon)), r5(Number(s.stop_lat))],
				trips: atStop.get(id)!.trips.size,
				lines: [...new Set(rs.map((r) => lineName.get(r)!))].sort(cmp),
			};
		});
	const chosen = [...stopsOf.keys()].sort(cmp).flatMap((route) => distinctShapes(stopsOf.get(route)!).map((shape) => ({ route, shape })));
	const shapes = await readShapes(zip, new Set(chosen.map((c) => c.shape)), 0.0004);
	const lines = chosen.map(({ route, shape }) => {
		const path = shapes.get(shape);
		if (!path) throw new Error(`Rail shape ${shape} (route ${route}) isn't in shapes.txt`);
		const name = lineName.get(route)!;
		return { route, name, kind: (light.has(route) ? 'light' : 'rail') as Kind, trips: named.get(name)!.size, path };
	});
	return { stations, lines };
}

export interface Direction {
	/** Terminals, most trains first */
	to: string[];
	/** Departures, minutes after midnight (≥ 1440: past midnight) */
	t: number[];
	/** Each departure's terminal, as an index into `to`; only when there's more than one */
	e?: number[];
	/** Median minutes to the main terminal */
	mins: number;
}

export interface StationTimes {
	lines: string[];
	days: Partial<Record<keyof ServiceDays, Direction[]>>;
}

/**
 * Per station name: its lines, and for each of `days`, departures by direction. A direction is a line's GTFS
 * `direction_id`, and lines whose trains mostly end at the same terminal merge: Newark Penn's "New York Penn" has
 * Northeast Corridor, Coast Line and Raritan Valley trains.
 */
export async function railTimes(zip: GtfsZip, days: ServiceDays): Promise<Record<string, StationTimes>> {
	const lineOf = new Map((await zip.all('routes.txt')).map((r) => [r.route_id, r.route_long_name]));
	const trips = await zip.all('trips.txt');
	const nameOf = new Map((await zip.all('stops.txt')).map((s) => [s.stop_id, stationName(s.stop_name)]));
	interface Row {
		trip: string;
		name: string;
		seq: number;
		dep: number;
		arr: number;
	}
	const byTrip = new Map<string, Row[]>();
	for await (const [trip, arr, dep, stop, seq] of zip.pick('stop_times.txt', ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence'] as const)) {
		const rows = byTrip.get(trip) ?? [];
		rows.push({ trip, name: nameOf.get(stop)!, seq: Number(seq), dep: minutes(dep), arr: minutes(arr) });
		byTrip.set(trip, rows);
	}
	const end = new Map<string, { name: string; arr: number }>();
	for (const [trip, rows] of byTrip) {
		const last = rows.reduce((a, b) => (b.seq > a.seq ? b : a));
		end.set(trip, { name: last.name, arr: last.arr });
	}
	const cal = await Calendar.read(zip);
	const out = new Map<string, { lines: Set<string>; days: StationTimes['days'] }>();
	for (const key of ['weekday', 'saturday', 'sunday'] as const) {
		const services = cal.servicesOn(days[key]);
		// Departures by station, then by (route, direction)
		const at = new Map<string, Map<string, { route: string; trip: string; dep: number; end: string; endArr: number }[]>>();
		for (const t of trips) {
			if (!services.has(t.service_id) || !end.has(t.trip_id)) continue;
			const e = end.get(t.trip_id)!;
			for (const r of byTrip.get(t.trip_id)!) {
				// Nobody boards at a trip's last stop
				if (r.name === e.name) continue;
				const byDir = at.get(r.name) ?? new Map();
				const k = `${t.route_id}\u0000${t.direction_id}`;
				const list = byDir.get(k) ?? [];
				list.push({ route: t.route_id, trip: t.trip_id, dep: r.dep, end: e.name, endArr: e.arr });
				byDir.set(k, list);
				at.set(r.name, byDir);
			}
		}
		for (const [name, byDir] of at) {
			const o = out.get(name) ?? { lines: new Set<string>(), days: {} };
			out.set(name, o);
			const dirs: Direction[] = [];
			for (const k of [...byDir.keys()].sort(cmp)) {
				// One stop can see a route's train twice (e.g. a loop); keep its first departure
				const seen = new Set<string>();
				const d = byDir
					.get(k)!
					.sort((a, b) => a.dep - b.dep)
					.filter((x) => (seen.has(x.trip) ? false : (seen.add(x.trip), true)));
				for (const x of d) o.lines.add(lineOf.get(x.route)!);
				const counts = new Map<string, number>();
				for (const x of d) counts.set(x.end, (counts.get(x.end) ?? 0) + 1);
				const to = [...counts].sort((a, b) => b[1] - a[1]).map(([e]) => e);
				const main = d.filter((x) => x.end === to[0]);
				const row: Direction = { to, t: d.map((x) => x.dep), mins: Math.trunc(median(main.map((x) => x.endArr - x.dep))) };
				if (to.length > 1) row.e = d.map((x) => to.indexOf(x.end));
				dirs.push(row);
			}
			// Biggest first; merge lines' directions that share a main terminal
			const merged = new Map<string, Direction>();
			for (const r of [...dirs].sort((a, b) => b.t.length - a.t.length)) {
				const m = merged.get(r.to[0]);
				if (!m) {
					merged.set(r.to[0], r);
					continue;
				}
				const to = [...m.to, ...r.to.filter((e) => !m.to.includes(e))];
				const pairs = [
					...m.t.map((t, i) => [t, m.to[m.e?.[i] ?? 0]] as [number, string]),
					...r.t.map((t, i) => [t, r.to[r.e?.[i] ?? 0]] as [number, string]),
				].sort((a, b) => a[0] - b[0] || cmp(a[1], b[1]));
				m.to = to;
				m.t = pairs.map(([t]) => t);
				if (to.length > 1) m.e = pairs.map(([, e]) => to.indexOf(e));
			}
			o.days[key] = [...merged.values()];
		}
	}
	return Object.fromEntries(
		[...out.keys()].sort(cmp).map((name) => {
			const o = out.get(name)!;
			return [name, { lines: [...o.lines].sort(cmp), days: o.days }];
		}),
	);
}

export interface BusLine {
	route: string;
	/** The route's buses on the day */
	trips: number;
	path: [number, number][];
}

export interface BusRoute {
	/** `route_short_name` */
	short: string;
	/** `route_long_name` */
	name: string;
	trips: number;
}

export interface Bus {
	/** [lon, lat, midday buses an hour, buses that day], for stops where a bus picks up on the day */
	stops: [number, number, number, number][];
	/** The same stops' `stop_id`s */
	ids: string[];
	lines: BusLine[];
	routes: Record<string, BusRoute>;
	/** Each route's distinct sets of stops (indices into `stops`) with how many buses make them */
	patterns: { route: string; trips: number; stops: number[] }[];
}

/**
 * NJ TRANSIT bus routes' shapes (one per distinct run of stops, simplified) with their buses on `day`, and every
 * stop with its buses that day and midday buses an hour. Light rail and the Atlantic City line, which the bus
 * schedule repeats, are left out.
 *
 * `stop_times.txt` (~128 MB) is streamed, one trip at a time: it lists each trip's stops together.
 */
export async function bus(zip: GtfsZip, day: string): Promise<Bus> {
	const routes = (await zip.all('routes.txt')).filter((r) => r.route_type === '3' && !/^A\.C\. ?Rail/.test(r.route_long_name ?? ''));
	const routeIds = new Set(routes.map((r) => r.route_id));
	const services = (await Calendar.read(zip)).servicesOn(day);
	const trips = new Map<string, { route: string; shape: string }>();
	for await (const [route, service, trip, shape] of zip.pick('trips.txt', ['route_id', 'service_id', 'trip_id', 'shape_id'] as const)) {
		if (services.has(service) && routeIds.has(route)) trips.set(trip, { route, shape });
	}
	if (!trips.size) throw new Error(`No bus trips on ${day}`);

	const perStop = new Map<string, { trips: number; midday: number }>();
	const tripsOf = new Map<string, number>();
	const stopsOf = new Map<string, Map<string, Set<string>>>();
	const patterns = new Map<string, number>();
	const done = new Set<string>();
	let cur: string | null = null;
	let rows: { stop: string; seq: number; hour: number }[] = [];
	const flush = () => {
		if (cur === null) return;
		const t = trips.get(cur)!;
		done.add(cur);
		tripsOf.set(t.route, (tripsOf.get(t.route) ?? 0) + 1);
		if (t.shape) {
			const byShape = stopsOf.get(t.route) ?? new Map<string, Set<string>>();
			const set = byShape.get(t.shape) ?? new Set<string>();
			for (const r of rows) set.add(r.stop);
			byShape.set(t.shape, set);
			stopsOf.set(t.route, byShape);
		}
		const last = Math.max(...rows.map((r) => r.seq));
		const boarded = new Set<string>();
		for (const r of rows) {
			if (r.seq === last) continue;
			const s = perStop.get(r.stop) ?? { trips: 0, midday: 0 };
			if (!boarded.has(r.stop)) s.trips++;
			if (r.hour >= MIDDAY[0] && r.hour < MIDDAY[1]) s.midday++;
			boarded.add(r.stop);
			perStop.set(r.stop, s);
		}
		const key = `${t.route}\u0000${[...boarded].sort(cmp).join(',')}`;
		patterns.set(key, (patterns.get(key) ?? 0) + 1);
		rows = [];
	};
	for await (const [trip, dep, stop, seq] of zip.pick('stop_times.txt', ['trip_id', 'departure_time', 'stop_id', 'stop_sequence'] as const)) {
		if (!trips.has(trip)) continue;
		if (trip !== cur) {
			flush();
			if (done.has(trip)) throw new Error(`stop_times.txt doesn't list trip ${trip}'s stops together`);
			cur = trip;
		}
		rows.push({ stop, seq: Number(seq), hour: Number(dep.slice(0, dep.indexOf(':'))) });
	}
	flush();

	// Stops in `stops.txt` order
	const stops: Bus['stops'] = [];
	const ids: string[] = [];
	for await (const [id, lat, lon] of zip.pick('stops.txt', ['stop_id', 'stop_lat', 'stop_lon'] as const)) {
		const s = perStop.get(id);
		if (!s) continue;
		ids.push(id);
		stops.push([r5(Number(lon)), r5(Number(lat)), r1(s.midday / MIDDAY_HOURS), s.trips]);
	}
	const index = new Map(ids.map((id, i) => [id, i]));

	// A shape a trip names may be missing from `shapes.txt`; then the next one that adds stops is drawn instead
	const choose = (has?: (s: string) => boolean) => [...stopsOf.keys()].sort(cmp).flatMap((route) => distinctShapes(stopsOf.get(route)!, has).map((shape) => ({ route, shape })));
	let chosen = choose();
	let shapes = await readShapes(zip, new Set(chosen.map((c) => c.shape)), 0.0002);
	if (chosen.some((c) => !shapes.has(c.shape))) {
		const missing = new Set(chosen.filter((c) => !shapes.has(c.shape)).map((c) => c.shape));
		chosen = choose((s) => !missing.has(s));
		shapes = await readShapes(zip, new Set(chosen.map((c) => c.shape)), 0.0002);
	}
	const name = new Map(routes.map((r) => [r.route_id, r.route_short_name || r.route_id]));
	const lines = chosen
		.filter((c) => shapes.has(c.shape))
		.map(({ route, shape }) => ({ route: name.get(route)!, trips: tripsOf.get(route)!, path: shapes.get(shape)! }))
		.sort((a, b) => a.trips - b.trips);

	return {
		stops,
		ids,
		lines,
		routes: Object.fromEntries(
			routes.filter((r) => tripsOf.has(r.route_id)).map((r) => [r.route_id, { short: r.route_short_name, name: r.route_long_name, trips: tripsOf.get(r.route_id)! }]),
		),
		patterns: [...patterns]
			.map(([key, trips]) => {
				const [route, list] = key.split('\u0000');
				return { route, trips, stops: list ? list.split(',').map((s) => index.get(s)!).sort((a, b) => a - b) : [] };
			})
			.filter((p) => p.stops.length)
			.sort((a, b) => cmp(a.route, b.route) || b.trips - a.trips),
	};
}
