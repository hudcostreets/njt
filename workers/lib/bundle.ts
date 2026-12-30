/**
 * Bundles: an hour of one feed's raw snapshots in one file (`bundleKey`), ~20-30x smaller than the snapshots were.
 *
 * A bundle is a tar (`tar.ts`) of the snapshots, in key order, compressed with zstd. Each file is named by the
 * snapshot's key, and its pax header keeps the rest of what R2 knew of it:
 * - `mtime`: when it was written (R2's `uploaded`), to the millisecond;
 * - `SCHILY.xattr.user.r2.{name}`: each field of its `customMetadata` (`polled_at`, `header_ts`);
 * - `SCHILY.xattr.user.mime_type`: its `contentType`;
 * - `SCHILY.xattr.user.sha256`: the SHA-256 of its bytes.
 * `tar --zstd -xf` gives back the snapshots, and those fields as extended attributes, where the system keeps them.
 *
 * Consecutive snapshots barely differ, so zstd needs to see back past the last one or two (trip updates are 3.5-5 MB
 * each): an 8 MB window, with long-distance matching. Level 19, with its search tables trimmed, keeps the compressor to
 * ~40 MB, and the window keeps a reader's to ~9 MB, both well inside a Worker's 128 MB. It runs on `node:zlib`'s
 * native zstd, which Workers have with `nodejs_compat`.
 */
import { once } from 'node:events';
import { constants, createZstdCompress, createZstdDecompress } from 'node:zlib';
import { type TarFile, TAR_END, tarFile, untar } from './tar';

/** A snapshot, with what R2 knows of it */
export interface Snapshot {
	key: string;
	data: Uint8Array;
	/** When it was written, epoch ms */
	uploaded: number;
	customMetadata: Record<string, string>;
	contentType?: string;
}

/** A snapshot, as the check that a bundle holds it exactly compares it */
export interface Member {
	key: string;
	size: number;
	sha256: string;
	uploaded: number;
	customMetadata: Record<string, string>;
	contentType?: string;
}

/** Fixed, so that a bundle's bytes depend only on what's in it */
export const ZSTD_PARAMS: Record<number, number> = {
	[constants.ZSTD_c_compressionLevel]: 19,
	[constants.ZSTD_c_windowLog]: 23,
	[constants.ZSTD_c_enableLongDistanceMatching]: 1,
	[constants.ZSTD_c_chainLog]: 22,
	[constants.ZSTD_c_hashLog]: 21,
	[constants.ZSTD_c_checksumFlag]: 1,
};
/** The most a reader will hold of what it has decompressed: 32 MB, room for a larger window later */
const WINDOW_LOG_MAX = 25;

const META = 'SCHILY.xattr.user.r2.';
const MIME = 'SCHILY.xattr.user.mime_type';
const SHA = 'SCHILY.xattr.user.sha256';

export async function sha256(data: Uint8Array): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
	return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function member(s: Snapshot): Promise<Member> {
	return {
		key: s.key,
		size: s.data.length,
		sha256: await sha256(s.data),
		uploaded: s.uploaded,
		customMetadata: s.customMetadata,
		...(s.contentType === undefined ? {} : { contentType: s.contentType }),
	};
}

/** Writes snapshots, in key order, into a bundle held in memory */
export class BundleWriter {
	private z = createZstdCompress({ params: ZSTD_PARAMS });
	private out: Uint8Array[] = [];
	private size = 0;
	private last = '';
	readonly members: Member[] = [];
	private failed: Error | null = null;

	/** `maxBytes`: give up (throw) if the bundle grows past it, rather than run out of memory */
	constructor(private maxBytes = Infinity) {
		this.z.on('data', (chunk: Uint8Array) => {
			this.out.push(chunk);
			this.size += chunk.length;
			if (this.size > this.maxBytes && !this.failed) this.fail(new Error(`Bundle passed ${this.maxBytes} bytes`));
		});
		this.z.on('error', (e: Error) => this.failed ??= e);
	}

	private fail(e: Error) {
		this.failed = e;
		this.z.destroy();
	}

	/** Until the compressor emits `event`, or closes (when it fails) */
	private until(event: 'drain' | 'end'): Promise<void> {
		return new Promise((resolve) => {
			const done = () => {
				this.z.off(event, done);
				this.z.off('close', done);
				resolve();
			};
			this.z.on(event, done);
			this.z.on('close', done);
		});
	}

	private async write(chunk: Uint8Array): Promise<void> {
		if (this.failed) throw this.failed;
		if (!chunk.length) return;
		if (!this.z.write(chunk)) await this.until('drain');
		if (this.failed) throw this.failed;
	}

	async add(s: Snapshot): Promise<Member> {
		if (s.key <= this.last) throw new Error(`Out of order: ${s.key} after ${this.last}`);
		this.last = s.key;
		const m = await member(s);
		const pax: Record<string, string> = {};
		for (const k of Object.keys(s.customMetadata).sort()) pax[META + k] = s.customMetadata[k];
		if (s.contentType !== undefined) pax[MIME] = s.contentType;
		pax[SHA] = m.sha256;
		for (const chunk of tarFile({ name: s.key, data: s.data, mtime: s.uploaded, pax })) await this.write(chunk);
		this.members.push(m);
		return m;
	}

	/** Frees the compressor, if the bundle won't be finished */
	abort(): void {
		if (!this.failed) this.fail(new Error('Aborted'));
	}

	/** The whole bundle */
	async finish(): Promise<Uint8Array> {
		await this.write(TAR_END);
		const ended = this.until('end');
		this.z.end();
		await ended;
		if (this.failed) throw this.failed;
		const bytes = new Uint8Array(this.size);
		let at = 0;
		for (const chunk of this.out) {
			bytes.set(chunk, at);
			at += chunk.length;
		}
		this.out = [];
		return bytes;
	}
}

async function* unzstd(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
	const z = createZstdDecompress({ params: { [constants.ZSTD_d_windowLogMax]: WINDOW_LOG_MAX } });
	const pump = (async () => {
		for await (const chunk of chunks) if (!z.write(chunk)) await once(z, 'drain');
		z.end();
	})();
	pump.catch((e: Error) => z.destroy(e));
	for await (const chunk of z) yield chunk as Uint8Array;
	await pump;
}

function snapshot({ name, data, mtime, pax }: TarFile): Snapshot & { sha256?: string } {
	const customMetadata: Record<string, string> = {};
	for (const [k, v] of Object.entries(pax)) if (k.startsWith(META)) customMetadata[k.slice(META.length)] = v;
	return {
		key: name,
		data,
		uploaded: mtime,
		customMetadata,
		...(pax[MIME] === undefined ? {} : { contentType: pax[MIME] }),
		...(pax[SHA] === undefined ? {} : { sha256: pax[SHA] }),
	};
}

/**
 * A bundle's snapshots, in order, as it streams in: one at a time in memory. It checks each against the hash stored
 * with it, and zstd checks the whole against its own checksum at the end.
 */
export async function* readBundle(chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>): AsyncGenerator<Snapshot> {
	const source = Symbol.asyncIterator in chunks ? chunks : (async function* () { yield* chunks; })();
	for await (const file of untar(unzstd(source))) {
		const { sha256: stored, ...s } = snapshot(file);
		if (stored !== undefined && stored !== (await sha256(s.data))) throw new Error(`${s.key}: bytes don't match their SHA-256`);
		yield s;
	}
}

/** What's in a bundle, read through */
export async function bundleMembers(chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>): Promise<Member[]> {
	const members: Member[] = [];
	for await (const s of readBundle(chunks)) members.push(await member(s));
	return members;
}

const same = (a: Record<string, string>, b: Record<string, string>): boolean =>
	JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/** How `actual` (a bundle, read back) differs from `expected` (what went in): nothing, if it's exactly the same */
export function differences(expected: Member[], actual: Member[]): string[] {
	const problems: string[] = [];
	if (actual.length !== expected.length) problems.push(`${actual.length} members, expected ${expected.length}`);
	for (let i = 0; i < Math.max(expected.length, actual.length); i++) {
		const [e, a] = [expected[i], actual[i]];
		if (!e) problems.push(`#${i}: unexpected ${a.key}`);
		else if (!a) problems.push(`#${i}: missing ${e.key}`);
		else {
			const fields = (['key', 'size', 'sha256', 'uploaded', 'contentType', 'customMetadata'] as const)
				.filter((f) => (f === 'customMetadata' ? !same(e[f], a[f]) : e[f] !== a[f]));
			if (fields.length) problems.push(`#${i} ${e.key}: ${fields.map((f) => `${f} ${JSON.stringify(a[f])}, expected ${JSON.stringify(e[f])}`).join('; ')}`);
		}
	}
	return problems;
}
