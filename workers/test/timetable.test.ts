/**
 * Two made-up versions of a schedule, as Connexionz builds them a day apart: the second renumbers every service and
 * trip, starts its calendar a day later, closes a landing from Jan 4 and cuts New Year's Day back.
 */
import { describe, expect, test } from 'vitest';
import { bytesSource, GtfsZip } from '../lib/gtfs';
import { describe as describeDiff, diffTimetables, fmtDays, fmtTime, readTimetable } from '../lib/timetable';
import { makeZip } from './make-zip';
import type { StaticState } from '../monitor/static';
import { easternDate, scheduleChanges } from '../monitor/timetables';

const ROUTES = `route_id,agency_id,route_short_name,route_long_name,route_type,route_color
"11",1,"11","Port Imperial - Midtown",4,4FBFA5
"ER",1,"ER","East River",4,00839C
`;
const STOPS = `stop_id,stop_name,stop_lat,stop_lon
1,"Port Imperial",40.776,-74.012
2,"Midtown",40.761,-74.003
3,"Hunters Point",40.742,-73.961
4,"North Williamsburg",40.721,-73.965
5,"Wall St",40.703,-74.007
`;

/** `[trip, [stop, time]...]` → stop_times rows */
const stopTimes = (trips: [string, [number, string][]][]) =>
	`trip_id,arrival_time,departure_time,stop_id,stop_sequence\n${trips.flatMap(([trip, stops]) => stops.map(([s, t], i) => `${trip},${t},${t},${s},${i + 1}`)).join('\n')}\n`;

const A = {
	'calendar.txt': `service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date
1,1,1,1,1,1,0,0,20261226,20271231
2,0,0,0,0,0,1,1,20261226,20271231
`,
	'calendar_dates.txt': 'service_id,date,exception_type\n',
	'trips.txt': `route_id,service_id,trip_id,trip_headsign
"11",1,100,"Midtown"
"11",1,101,"Port Imperial"
"ER",1,200,"Wall St"
"11",2,102,"Midtown"
`,
	'stop_times.txt': stopTimes([
		['100', [[1, '7:00:00'], [2, '7:10:00']]],
		['101', [[2, '07:20:00'], [1, '07:30:00']]],
		['200', [[3, '08:00:00'], [4, '08:10:00'], [5, '08:30:00']]],
		['102', [[1, '10:00:00'], [2, '10:10:00']]],
	]),
};

const B = {
	'calendar.txt': `service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date
7,1,1,1,1,1,0,0,20261227,20271231
8,0,0,0,0,0,1,1,20261227,20271231
9,1,1,1,1,1,0,0,20270104,20271231
10,1,1,1,1,1,0,0,20261227,20270103
11,0,0,0,0,0,0,0,20270101,20270101
`,
	'calendar_dates.txt': `service_id,date,exception_type
7,20270101,2
10,20270101,2
11,20270101,1
`,
	'trips.txt': `route_id,service_id,trip_id,trip_headsign
"11",7,500,"Midtown"
"11",7,501,"Port Imperial"
"ER",10,600,"Wall St"
"ER",9,601,"Wall St"
"11",8,502,"Midtown"
"11",11,503,"Midtown"
`,
	'stop_times.txt': stopTimes([
		['500', [[1, '07:00:00'], [2, '07:10:00']]],
		['501', [[2, '07:20:00'], [1, '07:30:00']]],
		['600', [[3, '08:00:00'], [4, '08:10:00'], [5, '08:30:00']]],
		['601', [[3, '08:00:00'], [5, '08:25:00']]],
		['502', [[1, '10:00:00'], [2, '10:10:00']]],
		['503', [[1, '07:00:00'], [2, '07:10:00']]],
	]),
};

const zipBytes = (files: Record<string, string>) =>
	makeZip(Object.entries({ 'routes.txt': ROUTES, 'stops.txt': STOPS, ...files }).map(([name, text]) => [name, new TextEncoder().encode(text)]));
const zip = async (files: Record<string, string>) => GtfsZip.open(bytesSource(await zipBytes(files)));

/** Every date from `from` to `to` on one of `weekdays` (0 = Sunday) */
function dates(from: string, to: string, weekdays: number[]): string[] {
	const out: string[] = [];
	for (let t = Date.parse(`${from}T12:00:00Z`); t <= Date.parse(`${to}T12:00:00Z`); t += 86_400_000) {
		if (weekdays.includes(new Date(t).getUTCDay())) out.push(new Date(t).toISOString().slice(0, 10));
	}
	return out;
}

const run = (route: string, headsign: string, ...stops: [string, string][]) => ({ route, headsign, stops });
const P_M = run('11', 'Port Imperial', ['2', '07:20'], ['1', '07:30']);
const ER_NW = run('ER', 'Wall St', ['3', '08:00'], ['4', '08:10'], ['5', '08:30']);
const ER = run('ER', 'Wall St', ['3', '08:00'], ['5', '08:25']);

test('a timetable is each day\'s runs, with trip and service IDs dropped', async () => {
	const t = await readTimetable(await zip(A), 'a', '2027-01-01');
	expect(t.runs).toEqual([
		run('11', 'Midtown', ['1', '07:00'], ['2', '07:10']),
		P_M,
		ER_NW,
		run('11', 'Midtown', ['1', '10:00'], ['2', '10:10']),
	]);
	expect(t.patterns).toEqual([[0, 1, 2], [3]]);
	expect(Object.keys(t.days)).toEqual(dates('2027-01-01', '2027-12-31', [0, 1, 2, 3, 4, 5, 6]));
	expect(['2027-01-01', '2027-01-02', '2027-01-04'].map((d) => t.days[d])).toEqual([0, 1, 0]);
	expect(t.routes['11']).toEqual({ name: 'Port Imperial - Midtown', color: '4FBFA5' });
	expect(t.stops['4']).toEqual({ name: 'North Williamsburg', lat: 40.721, lon: -73.965 });
});

describe('diffTimetables', () => {
	test('finds what changed for riders, ignoring renumbered IDs and the calendar rolling forward', async () => {
		const [a, b] = await Promise.all([readTimetable(await zip(A), 'a', '2026-12-27'), readTimetable(await zip(B), 'b', '2026-12-28')]);
		const diff = diffTimetables(a, b, '2026-12-28');
		expect(diff).toEqual({
			from: 'a',
			to: 'b',
			changes: [
				{ days: ['2027-01-01'], added: [], removed: [P_M, ER_NW] },
				{ days: dates('2027-01-04', '2027-12-31', [1, 2, 3, 4, 5]), added: [ER], removed: [ER_NW] },
			],
			dropped: [],
		});
		expect(describeDiff(diff, a, b)).toEqual([
			'Fri, Jan 1 · 11 Port Imperial - Midtown: 1 trip removed (Midtown 7:20a)',
			'Fri, Jan 1 · ER East River: 1 trip removed (Hunters Point 8:00a)',
			'Weekdays, Mon, Jan 4 – Fri, Dec 31 · ER East River: 1 trip changed (Hunters Point 8:00a: no longer stops at North Williamsburg)',
		]);
	});

	test('the same version, a day later, is unchanged', async () => {
		const [a, b] = await Promise.all([readTimetable(await zip(A), 'a', '2026-12-27'), readTimetable(await zip(A), 'a2', '2026-12-28')]);
		expect(diffTimetables(a, b, '2026-12-28')).toEqual({ from: 'a', to: 'a2', changes: [], dropped: [] });
	});

	test('days the new version stops covering are dropped', async () => {
		const short = { ...A, 'calendar.txt': A['calendar.txt'].replaceAll('20271231', '20271229') };
		const [a, b] = await Promise.all([readTimetable(await zip(A), 'a', '2027-12-01'), readTimetable(await zip(short), 'b', '2027-12-01')]);
		const diff = diffTimetables(a, b, '2027-12-01');
		expect(diff.dropped).toEqual(['2027-12-30', '2027-12-31']);
		expect(describeDiff(diff, a, b)).toEqual(['Thu, Dec 30 – Fri, Dec 31: no longer scheduled']);
	});
});

test('fmtDays names ranges, weekday sets with a few exceptions, or the first few days', () => {
	expect([
		fmtDays(['2027-01-01']),
		fmtDays(dates('2027-01-04', '2027-01-10', [0, 1, 2, 3, 4, 5, 6])),
		fmtDays(dates('2027-01-04', '2027-03-05', [1, 2, 3, 4, 5]).filter((d) => d !== '2027-01-18' && d !== '2027-02-15')),
		fmtDays(dates('2027-01-02', '2027-01-31', [0, 6])),
		fmtDays(dates('2027-01-04', '2027-01-29', [1, 5])),
		fmtDays(['2027-01-01', '2027-01-08', '2027-02-03', '2027-03-04', '2027-03-09', '2027-04-01']),
	]).toEqual([
		'Fri, Jan 1',
		'Mon, Jan 4 – Sun, Jan 10',
		'Weekdays, Mon, Jan 4 – Fri, Mar 5, except Mon, Jan 18 and Mon, Feb 15',
		'Weekends, Sat, Jan 2 – Sun, Jan 31',
		'Mondays and Fridays, Mon, Jan 4 – Fri, Jan 29',
		'Fri, Jan 1; Fri, Jan 8; Wed, Feb 3; Thu, Mar 4; and 2 more days',
	]);
});

test('fmtTime', () => {
	expect(['00:05', '07:20', '12:00', '21:39', '25:00'].map(fmtTime)).toEqual(['12:05a', '7:20a', '12:00p', '9:39p', '1:00a']);
});

describe('scheduleChanges', () => {
	const state = (version: string | null): StaticState => ({ checked_at: 1, stored_at: 1, version, key: version && `ferries/nyww/static/${version}.zip`, bytes: 1, error: null });

	test('writes what changed when a new version is stored; nothing for the first version, or when none was stored', async () => {
		const objects = new Map([['ferries/nyww/static/a.zip', await zipBytes(A)], ['ferries/nyww/static/b.zip', await zipBytes(B)], ['ferries/nyww/static/a2.zip', await zipBytes(A)]]);
		const puts: [string, unknown][] = [];
		const bucket = {
			get: async (key: string) => (objects.has(key) ? { arrayBuffer: async () => objects.get(key)!.buffer as ArrayBuffer } : null),
			put: async (key: string, value: string) => {
				puts.push([key, JSON.parse(value)]);
				return null;
			},
		};
		const changes = await scheduleChanges(bucket, 'nyww', state('a'), state('b'), '2026-12-28');
		expect(changes?.lines).toEqual([
			'Fri, Jan 1 · 11 Port Imperial - Midtown: 1 trip removed (Midtown 7:20a)',
			'Fri, Jan 1 · ER East River: 1 trip removed (Hunters Point 8:00a)',
			'Weekdays, Mon, Jan 4 – Fri, Dec 31 · ER East River: 1 trip changed (Hunters Point 8:00a: no longer stops at North Williamsburg)',
		]);
		expect(puts).toEqual([['ferries/nyww/changes/b.json', JSON.parse(JSON.stringify(changes))]]);
		expect(changes && { from: changes.from, to: changes.to, since: changes.since }).toEqual({ from: 'a', to: 'b', since: '2026-12-28' });

		expect(await scheduleChanges(bucket, 'nyww', state(null), state('a'), '2026-12-28')).toBe(null);
		expect(await scheduleChanges(bucket, 'nyww', state('b'), state('b'), '2026-12-28')).toBe(null);
		// A new version with the same trips: compared, and nothing written
		expect(await scheduleChanges(bucket, 'nyww', state('a'), state('a2'), '2026-12-28')).toEqual({ from: 'a', to: 'a2', changes: [], dropped: [], since: '2026-12-28', lines: [] });
		expect(puts.length).toBe(1);
	});

	test('`easternDate` is the date in New York', () => {
		expect([easternDate(Date.UTC(2027, 0, 1, 4, 59)), easternDate(Date.UTC(2027, 0, 1, 5, 0))]).toEqual(['2026-12-31', '2027-01-01']);
	});
});
