/**
 * One GTFS-RT feed, polled repeatedly through a cron tick, with each new version written to R2. Shared by `../poller`
 * (NJ TRANSIT) and `../ferries`.
 */
import { parseHeader } from './gtfsrt';
import type { Sample } from './tick';

export interface Target {
	/** Names it in tick records; also keys the hash of its last write, so unique within a Worker */
	id: string;
	fetch: () => Promise<Response>;
	/** Where a snapshot goes, from its header timestamp and the SHA-256 of its bytes */
	key: (headerTs: number, sha256: string) => string;
	everyMs: number;
}

/** What polling needs of an R2 bucket */
export interface Snapshots {
	put(key: string, data: Uint8Array, options: { httpMetadata: { contentType: string }; customMetadata: Record<string, string> }): Promise<unknown>;
}

/** A cron tick's worth of polling */
export const WINDOW_MS = 60_000;

const hex = (buf: ArrayBuffer): string => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (data: Uint8Array): Promise<string> => hex(await crypto.subtle.digest('SHA-256', data));

// Hash of each target's entities as last written by this isolate. After a cold start, an unchanged payload may be
// written once more; that's harmless.
const lastBody = new Map<string, string>();

/** Fetch once, and write the snapshot unless its entities match the last one written */
export async function sample(target: Target, bucket: Snapshots): Promise<Sample> {
	const polledAt = Date.now() / 1000;
	try {
		const res = await target.fetch();
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		const data = new Uint8Array(await res.arrayBuffer());
		const { timestamp, body } = parseHeader(data);
		const colo = res.headers.get('cf-ray')?.split('-')[1];
		const result: Sample = { polled_at: polledAt, header_ts: timestamp, bytes: data.length, ...colo && { colo }, outcome: 'unchanged' };
		const bodyHash = await sha256(body);
		if (bodyHash === lastBody.get(target.id)) return result;
		const key = target.key(timestamp, await sha256(data));
		await bucket.put(key, data, {
			httpMetadata: { contentType: 'application/x-protobuf' },
			customMetadata: { polled_at: polledAt.toFixed(3), header_ts: `${timestamp}` },
		});
		lastBody.set(target.id, bodyHash);
		return { ...result, outcome: 'written', key };
	} catch (e) {
		console.warn(`${target.id}: ${e}`);
		return { polled_at: polledAt, outcome: 'error', error: `${e}`.slice(0, 300) };
	}
}

/** `sample` every `everyMs` for `windowMs` */
export async function sampleLoop(target: Target, bucket: Snapshots, windowMs = WINDOW_MS): Promise<Sample[]> {
	const start = Date.now();
	const samples: Sample[] = [];
	for (let at = start; at < start + windowMs; at += target.everyMs) {
		const wait = at - Date.now();
		// After a slow response, skip the slots it overran instead of bursting through them
		if (-wait >= target.everyMs) continue;
		if (wait > 0) await new Promise((r) => setTimeout(r, wait));
		samples.push(await sample(target, bucket));
	}
	return samples;
}
