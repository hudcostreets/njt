/** Is the archive keeping up? Computed from R2 alone, so it can't disturb the poller. */
import { FEEDS, minuteStr, parseMinute, type Feed } from '../lib/keys';
import type { Tick } from '../lib/tick';
import { readStaticState, SOURCES, type StaticState } from './static';

const WINDOW_MIN = 60;
/** Ticks run ~50s and write their record last, so the latest couple of minutes are still in flight. */
const GRACE_MIN = 2;
const RECENT_TICKS = 10;

export interface FeedHealth {
	/** Newest header timestamp seen (epoch seconds) */
	header_ts: number | null;
	/** Our clock, at the latest successful poll */
	ok_at: number | null;
	/** Over the last `RECENT_TICKS` ticks */
	samples: number;
	written: number;
	errors: number;
	last_error: string | null;
}

/** Times are epoch seconds. */
export interface Health {
	computed_at: number;
	poller: {
		/** First heartbeat ever: nothing before this counts as missing or late */
		started_at: number | null;
		last_tick: number | null;
		/** Minutes looked back over: 60, or fewer if the archive only just started */
		window_min: number;
		/** Minutes with no heartbeat: Cloudflare skipped the cron */
		skipped: number;
		/** Minutes with a heartbeat but no tick record: the tick died partway */
		died: number;
	};
	feeds: Record<Feed, FeedHealth>;
	static: Record<string, StaticState>;
}

/** Minutes (epoch ms) in [from, to) that have an object under `{prefix}/YYYY-MM-DD/HH-MM.*` */
export async function listMinutes(bucket: R2Bucket, prefix: string, from: number, to: number): Promise<Set<number>> {
	const minutes = new Set<number>();
	let cursor: string | undefined;
	do {
		const page = await bucket.list({ prefix: `${prefix}/`, startAfter: `${prefix}/${minuteStr(from - 60_000)}~`, cursor });
		for (const { key } of page.objects) {
			const t = parseMinute(key);
			if (t >= from && t < to) minutes.add(t);
		}
		cursor = page.truncated ? page.cursor : undefined;
	} while (cursor);
	return minutes;
}

export function feedHealth(ticks: Tick[], feed: Feed): FeedHealth {
	const samples = ticks.flatMap((t) => t.samples[feed]);
	const ok = samples.filter((s) => s.outcome !== 'error');
	const stamps = ok.flatMap((s) => s.header_ts ?? []);
	const errors = samples.filter((s) => s.outcome === 'error');
	return {
		header_ts: stamps.length ? Math.max(...stamps) : null,
		ok_at: ok.length ? Math.max(...ok.map((s) => s.polled_at)) : null,
		samples: samples.length,
		written: samples.filter((s) => s.outcome === 'written').length,
		errors: errors.length,
		last_error: errors.at(-1)?.error ?? null,
	};
}

export async function firstMinute(bucket: R2Bucket, prefix: string): Promise<number | null> {
	const { objects } = await bucket.list({ prefix: `${prefix}/`, limit: 1 });
	return objects.length ? parseMinute(objects[0].key) : null;
}

export async function computeHealth(bucket: R2Bucket, now = Date.now()): Promise<Health> {
	const to = Math.floor(now / 60_000) * 60_000 - GRACE_MIN * 60_000;
	const started = await firstMinute(bucket, 'heartbeat');
	const from = Math.min(to, Math.max(to - WINDOW_MIN * 60_000, started ?? 0));
	const window = (to - from) / 60_000;
	const [beats, ticks] = await Promise.all([
		listMinutes(bucket, 'heartbeat', from, to),
		listMinutes(bucket, 'ticks', from, to),
	]);
	const recent = [...ticks].sort((a, b) => a - b).slice(-RECENT_TICKS);
	const records = await Promise.all(recent.map(async (t) => {
		const obj = await bucket.get(`ticks/${minuteStr(t)}.json`);
		if (!obj) throw new Error(`Tick record vanished: ${minuteStr(t)}`);
		return obj.json<Tick>();
	}));
	const states = await Promise.all(SOURCES.map(({ name }) => readStaticState(bucket, name)));
	return {
		computed_at: now / 1000,
		poller: {
			started_at: started === null ? null : started / 1000,
			last_tick: recent.length ? recent.at(-1)! / 1000 : null,
			window_min: window,
			skipped: window - beats.size,
			died: [...beats].filter((t) => !ticks.has(t)).length,
		},
		feeds: Object.fromEntries(FEEDS.map((f) => [f, feedHealth(records, f)])) as Record<Feed, FeedHealth>,
		static: Object.fromEntries(SOURCES.map(({ name }, i) => [name, states[i]])),
	};
}
