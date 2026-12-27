/**
 * A schedule as riders see it: each day's trips, as their route, headsign and stop times. Connexionz rebuilds the
 * ferry schedules daily, renumbering services and trips and moving the calendar's start, so versions are compared by
 * what runs each day, not by their files.
 */
import { Calendar, type GtfsZip } from './gtfs';

export interface Run {
	route: string;
	headsign: string;
	/** `[stop_id, HH:MM]`: the departure, or the arrival at the last stop. Hours past 23 are after midnight. */
	stops: [string, string][];
}

export interface Timetable {
	/** The schedule version it was read from */
	version: string;
	routes: Record<string, { name: string; color: string }>;
	stops: Record<string, { name: string; lat: number; lon: number }>;
	/** Every distinct run, in order of first departure */
	runs: Run[];
	/** Each distinct day's runs, as indexes into `runs` */
	patterns: number[][];
	/** Each service day (`YYYY-MM-DD`) from the first one read, as an index into `patterns` */
	days: Record<string, number>;
}

/** `HH:MM`, from GTFS's `H:MM:SS` */
const hhmm = (t: string): string => {
	const [h, m] = t.split(':');
	return `${h.padStart(2, '0')}:${m}`;
};

/** A run's identity: two runs with the same key are the same trip to a rider */
export const runKey = (r: Run): string => `${r.route}|${r.headsign}|${r.stops.map(([s, t]) => `${s}@${t}`).join('>')}`;

const byDeparture = (a: Run, b: Run): number => a.stops[0][1].localeCompare(b.stops[0][1]) || runKey(a).localeCompare(runKey(b));

/** `zip`'s days from `from` (`YYYY-MM-DD`) on */
export async function readTimetable(zip: GtfsZip, version: string, from: string): Promise<Timetable> {
	const routes: Timetable['routes'] = {};
	for await (const r of zip.rows('routes.txt')) routes[r.route_id] = { name: r.route_long_name || r.route_short_name, color: r.route_color };
	const stops: Timetable['stops'] = {};
	for await (const s of zip.rows('stops.txt')) stops[s.stop_id] = { name: s.stop_name, lat: +s.stop_lat, lon: +s.stop_lon };
	const trips = new Map<string, { route: string; service: string; headsign: string }>();
	for await (const t of zip.rows('trips.txt')) trips.set(t.trip_id, { route: t.route_id, service: t.service_id, headsign: t.trip_headsign });
	const times = new Map<string, { seq: number; stop: string; arr: string; dep: string }[]>();
	for await (const [trip, stop, seq, arr, dep] of zip.pick('stop_times.txt', ['trip_id', 'stop_id', 'stop_sequence', 'arrival_time', 'departure_time'] as const)) {
		let list = times.get(trip);
		if (!list) times.set(trip, (list = []));
		list.push({ seq: +seq, stop, arr, dep });
	}

	// Each trip's run, and the runs of each service
	const keyed = new Map<string, Run>();
	const keysByService = new Map<string, Set<string>>();
	for (const [id, { route, service, headsign }] of trips) {
		const st = (times.get(id) ?? []).sort((a, b) => a.seq - b.seq);
		if (!st.length) continue;
		const run: Run = { route, headsign, stops: st.map(({ stop, arr, dep }, i) => [stop, hhmm(i === st.length - 1 ? arr || dep : dep || arr)]) };
		const key = runKey(run);
		keyed.set(key, run);
		let set = keysByService.get(service);
		if (!set) keysByService.set(service, (set = new Set()));
		set.add(key);
	}
	const runs = [...keyed.values()].sort(byDeparture);
	const index = new Map(runs.map((r, i) => [runKey(r), i]));

	const calendar = await Calendar.read(zip);
	const patterns: number[][] = [];
	const patternIndex = new Map<string, number>();
	const days: Timetable['days'] = {};
	for (const day of calendar.span()) {
		if (day < from) continue;
		const set = new Set<number>();
		for (const service of calendar.servicesOn(day)) for (const key of keysByService.get(service) ?? []) set.add(index.get(key)!);
		const pattern = [...set].sort((a, b) => a - b);
		const id = pattern.join(',');
		let i = patternIndex.get(id);
		if (i === undefined) {
			patternIndex.set(id, (i = patterns.length));
			patterns.push(pattern);
		}
		days[day] = i;
	}
	return { version, routes, stops, runs, patterns, days };
}

/** Days changed alike between two versions */
export interface Change {
	days: string[];
	added: Run[];
	removed: Run[];
}

export interface TimetableDiff {
	from: string;
	to: string;
	changes: Change[];
	/** Days the old version scheduled that the new one doesn't cover */
	dropped: string[];
}

const dayRuns = (t: Timetable, day: string): Run[] => t.patterns[t.days[day]].map((i) => t.runs[i]);

/** What changed, on days both versions cover from `since` on. Days only the new one covers are its calendar rolling forward. */
export function diffTimetables(a: Timetable, b: Timetable, since: string): TimetableDiff {
	const groups = new Map<string, Change>();
	const dropped: string[] = [];
	for (const day of Object.keys(a.days).sort()) {
		if (day < since) continue;
		if (!(day in b.days)) {
			dropped.push(day);
			continue;
		}
		const before = new Map(dayRuns(a, day).map((r) => [runKey(r), r]));
		const after = new Map(dayRuns(b, day).map((r) => [runKey(r), r]));
		const added = [...after].filter(([k]) => !before.has(k)).map(([, r]) => r);
		const removed = [...before].filter(([k]) => !after.has(k)).map(([, r]) => r);
		if (!added.length && !removed.length) continue;
		const id = JSON.stringify([added.map(runKey), removed.map(runKey)]);
		const group = groups.get(id);
		if (group) group.days.push(day);
		else groups.set(id, { days: [day], added, removed });
	}
	return { from: a.version, to: b.version, changes: [...groups.values()], dropped };
}

const DAY = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const fmtDay = (day: string): string => DAY.format(Date.parse(`${day}T12:00:00Z`));
const dow = (day: string): number => new Date(`${day}T12:00:00Z`).getUTCDay();
const next = (day: string): string => new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const WEEKDAY_NAMES = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
const and = (items: string[]): string => (items.length < 3 ? items.join(' and ') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/** `days` (sorted), e.g. `Fri, Jan 1`, `Mon, Jan 4 – Sun, Jan 10`, `Weekdays, Mon, Jan 4 – Fri, Dec 31, except Mon, Jan 18`, or a list of the first few */
export function fmtDays(days: string[]): string {
	if (days.length === 1) return fmtDay(days[0]);
	const first = days[0];
	const last = days.at(-1)!;
	if (days.every((d, i) => i === 0 || next(days[i - 1]) === d)) return `${fmtDay(first)} – ${fmtDay(last)}`;
	const weekdays = [...new Set(days.map(dow))].sort();
	const have = new Set(days);
	const missing: string[] = [];
	for (let d = first; d <= last; d = next(d)) if (weekdays.includes(dow(d)) && !have.has(d)) missing.push(d);
	if (missing.length <= 3 && days.length > weekdays.length) {
		const label = weekdays.length === 7 ? '' : weekdays.join() === '1,2,3,4,5' ? 'Weekdays, ' : weekdays.join() === '0,6' ? 'Weekends, ' : `${and(weekdays.map((w) => WEEKDAY_NAMES[w]))}, `;
		return `${label}${fmtDay(first)} – ${fmtDay(last)}${missing.length ? `, except ${and(missing.map(fmtDay))}` : ''}`;
	}
	const shown = days.slice(0, 4).map(fmtDay).join('; ');
	return days.length > 4 ? `${shown}; and ${days.length - 4} more days` : shown;
}

/** `9:05p` */
export function fmtTime(t: string): string {
	const [h, m] = t.split(':').map(Number);
	return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')}${h % 24 < 12 ? 'a' : 'p'}`;
}

/** Added and removed runs leaving the same stop at the same time, on the same route, are one run changed */
const departure = (r: Run): string => `${r.route}|${r.stops[0][0]}|${r.stops[0][1]}`;

/**
 * One line per route per change, e.g. `Fri, Jan 1 · 11 Port Imperial - Midtown/W39th: 4 trips removed (Port Imperial
 * 9:00p, …)`
 */
export function describe(diff: TimetableDiff, a: Timetable, b: Timetable): string[] {
	const name = (route: string) => `${route} ${(b.routes[route] ?? a.routes[route])?.name ?? ''}`.trim();
	const stop = (id: string) => (b.stops[id] ?? a.stops[id])?.name ?? id;
	const start = (r: Run) => `${stop(r.stops[0][0])} ${fmtTime(r.stops[0][1])}`;
	const list = (items: string[]) => (items.length > 6 ? `${items.slice(0, 6).join(', ')}, …` : items.join(', '));
	const trips = (n: number) => `${n} trip${n === 1 ? '' : 's'}`;
	/** How `after` differs from `before`, which leave the same stop at the same time */
	const how = (before: Run, after: Run): string => {
		const was = new Set(before.stops.map(([s]) => s));
		const now = new Set(after.stops.map(([s]) => s));
		const parts = [
			...(before.stops.some(([s]) => !now.has(s)) ? [`no longer stops at ${and(before.stops.filter(([s]) => !now.has(s)).map(([s]) => stop(s)))}`] : []),
			...(after.stops.some(([s]) => !was.has(s)) ? [`now stops at ${and(after.stops.filter(([s]) => !was.has(s)).map(([s]) => stop(s)))}`] : []),
		];
		return parts.length ? parts.join(', ') : before.headsign !== after.headsign ? `now signed "${after.headsign}"` : 'retimed';
	};
	const lines: string[] = [];
	for (const { days, added, removed } of diff.changes) {
		const routes = [...new Set([...added, ...removed].map((r) => r.route))].sort((x, y) => x.localeCompare(y, 'en', { numeric: true }));
		for (const route of routes) {
			const plus = added.filter((r) => r.route === route);
			const minus = removed.filter((r) => r.route === route);
			const was = new Map(minus.map((r) => [departure(r), r]));
			const changed = plus.filter((r) => was.has(departure(r))).map((r) => ({ before: was.get(departure(r))!, after: r }));
			const pairs = new Set(changed.map(({ after }) => departure(after)));
			const onlyPlus = plus.filter((r) => !pairs.has(departure(r)));
			const onlyMinus = minus.filter((r) => !pairs.has(departure(r)));
			const parts = [
				...(changed.length ? [`${trips(changed.length)} changed (${list(changed.map(({ before, after }) => `${start(after)}: ${how(before, after)}`))})`] : []),
				...(onlyPlus.length ? [`${trips(onlyPlus.length)} added (${list(onlyPlus.map(start))})`] : []),
				...(onlyMinus.length ? [`${trips(onlyMinus.length)} removed (${list(onlyMinus.map(start))})`] : []),
			];
			lines.push(`${fmtDays(days)} · ${name(route)}: ${parts.join('; ')}`);
		}
	}
	if (diff.dropped.length) lines.push(`${fmtDays(diff.dropped)}: no longer scheduled`);
	return lines;
}
