/**
 * The schedule products (`../lib/schedule.ts`) on two small made-up schedules (`fixtures/schedule/`): `rail` is quoted,
 * like NJT's public rail feed, and `bus` has `\r\n` line endings and a `calendar.txt`, like G2. The expected stations,
 * lines, timetables and bus map are what cars.dont.fit's `hhvs/transit.py` (which these port) makes of the same files;
 * the fields it doesn't have (`id`, `lines`, `route`, `name`, bus `routes` and `patterns`) were worked out by hand.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { bytesSource, Calendar, csvRows, GtfsZip } from '../lib/gtfs';
import { bus, minutes, railStations, railTimes, serviceDays, simplify, stationName } from '../lib/schedule';

/** A zip of `files`, each deflated unless named in `stored` (CRCs left 0: `GtfsZip` doesn't check them) */
async function makeZip(files: [string, Uint8Array][], stored: string[] = []): Promise<Uint8Array> {
	const locals: Uint8Array[] = [];
	const centrals: Uint8Array[] = [];
	let offset = 0;
	for (const [name, bytes] of files) {
		const method = stored.includes(name) ? 0 : 8;
		const data = method ? new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()) : bytes;
		const n = new TextEncoder().encode(name);
		const local = new Uint8Array(30 + n.length + data.length);
		const lv = new DataView(local.buffer);
		lv.setUint32(0, 0x04034b50, true);
		lv.setUint16(8, method, true);
		lv.setUint32(18, data.length, true);
		lv.setUint32(22, bytes.length, true);
		lv.setUint16(26, n.length, true);
		local.set(n, 30);
		local.set(data, 30 + n.length);
		const central = new Uint8Array(46 + n.length);
		const cv = new DataView(central.buffer);
		cv.setUint32(0, 0x02014b50, true);
		cv.setUint16(10, method, true);
		cv.setUint32(20, data.length, true);
		cv.setUint32(24, bytes.length, true);
		cv.setUint16(28, n.length, true);
		cv.setUint32(42, offset, true);
		central.set(n, 46);
		locals.push(local);
		centrals.push(central);
		offset += local.length;
	}
	const dirSize = centrals.reduce((s, c) => s + c.length, 0);
	const end = new Uint8Array(22);
	const ev = new DataView(end.buffer);
	ev.setUint32(0, 0x06054b50, true);
	ev.setUint16(8, files.length, true);
	ev.setUint16(10, files.length, true);
	ev.setUint32(12, dirSize, true);
	ev.setUint32(16, offset, true);
	return new Uint8Array(await new Blob([...locals, ...centrals, end]).arrayBuffer());
}

async function fixture(name: 'rail' | 'bus'): Promise<GtfsZip> {
	const dir = new URL(`./fixtures/schedule/${name}/`, import.meta.url);
	const files = readdirSync(dir).sort().map((f) => [f, readFileSync(new URL(f, dir))] as [string, Uint8Array]);
	// One member stored rather than deflated, as zips may do for tiny files
	return GtfsZip.open(bytesSource(await makeZip(files, ['agency.txt'])));
}

async function rowsOf(text: string, chunk = 7): Promise<string[][]> {
	const bytes = new TextEncoder().encode(text);
	// Small chunks, so records and multi-byte characters straddle them
	const stream = new ReadableStream<Uint8Array>({
		start(c) {
			for (let i = 0; i < bytes.length; i += chunk) c.enqueue(bytes.subarray(i, i + chunk));
			c.close();
		},
	});
	const out: string[][] = [];
	for await (const r of csvRows(stream)) out.push(r);
	return out;
}

describe('csvRows', () => {
	test('reads plain, quoted and spaced fields across chunk boundaries', async () => {
		expect(await rowsOf('a,b,c\r\n1,"two, too",3\r\n\r\n"say ""hi""", x,é\n"line\nbreak",,"" \n')).toEqual([
			['a', 'b', 'c'],
			['1', 'two, too', '3'],
			['say "hi"', 'x', 'é'],
			['line\nbreak', '', ' '],
		]);
	});
	test('fails on an unterminated quote', async () => {
		await expect(rowsOf('a,b\n1,"open\n')).rejects.toThrow('Unterminated quoted field: 1,"open');
	});
});

describe('GtfsZip', () => {
	test('lists members and reads stored and deflated ones', async () => {
		const zip = await fixture('rail');
		expect([...zip.members.keys()]).toEqual(['agency.txt', 'calendar_dates.txt', 'routes.txt', 'shapes.txt', 'stop_times.txt', 'stops.txt', 'trips.txt']);
		expect(await zip.all('agency.txt')).toEqual([{ agency_id: 'NJT', agency_name: 'NJ TRANSIT', agency_url: 'https://www.njtransit.com', agency_timezone: 'America/New_York' }]);
		const picked: string[][] = [];
		for await (const r of zip.pick('stops.txt', ['stop_name', 'nope', 'stop_id'] as const)) picked.push(r);
		expect(picked.slice(-2)).toEqual([
			['LIBERTY STATE PARK LIGHT RAIL STATION', '', '6'],
			['PLAINFIELD, NJ', '', '7'],
		]);
		await expect(zip.stream('calendar.txt')).rejects.toThrow('No calendar.txt in the zip');
	});
});

test('stationName', () => {
	expect(['NEW YORK PENN STATION', '45TH STREET LIGHT RAIL STATION', 'SECAUCUS LOWER LEVEL', '30TH ST. PHL.', 'WOOD-RIDGE', 'BAY ST. [RR]', 'HAMILTON/BROADWAY'].map(stationName)).toEqual([
		'New York Penn',
		'45th Street',
		'Secaucus Junction',
		'30th St. Phila.',
		'Wood-Ridge',
		'Bay St.',
		'Hamilton/Broadway',
	]);
});

test('minutes', () => {
	expect(['00:00:00', '08:25:00', '24:05:00', '25:10:59'].map(minutes)).toEqual([0, 505, 1445, 1510]);
});

test('simplify drops points within the tolerance and rounds as numpy does', () => {
	// -74.49995 * 1e4 is exactly -744999.5 as a double: half to even gives -74.5 (Python's `round` gives -74.4999)
	expect(simplify([[-74.49995, 40.1], [-74.4, 40.10001], [-74.3, 40.1], [-74.3, 40.2]])).toEqual([[-74.5, 40.1], [-74.3, 40.1], [-74.3, 40.2]]);
	expect(simplify([[1, 1], [2, 2]])).toEqual([[1, 1], [2, 2]]);
});

describe('serviceDays', () => {
	test("picks the first week that runs each day's usual services in both schedules", async () => {
		const [busCal, railCal] = await Promise.all([Calendar.read(await fixture('bus')), Calendar.read(await fixture('rail'))]);
		// Rail's Dec 29–31 run holiday service, bus's Dec 31 and Jan 3 too
		expect(serviceDays(busCal, railCal)).toEqual({ weekday: '2027-01-05', saturday: '2027-01-09', sunday: '2027-01-10' });
		expect(serviceDays(busCal)).toEqual({ weekday: '2027-01-05', saturday: '2027-01-09', sunday: '2027-01-10' });
	});
	test('fails when no week is ordinary', () => {
		const cal = new Calendar([], ['20270105', '20270109'].map((date) => ({ service_id: 'X', date, exception_type: '1' })));
		expect(() => serviceDays(cal)).toThrow('No week with ordinary service on a weekday, Saturday and Sunday in 2027-01-05–2027-01-09');
	});
});

test('railStations', async () => {
	const { stations, lines } = await railStations(await fixture('rail'), '2027-01-05');
	const NEC = 'Northeast Corridor Line';
	const RARV = 'Raritan Valley Line';
	const HBLR = 'Hudson-Bergen Light Rail';
	expect(stations).toEqual([
		{ id: '1', name: 'New York Penn', kind: 'rail', at: [-73.99236, 40.75005], trips: 6, lines: [NEC, RARV] },
		{ id: '2', name: 'Secaucus Junction', kind: 'rail', at: [-74.07582, 40.76119], trips: 6, lines: [NEC, RARV] },
		{ id: '3', name: 'Newark Penn', kind: 'rail', at: [-74.16455, 40.73422], trips: 6, lines: [NEC, RARV] },
		{ id: '4', name: 'Metropark', kind: 'rail', at: [-74.32967, 40.56835], trips: 1, lines: [NEC] },
		{ id: '5', name: 'Hoboken Terminal', kind: 'light', at: [-74.02933, 40.7351], trips: 2, lines: [HBLR] },
		{ id: '6', name: 'Liberty State Park', kind: 'light', at: [-74.05582, 40.70851], trips: 2, lines: [HBLR] },
		{ id: '7', name: 'Plainfield, NJ', kind: 'rail', at: [-74.42, 40.618], trips: 1, lines: [RARV] },
	]);
	// The NEC's three shapes are one run of stops plus Metropark: only the longest is drawn. HBLR runs under two route
	// ids (2 and 4), as some lines do, so each of its lines counts both routes' trains
	expect(lines).toEqual([
		{ route: '1', name: NEC, kind: 'rail', trips: 5, path: [[-73.9924, 40.75], [-74.0758, 40.7612], [-74.1646, 40.7342], [-74.3297, 40.5683]] },
		{ route: '2', name: HBLR, kind: 'light', trips: 2, path: [[-74.0558, 40.7085], [-74.0426, 40.72], [-74.0293, 40.7351]] },
		{ route: '3', name: RARV, kind: 'rail', trips: 1, path: [[-74.42, 40.618], [-74.1646, 40.7342], [-74.0758, 40.7612], [-73.9924, 40.75]] },
		{ route: '4', name: HBLR, kind: 'light', trips: 2, path: [[-74.0293, 40.7351], [-74.0558, 40.7085]] },
	]);
});

test('railTimes', async () => {
	const times = await railTimes(await fixture('rail'), { weekday: '2027-01-05', saturday: '2027-01-09', sunday: '2027-01-10' });
	// Metropark only ends trips, so nobody boards there; no trains run on Sunday's service
	expect(times).toEqual({
		'Hoboken Terminal': { lines: ['Hudson-Bergen Light Rail'], days: { weekday: [{ to: ['Liberty State Park'], t: [420], mins: 15 }] } },
		'Liberty State Park': { lines: ['Hudson-Bergen Light Rail'], days: { weekday: [{ to: ['Hoboken Terminal'], t: [1430], mins: 15 }] } },
		'New York Penn': { lines: ['Northeast Corridor Line'], days: { weekday: [{ to: ['Newark Penn', 'Metropark'], t: [1020, 1080, 1140], e: [0, 1, 0], mins: 25 }] } },
		'Newark Penn': {
			lines: ['Northeast Corridor Line', 'Raritan Valley Line'],
			days: {
				// The NEC's and Raritan Valley's New York trains merge; 104 leaves at its departure time (18:26), not arrival
				weekday: [
					{ to: ['New York Penn'], t: [480, 510, 540], mins: 24 },
					{ to: ['Metropark'], t: [1106], mins: 24 },
				],
				saturday: [{ to: ['New York Penn'], t: [600], mins: 25 }],
			},
		},
		'Plainfield, NJ': { lines: ['Raritan Valley Line'], days: { weekday: [{ to: ['New York Penn'], t: [485], mins: 50 }] } },
		'Secaucus Junction': {
			lines: ['Northeast Corridor Line', 'Raritan Valley Line'],
			days: {
				weekday: [
					{ to: ['Newark Penn', 'Metropark'], t: [1032, 1092, 1152], e: [0, 1, 0], mins: 13 },
					{ to: ['New York Penn'], t: [490, 520, 550], mins: 14 },
				],
				saturday: [{ to: ['New York Penn'], t: [610], mins: 15 }],
			},
		},
	});
});

test('bus', async () => {
	const b = await bus(await fixture('bus'), '2027-01-05');
	// In `stops.txt` order: 30004 first; 30006 only ends trips, 30007 has no service. 30003 sees loop trip 8704 twice:
	// one bus that day, two midday stops
	expect(b.ids).toEqual(['30004', '30001', '30002', '30003', '30005']);
	expect(b.stops).toEqual([
		[-74.02879, 40.73565, 0.1, 1],
		[-74.06291, 40.73318, 0.4, 5],
		[-74.05198, 40.74301, 0.3, 4],
		[-74.03091, 40.73776, 0.4, 3],
		[-74.17201, 40.73559, 0.3, 2],
	]);
	// Route 1's longest shape (1X) is missing from shapes.txt, so its other one is drawn; 87A's near-straight point drops out
	expect(b.lines).toEqual([
		{ route: '1', trips: 2, path: [[-74.172, 40.7356], [-74.1644, 40.7345]] },
		{ route: '87', trips: 5, path: [[-74.0629, 40.7332], [-74.052, 40.743], [-74.0309, 40.7378], [-74.0288, 40.7356]] },
	]);
	expect(b.routes).toEqual({
		1: { short: '1', name: 'Newark - Jersey City', trips: 2 },
		87: { short: '87', name: 'Journal Square - Hoboken', trips: 5 },
	});
	expect(b.patterns).toEqual([
		{ route: '1', trips: 1, stops: [1, 4] },
		{ route: '1', trips: 1, stops: [4] },
		{ route: '87', trips: 2, stops: [1, 2, 3] },
		{ route: '87', trips: 1, stops: [1, 2] },
		{ route: '87', trips: 1, stops: [0, 2, 3] },
		{ route: '87', trips: 1, stops: [1] },
	]);
});
