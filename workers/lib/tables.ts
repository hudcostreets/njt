/**
 * Compact tables from an hour of raw GTFS-RT snapshots (`specs/gtfs-archive.md`, "Tables"). Pure: snapshots in,
 * columns out. `parquet.ts` writes the columns; `../tables` reads R2 and writes the files.
 *
 * - `trips`: one row per trip (× start date) seen in the hour.
 * - `stop_times`: one row per trip × stop seen in the hour, with the last prediction made for it. Once a stop is
 *   passed, NJT keeps listing it with its time frozen, so for a passed stop that's when the bus got there.
 * - `predictions`: every change to a stop's predicted time, in order: about a third of what the snapshots repeat.
 * - `alerts`: one row per alert (per distinct text) in effect during the hour, with when it appeared and went away.
 *
 * Times are epoch seconds. Trip tables use the feed's own (header) time; alerts use when we polled, since the alerts
 * feed's header time can be an hour or more stale.
 */
import { type Alert, CANCELED, type StopEvent, type TripUpdate } from './gtfsrt';

export type Kind = 'string' | 'u32' | 'i32' | 'bool';
export type Value = string | number | boolean | null;
export interface Column {
	name: string;
	kind: Kind;
	/** Row `i`'s value: `null` for a missing one, only where `nullable`. Columns are read a row group at a time. */
	at: (i: number) => Value;
	nullable: boolean;
}

export interface Table {
	columns: Column[];
	rows: number;
}

const col = (name: string, kind: Kind, at: (i: number) => Value, nullable = false): Column => ({ name, kind, at, nullable });
/** A column of one value per row of `rows` */
const of = <R>(rows: R[]) => (name: string, kind: Kind, f: (r: R) => Value, nullable = false): Column => col(name, kind, (i) => f(rows[i]), nullable);

/** A growable column of uint32s, kept in fixed-size chunks: growing never copies, or briefly doubles the memory */
class U32s {
	private chunks: Uint32Array[] = [];
	length = 0;
	push(v: number): number {
		const i = this.length++;
		if (i >>> 16 === this.chunks.length) this.chunks.push(new Uint32Array(1 << 16));
		this.chunks[i >>> 16][i & 0xffff] = v;
		return i;
	}
	get(i: number): number {
		return this.chunks[i >>> 16][i & 0xffff];
	}
	set(i: number, v: number): void {
		this.chunks[i >>> 16][i & 0xffff] = v;
	}
}

interface TripRow {
	trip: string;
	date: string;
	route: string;
	vehicle: string;
	first: number;
	last: number;
	n: number;
	canceledFirst: number;
	canceledLast: number;
	rel: number;
	delay: number;
	feedVersion: string;
	/** Its stop rows, by stop sequence (index + 1; 0 for none) */
	stops: number[];
}

/** The arrival, or the departure where there's no arrival */
const main = (arrival: StopEvent | null, departure: StopEvent | null): StopEvent | null => arrival ?? departure;
const differs = (a: StopEvent | null, b: StopEvent | null): boolean => !!a && !!b && (a.time !== b.time || a.scheduled !== b.scheduled);

/** A trip's stops, one row each, as parallel columns: there are ~100k in a busy hour, too many to be objects */
class Stops {
	trip = new U32s();
	seq = new U32s();
	rel = new U32s();
	time = new U32s();
	sched = new U32s();
	/** Only where the departure differs from the arrival (never, so far) */
	depTime = new U32s();
	depSched = new U32s();
	first = new U32s();
	last = new U32s();
	changed = new U32s();
	n = new U32s();
	stop: string[] = [];
	get length(): number {
		return this.trip.length;
	}
	add(trip: number, seq: number, ts: number): number {
		for (const c of [this.rel, this.time, this.sched, this.depTime, this.depSched, this.n]) c.push(0);
		for (const c of [this.first, this.last, this.changed]) c.push(ts);
		this.seq.push(seq);
		this.stop.push('');
		return this.trip.push(trip);
	}
}

export class TripTables {
	private trips: TripRow[] = [];
	private tripIdx = new Map<string, number>();
	private stops = new Stops();
	/** One copy of each stop ID, however many rows name it */
	private names = new Map<string, string>();
	/** `predictions`, as parallel columns: which stop row, when, and the predicted time (0: none) */
	private pStop = new U32s();
	private pTs = new U32s();
	private pTime = new U32s();

	private intern(s: string): string {
		let v = this.names.get(s);
		if (v === undefined) this.names.set(s, (v = s));
		return v;
	}

	/** Add one snapshot. `ts` is its header timestamp; `feedVersion` the G2 schedule it refers to. */
	add(ts: number, updates: Iterable<TripUpdate>, feedVersion: string): void {
		const S = this.stops;
		for (const u of updates) {
			const key = `${u.trip}_${u.date}`;
			let ti = this.tripIdx.get(key);
			if (ti === undefined) {
				ti = this.trips.length;
				this.tripIdx.set(key, ti);
				this.trips.push({ trip: u.trip, date: u.date, route: u.route, vehicle: '', first: ts, last: ts, n: 0, canceledFirst: 0, canceledLast: 0, rel: u.rel, delay: u.delay, feedVersion, stops: [] });
			}
			const t = this.trips[ti];
			t.last = ts;
			t.n++;
			t.rel = u.rel;
			t.delay = u.delay;
			t.route = u.route || t.route;
			t.vehicle = u.vehicle || t.vehicle;
			t.feedVersion = feedVersion;
			if (u.rel === CANCELED) {
				t.canceledFirst ||= ts;
				t.canceledLast = ts;
			}
			for (const s of u.stops) {
				const ev = main(s.arrival, s.departure);
				const time = ev?.time ?? 0;
				let si = (t.stops[s.seq] ?? 0) - 1;
				const isNew = si < 0;
				if (isNew) t.stops[s.seq] = (si = S.add(ti, s.seq, ts)) + 1;
				S.last.set(si, ts);
				S.n.set(si, S.n.get(si) + 1);
				S.rel.set(si, s.rel);
				if (s.stop && S.stop[si] !== s.stop) S.stop[si] = this.intern(s.stop);
				if (ev?.scheduled) S.sched.set(si, ev.scheduled);
				if (differs(s.arrival, s.departure)) {
					S.depTime.set(si, s.departure!.time);
					S.depSched.set(si, s.departure!.scheduled);
				}
				if (isNew || S.time.get(si) !== time) {
					S.time.set(si, time);
					S.changed.set(si, ts);
					this.pStop.push(si);
					this.pTs.push(ts);
					this.pTime.push(time);
				}
			}
		}
	}

	tables(): { trips: Table; stop_times: Table; predictions: Table } {
		const nz = (v: number): number | null => (v ? v : null);
		const tOrder = this.trips.map((_, i) => i).sort((a, b) => cmp(this.trips[a].trip, this.trips[b].trip) || cmp(this.trips[a].date, this.trips[b].date));
		const ts = tOrder.map((i) => this.trips[i]);
		const tc = of(ts);
		const trips: Table = {
			rows: ts.length,
			columns: [
				tc('trip_id', 'string', (t) => t.trip),
				tc('start_date', 'string', (t) => t.date),
				tc('route_id', 'string', (t) => t.route),
				tc('vehicle', 'string', (t) => t.vehicle || null, true),
				tc('first_seen', 'u32', (t) => t.first),
				tc('last_seen', 'u32', (t) => t.last),
				tc('n_obs', 'i32', (t) => t.n),
				tc('canceled_first', 'u32', (t) => nz(t.canceledFirst), true),
				tc('canceled_last', 'u32', (t) => nz(t.canceledLast), true),
				tc('rel', 'i32', (t) => t.rel),
				tc('delay', 'i32', (t) => t.delay),
				tc('feed_version', 'string', (t) => t.feedVersion),
			],
		};

		// Stop rows by trip (in the order above), then stop sequence: each trip's `stops` is already in sequence order
		const S = this.stops;
		const sOrder = new Uint32Array(S.length);
		let k = 0;
		for (const t of ts) for (const v of t.stops) if (v) sOrder[k++] = v - 1;
		const tripOf = (si: number): TripRow => this.trips[S.trip.get(si)];
		const sc = (name: string, kind: Kind, f: (si: number) => Value, nullable = false): Column => col(name, kind, (i) => f(sOrder[i]), nullable);
		const stop_times: Table = {
			rows: S.length,
			columns: [
				sc('trip_id', 'string', (si) => tripOf(si).trip),
				sc('start_date', 'string', (si) => tripOf(si).date),
				sc('stop_sequence', 'i32', (si) => S.seq.get(si)),
				sc('stop_id', 'string', (si) => S.stop[si]),
				sc('rel', 'i32', (si) => S.rel.get(si)),
				sc('sched', 'u32', (si) => nz(S.sched.get(si)), true),
				sc('time', 'u32', (si) => nz(S.time.get(si)), true),
				sc('dep_sched', 'u32', (si) => nz(S.depSched.get(si)), true),
				sc('dep_time', 'u32', (si) => nz(S.depTime.get(si)), true),
				sc('first_seen', 'u32', (si) => S.first.get(si)),
				sc('last_seen', 'u32', (si) => S.last.get(si)),
				sc('changed_at', 'u32', (si) => S.changed.get(si)),
				sc('n_obs', 'i32', (si) => S.n.get(si)),
			],
		};

		// Predictions were added in time order; a stable counting sort by stop row keeps that order within each stop
		const stopRank = new Uint32Array(S.length);
		sOrder.forEach((si, rank) => (stopRank[si] = rank));
		const n = this.pStop.length;
		const starts = new Uint32Array(S.length + 1);
		for (let i = 0; i < n; i++) starts[stopRank[this.pStop.get(i)] + 1]++;
		for (let r = 0; r < S.length; r++) starts[r + 1] += starts[r];
		const order = new Uint32Array(n);
		for (let i = 0; i < n; i++) order[starts[stopRank[this.pStop.get(i)]]++] = i;
		const pc = (name: string, kind: Kind, f: (p: number) => Value, nullable = false): Column => col(name, kind, (i) => f(order[i]), nullable);
		const predictions: Table = {
			rows: n,
			columns: [
				pc('trip_id', 'string', (p) => tripOf(this.pStop.get(p)).trip),
				pc('start_date', 'string', (p) => tripOf(this.pStop.get(p)).date),
				pc('stop_sequence', 'i32', (p) => S.seq.get(this.pStop.get(p))),
				pc('ts', 'u32', (p) => this.pTs.get(p)),
				pc('time', 'u32', (p) => nz(this.pTime.get(p)), true),
			],
		};
		return { trips, stop_times, predictions };
	}
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** One alerts snapshot: when we polled it, and its alerts */
export interface AlertSnapshot {
	polledAt: number;
	alerts: Alert[];
}

/** An alert's identity: its ID and everything it says. An ID whose text changes is a new row. */
export const alertKey = (a: Alert): string => JSON.stringify([a.id, a.periods, a.routes, a.stops, a.trips, a.cause, a.effect, a.header, a.description, a.url]);

interface AlertRow {
	alert: Alert;
	from: number;
	until: number;
}

/**
 * Alerts in effect during `[start, end)`. `snapshots` are in poll order, and must include the last one polled before
 * `start` if there is one: the poller only stores the feed when it changes, so that one says what was in effect at
 * `start`. An alert's `from` is when it first appeared (not before `start`), and `until` when a later snapshot
 * first lacked it, or null if it was still in the last one.
 */
export function alertsTable(snapshots: AlertSnapshot[], start: number, end: number): Table {
	const rows = new Map<string, AlertRow>();
	let open = new Map<string, AlertRow>();
	const lead = snapshots.filter((s) => s.polledAt < start).at(-1);
	for (const snap of [...(lead ? [lead] : []), ...snapshots.filter((s) => s.polledAt >= start && s.polledAt < end)]) {
		const at = Math.max(snap.polledAt, start);
		const now = new Map<string, AlertRow>();
		for (const a of snap.alerts) {
			const key = alertKey(a);
			if (now.has(key)) continue; // NJT repeats entities within a snapshot
			let row = open.get(key);
			if (!row) {
				row = { alert: a, from: at, until: 0 };
				rows.set(`${key}@${at}`, row);
			}
			now.set(key, row);
		}
		for (const [key, row] of open) if (!now.has(key)) row.until = at;
		open = now;
	}
	const rs = [...rows.values()].sort((a, b) => a.from - b.from || cmp(a.alert.id, b.alert.id));
	const ac = of(rs);
	const join = (xs: string[]): string | null => (xs.length ? [...new Set(xs)].join(',') : null);
	return {
		rows: rs.length,
		columns: [
			ac('alert_id', 'string', (r) => r.alert.id),
			ac('routes', 'string', (r) => join(r.alert.routes), true),
			ac('stops', 'string', (r) => join(r.alert.stops), true),
			ac('trips', 'string', (r) => join(r.alert.trips), true),
			ac('active_start', 'u32', (r) => r.alert.periods[0]?.[0] || null, true),
			ac('active_end', 'u32', (r) => r.alert.periods[0]?.[1] || null, true),
			ac('periods', 'i32', (r) => r.alert.periods.length),
			ac('cause', 'i32', (r) => r.alert.cause),
			ac('effect', 'i32', (r) => r.alert.effect),
			ac('header', 'string', (r) => r.alert.header),
			ac('description', 'string', (r) => r.alert.description),
			ac('url', 'string', (r) => r.alert.url || null, true),
			ac('from', 'u32', (r) => r.from),
			ac('until', 'u32', (r) => r.until || null, true),
		],
	};
}
