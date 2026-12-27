/**
 * Archives NY Waterway's and NYC Ferry's GTFS-RT feeds (`../lib/ferries.ts`) to R2, every minute. Like `../poller`, it
 * only fetches and stores; their schedules are archived hourly by `../monitor`.
 *
 * Each tick writes:
 *   ferries/{agency}/wal/{feed}/{date}/{HHMMSS}Z-{sha8}.pb   raw bytes, when the feed's entities have changed
 *   ferries/ticks/{date}/{HH-MM}.json                       last: every sample's outcome, by `{agency}/{feed}`
 */
import { AGENCIES, rtUrl } from '../lib/ferries';
import { FEEDS, ferryTickKey, ferryWal, walKey, type Feed } from '../lib/keys';
import { sampleLoop, type Target } from '../lib/poll';
import type { Tick } from '../lib/tick';

interface Env {
	BUCKET: R2Bucket;
}

/** Vehicle feeds are re-stamped every 5 s (NYC Ferry) or 10 s (NY Waterway); a ferry covers at most ~130 m in 10 s. */
const EVERY_MS: Record<Feed, number> = { vehicles: 10_000, trips: 30_000, alerts: 60_000 };

export const targets = (): Target[] => AGENCIES.flatMap((agency) => FEEDS.map((feed): Target => ({
	id: `${agency}/${feed}`,
	fetch: () => fetch(rtUrl(agency, feed), { signal: AbortSignal.timeout(8_000) }),
	key: (ts, sha) => walKey(feed, ts, sha, ferryWal(agency)),
	everyMs: EVERY_MS[feed],
})));

async function tick(env: Env, scheduledTime: number): Promise<void> {
	const startedAt = Date.now() / 1000;
	const all = targets();
	const results = await Promise.all(all.map((target) => sampleLoop(target, env.BUCKET)));
	const record: Tick<string> = {
		scheduled_at: scheduledTime / 1000,
		started_at: startedAt,
		ended_at: Date.now() / 1000,
		samples: Object.fromEntries(all.map(({ id }, i) => [id, results[i]])),
	};
	await env.BUCKET.put(ferryTickKey(scheduledTime), JSON.stringify(record), { httpMetadata: { contentType: 'application/json' } });
}

export default {
	async scheduled(event, env): Promise<void> {
		await tick(env, event.scheduledTime);
	},
} satisfies ExportedHandler<Env>;
