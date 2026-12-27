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
import { FEEDS, heartbeatKey, tickKey, walKey, type Feed } from '../lib/keys';
import { NjtClient, type NjtEnv } from '../lib/njt';
import { sampleLoop, type Target } from '../lib/poll';
import type { Tick } from '../lib/tick';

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

async function tick(env: Env, scheduledTime: number): Promise<void> {
	await env.BUCKET.put(heartbeatKey(scheduledTime), 'ok\n', { httpMetadata: { contentType: 'text/plain' } });
	const startedAt = Date.now() / 1000;
	const client = new NjtClient(env);
	const targets = FEEDS.map((feed): Target => ({
		id: feed,
		fetch: () => client.fetch(CONFIG[feed].endpoint),
		key: (ts, sha) => walKey(feed, ts, sha),
		everyMs: CONFIG[feed].everyMs,
	}));
	const results = await Promise.all(targets.map((target) => sampleLoop(target, env.BUCKET)));
	const record: Tick = {
		scheduled_at: scheduledTime / 1000,
		started_at: startedAt,
		ended_at: Date.now() / 1000,
		samples: Object.fromEntries(FEEDS.map((feed, i) => [feed, results[i]])) as Record<Feed, Tick['samples'][Feed]>,
	};
	await env.BUCKET.put(tickKey(scheduledTime), JSON.stringify(record), { httpMetadata: { contentType: 'application/json' } });
}

export default {
	async scheduled(event, env): Promise<void> {
		await tick(env, event.scheduledTime);
	},
} satisfies ExportedHandler<Env>;
