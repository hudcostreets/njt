/**
 * Hourly record of how completely the archive captured each feed, for the site's `/health` page:
 * `history/{YYYY-MM-DD}.json`, one entry per finished UTC hour. Derived from `heartbeat/` and
 * `ticks/`, so any hour can be recomputed.
 */
import { dateStr, FEEDS, historyKey, minuteStr, type Feed } from '../lib/keys';
import type { Tick } from '../lib/tick';
import { firstMinute, listMinutes } from './health';

const HOUR_MS = 3_600_000;
/** Reading a tick is one R2 request, so catch up at most this many hours per run */
const MAX_HOURS = 6;
const LOOKBACK_HOURS = 48;

export interface FeedHour {
	samples: number;
	written: number;
	errors: number;
	/** Saved to R2 */
	bytes: number;
}

export interface HourSummary {
	/** Minutes the archive should have covered: 60, or fewer in its very first hour */
	expected: number;
	/** Minutes with a complete tick record */
	ticks: number;
	/** Minutes with no heartbeat: Cloudflare skipped the cron */
	skipped: number;
	/** Minutes with a heartbeat but no tick record: the tick died partway */
	died: number;
	feeds: Record<Feed, FeedHour>;
}

export interface DayHistory {
	date: string;
	/** Keyed by UTC hour, `00`-`23` */
	hours: Record<string, HourSummary>;
}

export function summarizeHour(expected: number, beats: Set<number>, ticks: Map<number, Tick>): HourSummary {
	const feeds = Object.fromEntries(FEEDS.map((feed) => {
		const samples = [...ticks.values()].flatMap((t) => t.samples[feed]);
		const written = samples.filter((s) => s.outcome === 'written');
		return [feed, {
			samples: samples.length,
			written: written.length,
			errors: samples.filter((s) => s.outcome === 'error').length,
			bytes: written.reduce((sum, s) => sum + (s.bytes ?? 0), 0),
		}];
	})) as Record<Feed, FeedHour>;
	return {
		expected,
		ticks: ticks.size,
		skipped: expected - beats.size,
		died: [...beats].filter((t) => !ticks.has(t)).length,
		feeds,
	};
}

/** Finished hours (epoch ms) in [start, now) that `days` has no entry for, oldest first */
export function missingHours(days: Map<string, DayHistory>, start: number, now: number): number[] {
	const end = Math.floor(now / HOUR_MS) * HOUR_MS;
	const hours: number[] = [];
	for (let t = Math.floor(start / HOUR_MS) * HOUR_MS; t < end; t += HOUR_MS) {
		if (!days.get(dateStr(t))?.hours[hourStr(t)]) hours.push(t);
	}
	return hours;
}

const hourStr = (ms: number): string => new Date(ms).toISOString().slice(11, 13);

export async function updateHistory(bucket: R2Bucket, now = Date.now()): Promise<string[]> {
	const started = await firstMinute(bucket, 'heartbeat');
	if (started === null) return [];
	const start = Math.max(started, now - LOOKBACK_HOURS * HOUR_MS);

	const days = new Map<string, DayHistory>();
	for (let t = start; dateStr(t) <= dateStr(now); t += 24 * HOUR_MS) {
		const date = dateStr(t);
		const obj = await bucket.get(historyKey(date));
		days.set(date, obj ? await obj.json<DayHistory>() : { date, hours: {} });
	}

	const todo = missingHours(days, start, now).slice(0, MAX_HOURS);
	const changed = new Set<string>();
	for (const hour of todo) {
		const from = Math.max(hour, started);
		const to = hour + HOUR_MS;
		const [beats, minutes] = await Promise.all([
			listMinutes(bucket, 'heartbeat', from, to),
			listMinutes(bucket, 'ticks', from, to),
		]);
		const ticks = new Map<number, Tick>();
		// In batches: a Worker may only have 6 requests open at once
		const all = [...minutes];
		for (let i = 0; i < all.length; i += 6) {
			await Promise.all(all.slice(i, i + 6).map(async (t) => {
				const obj = await bucket.get(`ticks/${minuteStr(t)}.json`);
				if (!obj) throw new Error(`Tick record vanished: ${minuteStr(t)}`);
				ticks.set(t, await obj.json<Tick>());
			}));
		}
		const date = dateStr(hour);
		days.get(date)!.hours[hourStr(hour)] = summarizeHour((to - from) / 60_000, beats, ticks);
		changed.add(date);
	}
	for (const date of changed) {
		await bucket.put(historyKey(date), JSON.stringify(days.get(date)), { httpMetadata: { contentType: 'application/json' } });
	}
	return todo.map((t) => minuteStr(t));
}
