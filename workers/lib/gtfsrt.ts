/** Just enough protobuf to read a GTFS-RT `FeedMessage`'s header timestamp, vehicle positions, trip updates and alerts, without a library. */

function varint(buf: Uint8Array, pos: number): [number, number] {
	let value = 0;
	let scale = 1;
	for (let i = pos; i < buf.length && i < pos + 10; i++) {
		value += (buf[i] & 0x7f) * scale;
		if (buf[i] < 0x80) return [value, i + 1];
		scale *= 128;
	}
	throw new Error(`Bad varint at byte ${pos}`);
}

interface Field {
	num: number;
	/** Varint fields only */
	value?: number;
	/** Payload range, for length-delimited fields */
	start: number;
	end: number;
}

function readField(buf: Uint8Array, pos: number): Field {
	const [tag, p] = varint(buf, pos);
	const num = Math.floor(tag / 8);
	const wire = tag % 8;
	let field: Field;
	if (wire === 0) {
		const [value, end] = varint(buf, p);
		field = { num, value, start: p, end };
	} else if (wire === 2) {
		const [len, start] = varint(buf, p);
		field = { num, start, end: start + len };
	} else if (wire === 1 || wire === 5) {
		field = { num, start: p, end: p + (wire === 1 ? 8 : 4) };
	} else {
		throw new Error(`Unsupported wire type ${wire} at byte ${pos}`);
	}
	if (field.end > buf.length) throw new Error(`Truncated field ${num} at byte ${pos}`);
	return field;
}

export interface Header {
	/** `FeedHeader.timestamp`: epoch seconds */
	timestamp: number;
	/** Everything after the header, i.e. the entities. Byte-equal bodies mean only the header changed. */
	body: Uint8Array;
}

export function parseHeader(buf: Uint8Array): Header {
	const header = readField(buf, 0);
	if (header.num !== 1) throw new Error(`Expected FeedMessage.header first, got field ${header.num}`);
	for (let pos = header.start; pos < header.end; ) {
		const f = readField(buf, pos);
		if (f.num === 3 && f.value) return { timestamp: f.value, body: buf.subarray(header.end) };
		pos = f.end;
	}
	throw new Error('FeedHeader has no timestamp');
}

/** One vehicle's entry in a `VehiclePosition` feed. Fields NJT leaves out are `''`. */
export interface Fix {
	vehicle: string;
	route: string;
	trip: string;
	/** The trip's scheduled start, `HH:MM:SS` (past 24:00 for trips after midnight) */
	start: string;
	/** When the bus reported, epoch seconds */
	t: number;
	lat: number;
	lon: number;
}

const utf8 = new TextDecoder();

function* fields(buf: Uint8Array, start: number, end: number): Generator<Field> {
	for (let pos = start; pos < end; ) {
		const f = readField(buf, pos);
		yield f;
		pos = f.end;
	}
}

/** Vehicles without a position or a time are skipped */
export function* readVehicles(buf: Uint8Array): Generator<Fix> {
	const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	const text = (f: Field): string => utf8.decode(buf.subarray(f.start, f.end));
	for (const entity of fields(buf, 0, buf.length)) {
		if (entity.num !== 2) continue;
		for (const position of fields(buf, entity.start, entity.end)) {
			if (position.num !== 4) continue;
			const fix: Fix = { vehicle: '', route: '', trip: '', start: '', t: 0, lat: NaN, lon: NaN };
			for (const f of fields(buf, position.start, position.end)) {
				if (f.num === 1) {
					for (const g of fields(buf, f.start, f.end)) {
						if (g.num === 1) fix.trip = text(g);
						else if (g.num === 2) fix.start = text(g);
						else if (g.num === 5) fix.route = text(g);
					}
				} else if (f.num === 2) {
					for (const g of fields(buf, f.start, f.end)) {
						if (g.num === 1) fix.lat = view.getFloat32(g.start, true);
						else if (g.num === 2) fix.lon = view.getFloat32(g.start, true);
					}
				} else if (f.num === 5) {
					fix.t = f.value!;
				} else if (f.num === 8) {
					for (const g of fields(buf, f.start, f.end)) if (g.num === 1) fix.vehicle = text(g);
				}
			}
			if (fix.vehicle && fix.t && fix.lat && fix.lon) yield fix;
		}
	}
}

/** A varint field's value as a protobuf `int32`. Negative ones take ten bytes, of which only the low 32 bits count. */
function int32(buf: Uint8Array, f: Field): number {
	let v = 0;
	for (let i = 0; i < 5; i++) {
		const b = buf[f.start + i];
		v |= (b & 0x7f) << (7 * i);
		if (b < 0x80) break;
	}
	return v | 0;
}

/** Arrival or departure: epoch seconds, 0 where NJT leaves them out. NJT's `delay` is always `time - scheduled`. */
export interface StopEvent {
	time: number;
	scheduled: number;
}

/** `StopTimeUpdate.schedule_relationship` */
export const SCHEDULED = 0;
export const SKIPPED = 1;
export const NO_DATA = 2;

export interface StopUpdate {
	seq: number;
	stop: string;
	/** `SCHEDULED`, `SKIPPED` or `NO_DATA` */
	rel: number;
	arrival: StopEvent | null;
	departure: StopEvent | null;
}

/** `TripDescriptor.schedule_relationship` */
export const CANCELED = 3;

/** One trip's entry in a `TripUpdate` feed. Fields NJT leaves out are `''` or 0. */
export interface TripUpdate {
	trip: string;
	/** `YYYYMMDD` */
	date: string;
	route: string;
	/** `TripDescriptor.schedule_relationship`: 0 scheduled, `CANCELED` = 3 */
	rel: number;
	/** `VehicleDescriptor.label` (NJT's vehicle IDs) */
	vehicle: string;
	/** When the prediction was made, epoch seconds */
	timestamp: number;
	/** Seconds; `int32`, so may be negative */
	delay: number;
	stops: StopUpdate[];
}

function stopEvent(buf: Uint8Array, f: Field): StopEvent {
	const ev: StopEvent = { time: 0, scheduled: 0 };
	for (const g of fields(buf, f.start, f.end)) {
		if (g.num === 2) ev.time = g.value!;
		else if (g.num === 4) ev.scheduled = g.value!;
	}
	return ev;
}

export function* readTripUpdates(buf: Uint8Array): Generator<TripUpdate> {
	const text = (f: Field): string => utf8.decode(buf.subarray(f.start, f.end));
	for (const entity of fields(buf, 0, buf.length)) {
		if (entity.num !== 2) continue;
		for (const tu of fields(buf, entity.start, entity.end)) {
			if (tu.num !== 3) continue;
			const u: TripUpdate = { trip: '', date: '', route: '', rel: 0, vehicle: '', timestamp: 0, delay: 0, stops: [] };
			for (const f of fields(buf, tu.start, tu.end)) {
				if (f.num === 1) {
					for (const g of fields(buf, f.start, f.end)) {
						if (g.num === 1) u.trip = text(g);
						else if (g.num === 3) u.date = text(g);
						else if (g.num === 4) u.rel = g.value!;
						else if (g.num === 5) u.route = text(g);
					}
				} else if (f.num === 2) {
					const s: StopUpdate = { seq: 0, stop: '', rel: SCHEDULED, arrival: null, departure: null };
					for (const g of fields(buf, f.start, f.end)) {
						if (g.num === 1) s.seq = g.value!;
						else if (g.num === 2) s.arrival = stopEvent(buf, g);
						else if (g.num === 3) s.departure = stopEvent(buf, g);
						else if (g.num === 4) s.stop = text(g);
						else if (g.num === 5) s.rel = g.value!;
					}
					u.stops.push(s);
				} else if (f.num === 3) {
					for (const g of fields(buf, f.start, f.end)) if (g.num === 2) u.vehicle = text(g);
				} else if (f.num === 4) {
					u.timestamp = f.value!;
				} else if (f.num === 5) {
					u.delay = int32(buf, f);
				}
			}
			if (u.trip) yield u;
		}
	}
}

/** One entry in an `Alert` feed. NJT sets no cause or effect, so both are "unknown", and names only routes. */
export interface Alert {
	id: string;
	/** `[start, end]` pairs, epoch seconds; 0 for an open end */
	periods: [number, number][];
	routes: string[];
	stops: string[];
	trips: string[];
	cause: number;
	effect: number;
	/** NJT puts the route number here */
	header: string;
	description: string;
	url: string;
}

/** A `TranslatedString`'s first translation */
function translated(buf: Uint8Array, f: Field): string {
	for (const t of fields(buf, f.start, f.end)) {
		if (t.num !== 1) continue;
		for (const g of fields(buf, t.start, t.end)) if (g.num === 1) return utf8.decode(buf.subarray(g.start, g.end));
	}
	return '';
}

export function* readAlerts(buf: Uint8Array): Generator<Alert> {
	const text = (f: Field): string => utf8.decode(buf.subarray(f.start, f.end));
	for (const entity of fields(buf, 0, buf.length)) {
		if (entity.num !== 2) continue;
		let id = '';
		let alert: Field | null = null;
		for (const f of fields(buf, entity.start, entity.end)) {
			if (f.num === 1) id = text(f);
			else if (f.num === 5) alert = f;
		}
		if (!alert) continue;
		// Unset, `cause` and `effect` mean UNKNOWN_CAUSE (1) and UNKNOWN_EFFECT (8), the proto's defaults
		const a: Alert = { id, periods: [], routes: [], stops: [], trips: [], cause: 1, effect: 8, header: '', description: '', url: '' };
		for (const f of fields(buf, alert.start, alert.end)) {
			if (f.num === 1) {
				const p: [number, number] = [0, 0];
				for (const g of fields(buf, f.start, f.end)) {
					if (g.num === 1) p[0] = g.value!;
					else if (g.num === 2) p[1] = g.value!;
				}
				a.periods.push(p);
			} else if (f.num === 5) {
				for (const g of fields(buf, f.start, f.end)) {
					if (g.num === 2) a.routes.push(text(g));
					else if (g.num === 5) a.stops.push(text(g));
					else if (g.num === 4) for (const h of fields(buf, g.start, g.end)) if (h.num === 1) a.trips.push(text(h));
				}
			} else if (f.num === 6) {
				a.cause = f.value!;
			} else if (f.num === 7) {
				a.effect = f.value!;
			} else if (f.num === 8) {
				a.url = translated(buf, f);
			} else if (f.num === 10) {
				a.header = translated(buf, f);
			} else if (f.num === 11) {
				a.description = translated(buf, f);
			}
		}
		yield a;
	}
}
