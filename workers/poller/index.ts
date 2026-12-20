/**
 * Archives NJ TRANSIT's bus GTFS-RT feeds to R2, every minute.
 *
 * Keep this Worker trivial: fetch and store, nothing else. (In `ctbk`, doing more inside the
 * poller's cron correlated with ~10% of ticks being dropped.) Schedule snapshots, health and
 * alerts live in `../monitor`; compaction and derived tables run elsewhere.
 *
 * Each tick writes, in order:
 *   heartbeat/{date}/{HH-MM}.txt               first thing: no heartbeat ⇒ Cloudflare skipped the tick
 *   wal/{feed}/{date}/{HHMMSS}Z-{sha8}.pb      raw bytes, when the feed's entities have changed
 *   ticks/{date}/{HH-MM}.json                  last thing: every sample's `polled_at`, `header_ts`, outcome
 */
import { parseHeader } from '../lib/gtfsrt';
import { FEEDS, heartbeatKey, tickKey, walKey, type Feed } from '../lib/keys';
import { NjtClient, type NjtEnv } from '../lib/njt';
import type { Sample, Tick } from '../lib/tick';

interface Env extends NjtEnv {
	BUCKET: R2Bucket;
}

/** Feeds are re-stamped every ~15-18s. `everyMs` below that captures every version; NJT allows
 *  100k requests/day, and these settings use ~11.5k. */
const CONFIG: Record<Feed, { endpoint: string; everyMs: number }> = {
	vehicles: { endpoint: 'getVehiclePositions', everyMs: 10_000 },
	trips: { endpoint: 'getTripUpdates', everyMs: 60_000 },
	alerts: { endpoint: 'getAlerts', everyMs: 60_000 },
};
const WINDOW_MS = 60_000;

const hex = (buf: ArrayBuffer): string => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (data: Uint8Array): Promise<string> => hex(await crypto.subtle.digest('SHA-256', data));

// Hash of each feed's entities as last written by this isolate. After a cold start, an unchanged
// payload may be written once more; that's harmless.
const lastBody: Partial<Record<Feed, string>> = {};

async function sample(feed: Feed, client: NjtClient, bucket: R2Bucket): Promise<Sample> {
	const polledAt = Date.now() / 1000;
	try {
		const res = await client.fetch(CONFIG[feed].endpoint);
		const data = new Uint8Array(await res.arrayBuffer());
		const { timestamp, body } = parseHeader(data);
		const result = { polled_at: polledAt, header_ts: timestamp, bytes: data.length, colo: res.headers.get('cf-ray')?.split('-')[1] };
		const bodyHash = await sha256(body);
		if (bodyHash === lastBody[feed]) return { ...result, outcome: 'unchanged' };
		const key = walKey(feed, timestamp, await sha256(data));
		await bucket.put(key, data, {
			httpMetadata: { contentType: 'application/x-protobuf' },
			customMetadata: { polled_at: polledAt.toFixed(3), header_ts: `${timestamp}` },
		});
		lastBody[feed] = bodyHash;
		return { ...result, outcome: 'written', key };
	} catch (e) {
		console.warn(`${feed}: ${e}`);
		return { polled_at: polledAt, outcome: 'error', error: `${e}`.slice(0, 300) };
	}
}

async function sampleLoop(feed: Feed, client: NjtClient, bucket: R2Bucket): Promise<Sample[]> {
	const { everyMs } = CONFIG[feed];
	const start = Date.now();
	const samples: Sample[] = [];
	for (let at = start; at < start + WINDOW_MS; at += everyMs) {
		const wait = at - Date.now();
		// After a slow response, skip the slots it overran instead of bursting through them
		if (-wait >= everyMs) continue;
		if (wait > 0) await new Promise((r) => setTimeout(r, wait));
		samples.push(await sample(feed, client, bucket));
	}
	return samples;
}

async function tick(env: Env, scheduledTime: number): Promise<void> {
	await env.BUCKET.put(heartbeatKey(scheduledTime), 'ok\n', { httpMetadata: { contentType: 'text/plain' } });
	const startedAt = Date.now() / 1000;
	const client = new NjtClient(env);
	const results = await Promise.all(FEEDS.map((feed) => sampleLoop(feed, client, env.BUCKET)));
	const record: Tick = {
		scheduled_at: scheduledTime / 1000,
		started_at: startedAt,
		ended_at: Date.now() / 1000,
		samples: Object.fromEntries(FEEDS.map((feed, i) => [feed, results[i]])) as Record<Feed, Sample[]>,
	};
	await env.BUCKET.put(tickKey(scheduledTime), JSON.stringify(record), { httpMetadata: { contentType: 'application/json' } });
}

export default {
	async scheduled(event, env): Promise<void> {
		await tick(env, event.scheduledTime);
	},
} satisfies ExportedHandler<Env>;
