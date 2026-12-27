/**
 * Archives every distinct version of NJT's static GTFS zips, and the ferry operators'. RT trip IDs only resolve against
 * the schedule that was live at the time.
 *
 * Zips stream straight through to R2 (the G2 one is ~60MB; Workers have 128MB of memory). The
 * version is known from the response headers or the zip's first few KB, so when we already have it,
 * the download is cancelled there.
 */
import { AGENCIES, gtfsUrl, OPERATORS } from '../lib/ferries';
import { ferryStatic, staticKey, staticStateKey, type Agency } from '../lib/keys';
import type { NjtClient } from '../lib/njt';
import { feedVersion } from '../lib/zip';

const HEAD_BYTES = 64 * 1024;

export interface Source {
	name: string;
	/** Who publishes it, for alerts */
	label: string;
	/** Where its versions go; default `static/{name}` */
	dir?: string;
	/** A ferry operator's: each new version is compared with the last (`timetables.ts`) */
	agency?: Agency;
	open: (client: NjtClient) => Promise<Response>;
	version: (res: Response, head: Uint8Array) => Promise<string | null>;
}

/** `Last-Modified` + ETag, e.g. `20261208T204315Z-6b186be3-2f8bde0` */
export async function httpVersion(res: Response): Promise<string | null> {
	const modified = res.headers.get('last-modified');
	const etag = res.headers.get('etag')?.replace(/^W\//, '').replace(/[^\w-]/g, '');
	if (!modified || !etag) return null;
	return `${new Date(modified).toISOString().slice(0, 19).replace(/[-:]/g, '')}Z-${etag}`;
}

async function openUrl(url: string): Promise<Response> {
	const res = await fetch(url, { signal: AbortSignal.timeout(300_000) });
	if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
	return res;
}

export const SOURCES: Source[] = [
	{
		name: 'bus-g2',
		label: 'NJT',
		open: (client) => client.fetch('getGTFS', 300_000),
		version: (_res, head) => feedVersion(head),
	},
	{ name: 'bus-public', label: 'NJT', open: () => openUrl('https://www.njtransit.com/bus_data.zip'), version: httpVersion },
	{ name: 'rail-public', label: 'NJT', open: () => openUrl('https://www.njtransit.com/rail_data.zip'), version: httpVersion },
	// Rebuilt daily (`feed_version` is the date), so a new version most days
	...AGENCIES.map((agency): Source => ({
		name: agency,
		label: OPERATORS[agency].name,
		dir: ferryStatic(agency),
		agency,
		open: () => openUrl(gtfsUrl(agency)),
		version: httpVersion,
	})),
];

/** Result of the latest check of one source (`state/static/{source}.json`). Times are epoch seconds. */
export interface StaticState {
	/** Last successful check */
	checked_at: number | null;
	/** When the current version was first stored */
	stored_at: number | null;
	version: string | null;
	key: string | null;
	bytes: number | null;
	/** Set iff the most recent check failed */
	error: string | null;
}

const EMPTY: StaticState = { checked_at: null, stored_at: null, version: null, key: null, bytes: null, error: null };

export async function readStaticState(bucket: R2Bucket, source: string): Promise<StaticState> {
	const obj = await bucket.get(staticStateKey(source));
	return obj ? obj.json<StaticState>() : EMPTY;
}

/** Read at least `n` bytes (or to the end), returning the chunks read so they can be replayed. */
async function readHead(reader: ReadableStreamDefaultReader<Uint8Array>, n: number): Promise<{ chunks: Uint8Array[]; head: Uint8Array }> {
	const chunks: Uint8Array[] = [];
	let size = 0;
	while (size < n) {
		const { done, value } = await reader.read();
		if (done) break;
		chunks.push(value);
		size += value.length;
	}
	const head = new Uint8Array(size);
	let pos = 0;
	for (const chunk of chunks) {
		head.set(chunk, pos);
		pos += chunk.length;
	}
	return { chunks, head };
}

async function store(source: Source, client: NjtClient, bucket: R2Bucket): Promise<Pick<StaticState, 'version' | 'key' | 'bytes'> & { isNew: boolean }> {
	const res = await source.open(client);
	const bytes = Number(res.headers.get('content-length'));
	if (!res.body || !bytes) throw new Error(`${source.name}: no body or Content-Length`);
	const reader = res.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
	const { chunks, head } = await readHead(reader, HEAD_BYTES);
	if (head[0] !== 0x50 || head[1] !== 0x4b) {
		await reader.cancel();
		throw new Error(`${source.name}: response is not a zip`);
	}
	const version = await source.version(res, head);
	if (!version || !/^[\w.-]+$/.test(version)) {
		await reader.cancel();
		throw new Error(`${source.name}: unusable version ${JSON.stringify(version)}`);
	}
	const key = staticKey(source.name, version, source.dir);
	if (await bucket.head(key)) {
		await reader.cancel();
		return { version, key, bytes, isNew: false };
	}
	// `put` needs a known length. FixedLengthStream also errors if the download is cut short, so a
	// truncated zip is never stored.
	const { readable, writable } = new FixedLengthStream(bytes);
	const pump = async () => {
		const writer = writable.getWriter();
		try {
			for (const chunk of chunks) await writer.write(chunk);
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				await writer.write(value);
			}
			await writer.close();
		} catch (e) {
			await writer.abort(e);
			throw e;
		}
	};
	await Promise.all([
		bucket.put(key, readable, {
			httpMetadata: { contentType: 'application/zip' },
			customMetadata: {
				fetched_at: new Date().toISOString(),
				last_modified: res.headers.get('last-modified') ?? '',
			},
		}),
		pump(),
	]);
	return { version, key, bytes, isNew: true };
}

/** Check one source, storing it if it's new. Failures are recorded in its state, for `health` to alert on. */
export async function checkSource(source: Source, client: NjtClient, bucket: R2Bucket): Promise<StaticState> {
	const prev = await readStaticState(bucket, source.name);
	const now = Date.now() / 1000;
	let next: StaticState;
	try {
		const { isNew, ...stored } = await store(source, client, bucket);
		next = { ...stored, checked_at: now, stored_at: isNew || prev.key !== stored.key ? now : prev.stored_at, error: null };
		console.log(`${source.name}: ${stored.version} ${isNew ? 'stored' : 'already stored'}`);
	} catch (e) {
		console.error(`${source.name}: ${e}`);
		next = { ...prev, error: `${e}`.slice(0, 300) };
	}
	await bucket.put(staticStateKey(source.name), JSON.stringify(next), { httpMetadata: { contentType: 'application/json' } });
	return next;
}
