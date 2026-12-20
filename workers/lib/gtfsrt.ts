/** Just enough protobuf to read a GTFS-RT `FeedMessage`'s header timestamp, and its vehicle positions, without a library. */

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
