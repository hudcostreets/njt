/**
 * Turns each hour of bus positions into one small file of bus movement (`../lib/tracks.ts`), for the site's `/replay`
 * page: every five minutes, the hour so far, marked with `until` in its metadata, then the whole hour once it's over.
 * Separate from the poller and the monitor, so that nothing here can disturb the archive: it only reads
 * `wal/vehicles/`, and only writes `derived/tracks/`, which can be deleted and rebuilt at any time.
 */
import { parseHeader, readVehicles } from '../lib/gtfsrt';
import { parseTracksKey, TRACKS_PREFIX, tracksKey, walFrom } from '../lib/keys';
import { BIN_S, encodeTracks, HOUR_S, LEAD_S, TAIL_S, TrackBuilder } from '../lib/tracks';

interface Env {
	BUCKET: R2Bucket;
}

const HOUR_MS = HOUR_S * 1000;
const WAL = 'wal/vehicles/';
/** An hour takes ~260 reads, and a run may make 1000 requests */
const MAX_HOURS = 3;
/** How long the raw files are sure to be kept (`specs/gtfs-archive.md`), so how far back a gap can be filled */
const LOOKBACK_MS = 48 * HOUR_MS;

async function listAll(bucket: R2Bucket, prefix: string, startAfter: string, before = '\uffff', include: 'customMetadata'[] = []): Promise<R2Object[]> {
	const objects: R2Object[] = [];
	for (let cursor: string | undefined; ; ) {
		const page = await bucket.list({ prefix, startAfter, cursor, include });
		objects.push(...page.objects.filter((o) => o.key < before));
		if (!page.truncated || page.objects[page.objects.length - 1].key >= before) return objects;
		cursor = page.cursor;
	}
}

/**
 * Finished hours (epoch ms) from `start` that aren't in `built`, oldest first. An hour is finished once its tail is too.
 * `built` leaves out a file of an hour so far (`until`), which is built again.
 */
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

/** The hour (epoch ms) going on at `now`, if a five minutes of it has passed: the replay shows only whole ones */
export function current(now: number): number | null {
	const hour = Math.floor(now / HOUR_MS) * HOUR_MS;
	return now - hour >= BIN_S * 1000 ? hour : null;
}

/** An hour so far's counts (`TrackBuilder.counts`): none for the five minutes still going on at `now` (epoch ms) */
export function wholeBins(counts: (number | null)[], hour: number, now: number): (number | null)[] {
	const going = Math.floor((now - hour) / (BIN_S * 1000));
	return counts.map((n, i) => (i < going ? n : null));
}

/** An hour's file (`hour`, epoch ms), or with `now`, the file of the hour so far */
async function build(bucket: R2Bucket, hour: number, now?: number): Promise<string> {
	const from = hour - LEAD_S * 1000;
	const keys = (await listAll(bucket, WAL, walFrom('vehicles', from), walFrom('vehicles', now ?? hour + HOUR_MS + TAIL_S * 1000))).map((o) => o.key);
	const builder = new TrackBuilder(hour / 1000);
	let newest = 0;
	// In batches: a Worker may only have 6 requests open at once
	for (let i = 0; i < keys.length; i += 6) {
		const snapshots = await Promise.all(keys.slice(i, i + 6).map(async (key) => {
			const obj = await bucket.get(key);
			if (!obj) throw new Error(`Snapshot vanished: ${key}`);
			return new Uint8Array(await obj.arrayBuffer());
		}));
		for (const buf of snapshots) {
			const ts = parseHeader(buf).timestamp;
			newest = Math.max(newest, ts);
			builder.add(ts, readVehicles(buf));
		}
	}
	const key = tracksKey(hour);
	const body = await gzip(encodeTracks(builder.tracks(), from / 1000));
	const counts = now === undefined ? builder.counts() : wholeBins(builder.counts(), hour, now);
	await bucket.put(key, body, {
		httpMetadata: { contentType: 'application/octet-stream', contentEncoding: 'gzip' },
		// The site's timeline is drawn from these, with one `list` call. `until`: the newest snapshot, epoch seconds, while
		// the hour is still going
		customMetadata: { buses: JSON.stringify(counts), snapshots: `${keys.length}`, ...(now === undefined ? {} : { until: `${newest}` }) },
	});
	return `${key}${now === undefined ? '' : ' (so far)'}: ${keys.length} snapshots, ${body.byteLength} bytes`;
}

export default {
	async scheduled(event, { BUCKET }): Promise<void> {
		const now = event.scheduledTime;
		const { objects: [first] } = await BUCKET.list({ prefix: WAL, limit: 1 });
		if (!first) return;
		const m = first.key.match(/(\d{4}-\d{2}-\d{2})\/(\d{2})/)!;
		const start = Math.max(Date.parse(`${m[1]}T${m[2]}:00:00Z`), now - LOOKBACK_MS);
		const files = await listAll(BUCKET, TRACKS_PREFIX, tracksKey(start - HOUR_MS), undefined, ['customMetadata']);
		const built = new Set(files.filter((o) => o.customMetadata?.until === undefined).map((o) => parseTracksKey(o.key)));
		const finished = unbuilt(built, start, now).slice(0, MAX_HOURS);
		for (const hour of finished) console.log(await build(BUCKET, hour));
		// The hour so far, unless catching up has used most of the run's requests
		const going = current(now);
		if (going !== null && finished.length <= 1) console.log(await build(BUCKET, going, now));
	},
} satisfies ExportedHandler<Env>;
