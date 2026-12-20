/**
 * Turns each finished hour of bus positions into one small file of bus movement (`../lib/tracks.ts`), for the site's
 * `/replay` page. Separate from the poller and the monitor, so that nothing here can disturb the archive: it only reads
 * `wal/vehicles/`, and only writes `derived/tracks/`, which can be deleted and rebuilt at any time.
 */
import { parseHeader, readVehicles } from '../lib/gtfsrt';
import { parseTracksKey, TRACKS_PREFIX, tracksKey, walFrom } from '../lib/keys';
import { encodeTracks, HOUR_S, LEAD_S, TAIL_S, TrackBuilder } from '../lib/tracks';

interface Env {
	BUCKET: R2Bucket;
}

const HOUR_MS = HOUR_S * 1000;
const WAL = 'wal/vehicles/';
/** An hour takes ~260 reads, and a run may make 1000 requests */
const MAX_HOURS = 3;
/** How long the raw files are sure to be kept (`specs/gtfs-archive.md`), so how far back a gap can be filled */
const LOOKBACK_MS = 48 * HOUR_MS;

async function listAll(bucket: R2Bucket, prefix: string, startAfter: string, before = '\uffff'): Promise<string[]> {
	const keys: string[] = [];
	for (let cursor: string | undefined; ; ) {
		const page = await bucket.list({ prefix, startAfter, cursor });
		keys.push(...page.objects.map((o) => o.key).filter((k) => k < before));
		if (!page.truncated || page.objects[page.objects.length - 1].key >= before) return keys;
		cursor = page.cursor;
	}
}

/** Finished hours (epoch ms) from `start` that aren't in `built`, oldest first. An hour is finished once its tail is too. */
export function unbuilt(built: Set<number>, start: number, now: number): number[] {
	const hours: number[] = [];
	for (let t = Math.floor(start / HOUR_MS) * HOUR_MS; t + HOUR_MS + TAIL_S * 1000 <= now; t += HOUR_MS) {
		if (!built.has(t)) hours.push(t);
	}
	return hours;
}

async function gzip(data: Uint8Array): Promise<ArrayBuffer> {
	return new Response(new Response(data).body!.pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
}

async function build(bucket: R2Bucket, hour: number): Promise<string> {
	const from = hour - LEAD_S * 1000;
	const keys = await listAll(bucket, WAL, walFrom('vehicles', from), walFrom('vehicles', hour + HOUR_MS + TAIL_S * 1000));
	const builder = new TrackBuilder(hour / 1000);
	// In batches: a Worker may only have 6 requests open at once
	for (let i = 0; i < keys.length; i += 6) {
		const snapshots = await Promise.all(keys.slice(i, i + 6).map(async (key) => {
			const obj = await bucket.get(key);
			if (!obj) throw new Error(`Snapshot vanished: ${key}`);
			return new Uint8Array(await obj.arrayBuffer());
		}));
		for (const buf of snapshots) builder.add(parseHeader(buf).timestamp, readVehicles(buf));
	}
	const key = tracksKey(hour);
	const body = await gzip(encodeTracks(builder.tracks(), from / 1000));
	await bucket.put(key, body, {
		httpMetadata: { contentType: 'application/octet-stream', contentEncoding: 'gzip' },
		// The site's timeline is drawn from these, with one `list` call
		customMetadata: { buses: JSON.stringify(builder.counts()), snapshots: `${keys.length}` },
	});
	return `${key}: ${keys.length} snapshots, ${body.byteLength} bytes`;
}

export default {
	async scheduled(event, { BUCKET }): Promise<void> {
		const now = event.scheduledTime;
		const { objects: [first] } = await BUCKET.list({ prefix: WAL, limit: 1 });
		if (!first) return;
		const m = first.key.match(/(\d{4}-\d{2}-\d{2})\/(\d{2})/)!;
		const start = Math.max(Date.parse(`${m[1]}T${m[2]}:00:00Z`), now - LOOKBACK_MS);
		const built = await listAll(BUCKET, TRACKS_PREFIX, tracksKey(start - HOUR_MS));
		for (const hour of unbuilt(new Set(built.map(parseTracksKey)), start, now).slice(0, MAX_HOURS)) {
			console.log(await build(BUCKET, hour));
		}
	},
} satisfies ExportedHandler<Env>;
