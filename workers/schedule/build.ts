/**
 * Builds the statewide schedule products (`../lib/schedule.ts`) from one stored bus (G2) and one stored rail schedule.
 * Storage is passed in, so the same code runs in the Worker (`index.ts`, on R2) and locally (`local.ts`).
 */
import { Calendar, GtfsZip, type ZipSource } from '../lib/gtfs';
import { scheduleId, type ScheduleProduct } from '../lib/keys';
import { bus, FREQUENT_PER_HOUR, MIDDAY, railStations, railTimes, serviceDays, type ServiceDays } from '../lib/schedule';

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

/** The latest stored version of `feed` */
export async function latest(store: Store, feed: Feed): Promise<Version> {
	const objs = await store.list(`static/${feed}/`);
	if (!objs.length) throw new Error(`No ${feed} schedule stored yet`);
	// Versions start with their publication time, so key order is publication order
	const { key, uploaded } = objs.reduce((a, b) => (b.key > a.key ? b : a));
	const version = key.slice(`static/${feed}/`.length).replace(/\.zip$/, '');
	return { feed, version, key, published: published(version), stored: new Date(uploaded).toISOString() };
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

/** One entry of `index.json` */
export interface Built {
	id: string;
	bus: Version;
	rail: Version;
	days: ServiceDays;
	built: string;
	bytes: Record<ScheduleProduct, number>;
}
