/**
 * Streaming reads of GTFS zips: members are inflated and parsed a chunk at a time, so a Worker (128 MB of memory) can
 * read the G2 bus schedule's 128 MB `stop_times.txt` and 93 MB `shapes.txt`. Zips are read through `ZipSource`, by
 * byte range, so on R2 only the members a product needs are fetched.
 */

export interface ZipSource {
	size: number;
	/** `length` bytes from `offset` */
	read(offset: number, length: number): Promise<Uint8Array>;
	/** The same, as a stream */
	stream(offset: number, length: number): Promise<ReadableStream<Uint8Array>>;
}

/** A zip held in memory */
export const bytesSource = (bytes: Uint8Array): ZipSource => ({
	size: bytes.length,
	read: async (offset, length) => bytes.subarray(offset, offset + length),
	stream: async (offset, length) => new Blob([bytes.subarray(offset, offset + length)]).stream(),
});

interface Member {
	method: number;
	compressed: number;
	/** Offset of its local header */
	header: number;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

export class GtfsZip {
	private constructor(
		private src: ZipSource,
		readonly members: Map<string, Member>,
	) {}

	/** Reads the central directory (at the end of the zip) */
	static async open(src: ZipSource): Promise<GtfsZip> {
		const tail = Math.min(src.size, 65_557);
		const end = await src.read(src.size - tail, tail);
		const ev = new DataView(end.buffer, end.byteOffset, end.byteLength);
		let at = -1;
		for (let i = end.length - 22; i >= 0; i--) {
			if (ev.getUint32(i, true) === EOCD) {
				at = i;
				break;
			}
		}
		if (at < 0) throw new Error('Not a zip: no end-of-central-directory record');
		const count = ev.getUint16(at + 10, true);
		const dirSize = ev.getUint32(at + 12, true);
		const dirOffset = ev.getUint32(at + 16, true);
		if (count === 0xffff || dirOffset === 0xffffffff) throw new Error('Zip64 archives are not supported');
		const dir = await src.read(dirOffset, dirSize);
		const dv = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
		const members = new Map<string, Member>();
		for (let pos = 0, n = 0; n < count; n++) {
			if (dv.getUint32(pos, true) !== CENTRAL) throw new Error(`Bad central directory entry at ${pos}`);
			const nameLen = dv.getUint16(pos + 28, true);
			const name = new TextDecoder().decode(dir.subarray(pos + 46, pos + 46 + nameLen));
			members.set(name, {
				method: dv.getUint16(pos + 10, true),
				compressed: dv.getUint32(pos + 20, true),
				header: dv.getUint32(pos + 42, true),
			});
			pos += 46 + nameLen + dv.getUint16(pos + 30, true) + dv.getUint16(pos + 32, true);
		}
		return new GtfsZip(src, members);
	}

	has(name: string): boolean {
		return this.members.has(name);
	}

	/** `name`'s inflated bytes, as a stream */
	async stream(name: string): Promise<ReadableStream<Uint8Array>> {
		const m = this.members.get(name);
		if (!m) throw new Error(`No ${name} in the zip`);
		const head = await this.src.read(m.header, 30);
		const hv = new DataView(head.buffer, head.byteOffset, head.byteLength);
		if (hv.getUint32(0, true) !== LOCAL) throw new Error(`Bad local header for ${name}`);
		const start = m.header + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
		const raw = await this.src.stream(start, m.compressed);
		if (m.method === 0) return raw;
		if (m.method !== 8) throw new Error(`${name}: unsupported compression method ${m.method}`);
		return raw.pipeThrough(new DecompressionStream('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
	}

	/** `name`'s rows, as objects keyed by its header */
	async *rows(name: string): AsyncGenerator<Record<string, string>> {
		let cols: string[] | null = null;
		for await (const fields of csvRows(await this.stream(name))) {
			if (!cols) {
				cols = fields.map((c, i) => (i === 0 ? c.replace(/^\uFEFF/, '') : c));
				continue;
			}
			const row: Record<string, string> = {};
			for (let i = 0; i < cols.length; i++) row[cols[i]] = fields[i] ?? '';
			yield row;
		}
	}

	/**
	 * `name`'s rows as arrays of the `want`ed columns, in that order (a missing column reads as ''). Faster than `rows`
	 * for the big files.
	 */
	async *pick<K extends string>(name: string, want: readonly K[]): AsyncGenerator<string[]> {
		let idx: number[] | null = null;
		for await (const fields of csvRows(await this.stream(name))) {
			if (!idx) {
				const cols = fields.map((c, i) => (i === 0 ? c.replace(/^\uFEFF/, '') : c));
				idx = want.map((w) => cols.indexOf(w));
				continue;
			}
			yield idx.map((i) => (i < 0 ? '' : (fields[i] ?? '')));
		}
	}

	async all(name: string): Promise<Record<string, string>[]> {
		const out: Record<string, string>[] = [];
		for await (const row of this.rows(name)) out.push(row);
		return out;
	}
}

/**
 * CSV records from a byte stream: `\n` or `\r\n` line endings, `"`-quoted fields (with `""` escapes and embedded
 * newlines), and leading spaces after a comma dropped (as pandas' `skipinitialspace`). Blank lines are skipped.
 */
export async function* csvRows(stream: ReadableStream<Uint8Array>): AsyncGenerator<string[]> {
	const decoder = new TextDecoder();
	let rest = '';
	// A record whose quotes span lines
	let pending = '';
	const reader = stream.getReader();
	for (;;) {
		const { value, done } = await reader.read();
		const text = done ? rest + decoder.decode() : rest + decoder.decode(value, { stream: true });
		const lines = text.split('\n');
		rest = done ? '' : lines.pop()!;
		for (let line of lines) {
			if (line.endsWith('\r')) line = line.slice(0, -1);
			if (pending) {
				line = `${pending}\n${line}`;
				pending = '';
			}
			if (!line.includes('"')) {
				if (line) yield line.includes(', ') ? line.split(',').map((f) => f.trimStart()) : line.split(',');
				continue;
			}
			const fields = parseQuoted(line);
			if (fields === null) pending = line;
			else yield fields;
		}
		if (done) break;
	}
	if (pending) throw new Error(`Unterminated quoted field: ${pending.slice(0, 80)}`);
}

/** Fields of one record with quotes in it; null if a quoted field continues on the next line */
function parseQuoted(line: string): string[] | null {
	const out: string[] = [];
	let i = 0;
	for (;;) {
		while (line[i] === ' ') i++;
		if (line[i] === '"') {
			let field = '';
			i++;
			for (;;) {
				const q = line.indexOf('"', i);
				if (q < 0) return null;
				field += line.slice(i, q);
				if (line[q + 1] === '"') {
					field += '"';
					i = q + 2;
					continue;
				}
				i = q + 1;
				break;
			}
			// Anything between the closing quote and the comma belongs to the field, as in pandas
			const comma = line.indexOf(',', i);
			field += comma < 0 ? line.slice(i) : line.slice(i, comma);
			out.push(field);
			if (comma < 0) return out;
			i = comma + 1;
		} else {
			const comma = line.indexOf(',', i);
			if (comma < 0) {
				out.push(line.slice(i));
				return out;
			}
			out.push(line.slice(i, comma));
			i = comma + 1;
		}
	}
}

/** `YYYYMMDD` for a `YYYY-MM-DD` date */
export const ymd = (day: string): string => day.replaceAll('-', '');

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

/** The day of the week (0 = Sunday) of a `YYYY-MM-DD` date */
export const dow = (day: string): number => new Date(`${day}T12:00:00Z`).getUTCDay();

export const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** A schedule's calendar: which services run on which days */
export class Calendar {
	constructor(
		readonly calendar: Record<string, string>[],
		readonly dates: Record<string, string>[],
	) {}

	static async read(zip: GtfsZip): Promise<Calendar> {
		return new Calendar(zip.has('calendar.txt') ? await zip.all('calendar.txt') : [], zip.has('calendar_dates.txt') ? await zip.all('calendar_dates.txt') : []);
	}

	/** Service IDs running on `day` (`YYYY-MM-DD`) */
	servicesOn(day: string): Set<string> {
		const d = ymd(day);
		const col = WEEKDAYS[dow(day)];
		const out = new Set(this.calendar.filter((c) => c[col] === '1' && c.start_date <= d && c.end_date >= d).map((c) => c.service_id));
		for (const e of this.dates) if (e.date === d && e.exception_type === '1') out.add(e.service_id);
		for (const e of this.dates) if (e.date === d && e.exception_type === '2') out.delete(e.service_id);
		return out;
	}

	/** Every day the calendar mentions, in order */
	span(): string[] {
		const days = new Set<string>();
		const iso = (s: string) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
		for (const c of this.calendar) for (let d = iso(c.start_date); ymd(d) <= c.end_date; d = addDays(d, 1)) days.add(d);
		for (const e of this.dates) days.add(iso(e.date));
		return [...days].sort();
	}
}
