/**
 * Builds the statewide schedule products (`../lib/schedule.ts`) from one stored bus (G2) and one stored rail schedule.
 * Storage is passed in, so the same code runs in the Worker (`index.ts`, on R2) and locally (`local.ts`).
 */
import { Calendar, GtfsZip, type ZipSource } from '../lib/gtfs';
import { scheduleId, type ScheduleProduct } from '../lib/keys';
import { bus, FREQUENT_PER_HOUR, MIDDAY, railStations, railTimes, serviceDays, type ServiceDays } from '../lib/schedule';
import { encodePolyline, type ShapesProduct, simplifyPath, TOLERANCE_M } from '../lib/shapes';

export type Feed = 'bus-g2' | 'rail-public';

/** A stored schedule version (`static/{feed}/{version}.zip`) */
export interface Version {
	feed: Feed;
	version: string;
	/** Its key in the archive */
	key: string;
	/** When NJ TRANSIT published it, `YYYY-MM-DD`: from G2's `feed_version` (`20261218-1523-B`), or rail's `Last-Modified` (`20261203T192509Z-…`) */
	published: string;
	/** When we stored it, ISO */
	stored: string;
}

export function published(version: string): string {
	const m = version.match(/^(\d{4})(\d{2})(\d{2})/);
	if (!m) throw new Error(`Can't tell when ${version} was published`);
	return `${m[1]}-${m[2]}-${m[3]}`;
}

export interface Store {
	/** Every object under `prefix`, in key order, with when it was written (epoch ms) */
	list(prefix: string): Promise<{ key: string; uploaded: number }[]>;
	zip(key: string): Promise<ZipSource>;
}

/** Every stored version of `feed`, oldest first: versions start with their publication time, so key order is publication order */
export async function versions(store: Store, feed: Feed): Promise<Version[]> {
	const objs = await store.list(`static/${feed}/`);
	return objs
		.sort((a, b) => (a.key < b.key ? -1 : 1))
		.map(({ key, uploaded }) => {
			const version = key.slice(`static/${feed}/`.length).replace(/\.zip$/, '');
			return { feed, version, key, published: published(version), stored: new Date(uploaded).toISOString() };
		});
}

/** The latest stored version of `feed` */
export async function latest(store: Store, feed: Feed): Promise<Version> {
	const all = await versions(store, feed);
	if (!all.length) throw new Error(`No ${feed} schedule stored yet`);
	return all[all.length - 1];
}

const ABOUT = 'From NJ TRANSIT schedules archived by https://njt.hccs.dev (https://github.com/hudcostreets/njt). Schedules, not what actually ran. NJ TRANSIT doesn\'t endorse this or vouch for its accuracy.';

export interface Build {
	id: string;
	days: ServiceDays;
	products: Record<ScheduleProduct, unknown>;
	/** Rows or items in each, for logs */
	counts: Record<ScheduleProduct, string>;
}

/** All four products for one bus and one rail version; `days` default to `serviceDays`' choice */
export async function build(store: Store, busV: Version, railV: Version, days?: ServiceDays): Promise<Build> {
	const [busZip, railZip] = await Promise.all([GtfsZip.open(await store.zip(busV.key)), GtfsZip.open(await store.zip(railV.key))]);
	days ??= serviceDays(await Calendar.read(busZip), await Calendar.read(railZip));
	const sched = (v: Version) => ({ feed: v.feed, version: v.version, key: v.key, published: v.published, stored: v.stored });
	const rail = await railStations(railZip, days.weekday);
	const times = await railTimes(railZip, days);
	const b = await bus(busZip, days.weekday);
	const busHead = { about: ABOUT, schedule: sched(busV), day: days.weekday, midday: MIDDAY, frequentPerHour: FREQUENT_PER_HOUR };
	return {
		id: scheduleId(busV.version, railV.version),
		days,
		products: {
			'rail-stations': { about: ABOUT, schedule: sched(railV), day: days.weekday, ...rail },
			'rail-times': { about: ABOUT, schedule: sched(railV), days, stations: times },
			'bus-map': { ...busHead, lines: b.lines, stops: b.stops },
			'bus-stops': {
				...busHead,
				cols: ['id', 'lon', 'lat', 'perHour', 'trips'],
				stops: b.stops.map(([lon, lat, perHour, trips], i) => [b.ids[i], lon, lat, perHour, trips]),
				routes: b.routes,
				patterns: b.patterns,
			},
		},
		counts: {
			'rail-stations': `${rail.stations.length} stations, ${rail.lines.length} lines`,
			'rail-times': `${Object.keys(times).length} stations`,
			'bus-map': `${b.lines.length} lines, ${b.stops.length} stops`,
			'bus-stops': `${b.stops.length} stops, ${Object.keys(b.routes).length} routes, ${b.patterns.length} patterns`,
		},
	};
}

/** A bus schedule version's shapes, for tracks to follow (`../lib/shapes.ts`) */
export async function shapes(store: Store, busV: Version): Promise<ShapesProduct> {
	const zip = await GtfsZip.open(await store.zip(busV.key));
	const { feed, version, key, published, stored } = busV;
	return {
		about: `${ABOUT} Each shape simplified to within a few meters.`,
		schedule: { feed, version, key, published, stored },
		...(await buildShapes(zip)),
	};
}

/** One entry of `index.json` */
export interface Built {
	id: string;
	bus: Version;
	rail: Version;
	days: ServiceDays;
	built: string;
	bytes: Record<ScheduleProduct, number>;
}

/**
 * Every shape in a bus schedule, simplified and encoded, and each trip's shape. `shapes.txt` lists each shape's points
 * together (checked), so one shape is held at a time.
 */
export async function buildShapes(zip: GtfsZip, tol = TOLERANCE_M): Promise<Pick<ShapesProduct, 'tolerance' | 'shapes' | 'trips'>> {
	const shapes: Record<string, string> = {};
	let cur: string | null = null;
	let pts: { seq: number; lat: number; lon: number }[] = [];
	const flush = () => {
		if (cur === null) return;
		if (cur in shapes) throw new Error(`shapes.txt doesn't list shape ${cur}'s points together`);
		pts.sort((a, b) => a.seq - b.seq);
		const s = simplifyPath(pts.map((p) => p.lat), pts.map((p) => p.lon), tol);
		shapes[cur] = encodePolyline(s.lat, s.lon);
		pts = [];
	};
	for await (const [id, lat, lon, seq] of zip.pick('shapes.txt', ['shape_id', 'shape_pt_lat', 'shape_pt_lon', 'shape_pt_sequence'] as const)) {
		if (id !== cur) {
			flush();
			cur = id;
		}
		pts.push({ seq: Number(seq), lat: Number(lat), lon: Number(lon) });
	}
	flush();
	const trips: Record<string, string> = {};
	for await (const [trip, shape] of zip.pick('trips.txt', ['trip_id', 'shape_id'] as const)) {
		if (shape && shape in shapes) trips[trip] = shape;
	}
	return { tolerance: tol, shapes, trips };
}
