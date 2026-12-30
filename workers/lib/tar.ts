/**
 * Just enough tar (POSIX pax) to write and read bundles of snapshots (`bundle.ts`): regular files, each with a pax
 * header of extra fields. Any tar reads what this writes (`tar -xf`); this reads only what it writes, plus pax global
 * headers, which it skips.
 */

const BLOCK = 512;
const enc = new TextEncoder();
const dec = new TextDecoder();

export interface TarFile {
	name: string;
	data: Uint8Array;
	/** Epoch ms; pax keeps it to the millisecond */
	mtime: number;
	/** Pax fields besides `path`, `size` and `mtime` */
	pax: Record<string, string>;
}

/** Two empty blocks end an archive */
export const TAR_END = new Uint8Array(2 * BLOCK);

const padding = (size: number): number => (BLOCK - (size % BLOCK)) % BLOCK;
const digits = (n: number): number => String(n).length;

/** `"{length} {key}={value}\n"`, where the length counts itself */
function paxRecord(key: string, value: string): string {
	const body = enc.encode(` ${key}=${value}\n`).length;
	let len = body + digits(body);
	while (len !== body + digits(len)) len = body + digits(len);
	return `${len} ${key}=${value}\n`;
}

function parsePax(data: Uint8Array): Record<string, string> {
	const fields: Record<string, string> = {};
	for (let pos = 0; pos < data.length; ) {
		const space = data.indexOf(0x20, pos);
		const len = Number(dec.decode(data.subarray(pos, space)));
		if (!(space > pos && len > 0)) throw new Error(`Bad pax record at byte ${pos}`);
		const record = dec.decode(data.subarray(space + 1, pos + len - 1));
		const eq = record.indexOf('=');
		fields[record.slice(0, eq)] = record.slice(eq + 1);
		pos += len;
	}
	return fields;
}

function octal(n: number, width: number): string {
	return n.toString(8).padStart(width - 1, '0') + '\0';
}

function header(name: string, size: number, mtimeS: number, type: '0' | 'x'): Uint8Array {
	const h = new Uint8Array(BLOCK);
	const put = (s: string, at: number) => h.set(enc.encode(s), at);
	const nameBytes = enc.encode(name);
	h.set(nameBytes.subarray(0, 100), 0);
	put(octal(0o644, 8), 100);
	put(octal(0, 8), 108);
	put(octal(0, 8), 116);
	put(octal(size, 12), 124);
	put(octal(mtimeS, 12), 136);
	put('        ', 148);
	put(type, 156);
	put('ustar\0' + '00', 257);
	const sum = h.reduce((n, b) => n + b, 0);
	put(octal(sum, 7) + ' ', 148);
	return h;
}

/** `ms` as decimal seconds, exactly: `1767024012.345` */
const paxTime = (ms: number): string => `${Math.floor(ms / 1000)}.${String(ms % 1000).padStart(3, '0')}`;

/** A file's blocks: its pax header, its own header, its data, and the padding to a whole block */
export function tarFile({ name, data, mtime, pax }: TarFile): Uint8Array[] {
	if (!Number.isInteger(mtime) || mtime < 0) throw new Error(`Bad mtime for ${name}: ${mtime}`);
	const fields: [string, string][] = [...(enc.encode(name).length > 100 ? [['path', name] as [string, string]] : []), ['mtime', paxTime(mtime)], ...Object.entries(pax)];
	const records = enc.encode(fields.map(([k, v]) => paxRecord(k, v)).join(''));
	const base = name.slice(name.lastIndexOf('/') + 1);
	const seconds = Math.floor(mtime / 1000);
	return [
		header(`PaxHeaders/${base}`, records.length, seconds, 'x'),
		records,
		new Uint8Array(padding(records.length)),
		header(name, data.length, seconds, '0'),
		data,
		new Uint8Array(padding(data.length)),
	];
}

/** Reads exactly `n` bytes at a time from a stream of chunks */
class Reader {
	private chunk: Uint8Array = new Uint8Array(0);
	private pos = 0;
	constructor(private chunks: AsyncIterator<Uint8Array>) {}

	/** `n` bytes, or `null` if the stream has ended exactly here */
	async read(n: number): Promise<Uint8Array | null> {
		const out = new Uint8Array(n);
		let filled = 0;
		while (filled < n) {
			if (this.pos === this.chunk.length) {
				const next = await this.chunks.next();
				if (next.done) {
					if (filled === 0) return null;
					throw new Error(`Tar ended mid-block: wanted ${n} bytes, got ${filled}`);
				}
				[this.chunk, this.pos] = [next.value, 0];
				continue;
			}
			const take = Math.min(n - filled, this.chunk.length - this.pos);
			out.set(this.chunk.subarray(this.pos, this.pos + take), filled);
			[filled, this.pos] = [filled + take, this.pos + take];
		}
		return out;
	}

	async need(n: number): Promise<Uint8Array> {
		const out = await this.read(n);
		if (!out) throw new Error(`Tar ended early: wanted ${n} more bytes`);
		return out;
	}
}

const field = (h: Uint8Array, at: number, len: number): string => {
	const end = h.subarray(at, at + len).indexOf(0);
	return dec.decode(h.subarray(at, end < 0 ? at + len : at + end));
};

function checkHeader(h: Uint8Array): void {
	const sum = h.reduce((n, b, i) => n + (i >= 148 && i < 156 ? 0x20 : b), 0);
	const stored = parseInt(field(h, 148, 8).trim(), 8);
	if (sum !== stored) throw new Error(`Bad tar header checksum: ${stored}, computed ${sum}`);
}

/** The files of a tar, in order. The whole stream is read, through the end of the archive. */
export async function* untar(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<TarFile> {
	const r = new Reader(chunks[Symbol.asyncIterator]());
	let pax: Record<string, string> = {};
	for (;;) {
		const h = await r.read(BLOCK);
		if (!h) throw new Error('Tar has no end');
		if (h.every((b) => b === 0)) {
			// The end: nothing but empty blocks may follow
			for (let rest; (rest = await r.read(BLOCK)); ) if (!rest.every((b) => b === 0)) throw new Error('Data after the end of the tar');
			return;
		}
		checkHeader(h);
		const size = parseInt(field(h, 124, 12), 8);
		const type = String.fromCharCode(h[156]);
		const data = size ? await r.need(size) : new Uint8Array(0);
		if (padding(size)) await r.need(padding(size));
		if (type === 'x') {
			pax = parsePax(data);
			continue;
		}
		if (type === 'g') continue;
		if (type !== '0' && type !== '\0') throw new Error(`Unsupported tar entry type ${JSON.stringify(type)}`);
		const { path, mtime, ...rest } = pax;
		let ms = parseInt(field(h, 136, 12), 8) * 1000;
		if (mtime !== undefined) {
			const [s, frac = ''] = mtime.split('.');
			ms = Number(s) * 1000 + Number(frac.padEnd(3, '0').slice(0, 3));
		}
		const prefix = field(h, 345, 155);
		yield { name: path ?? (prefix ? `${prefix}/` : '') + field(h, 0, 100), data, mtime: ms, pax: rest };
		pax = {};
	}
}
