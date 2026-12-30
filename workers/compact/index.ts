/**
 * Bundles each hour of raw snapshots (`wal/{feed}/`), once it's 3 days old, into one file (`bundleKey`,
 * `../lib/bundle.ts`) ~20-30x smaller, then deletes the snapshots: only after reading the bundle back from R2 and
 * finding every snapshot in it, byte for byte, with its metadata. Readers of `wal/` (`../lib/wal.ts`) read either.
 *
 * Safe to stop at any point, and to run again: a bundle is written whole or not at all, and snapshots are deleted
 * only once one holds them. An hour with both (stopped before deleting, or a snapshot that came late) is bundled again,
 * with everything in either; an hour with only a bundle is done.
 *
 * It works through the hours in order, from where it got to (`state/compact.json`), a few hundred MB of snapshots
 * per run. If an hour fails, or three runs stop partway through it, it notes why there and stops on that feed until
 * the note is removed.
 *
 * `WALS` lists the folders of feeds to work through, each with its own place (`stateKey`): NJT's `wal/`, and the ferry
 * operators' (`ferries/{agency}/wal/`, `../ferries`) if they're added there.
 */
import { type Member, BundleWriter, bundleMembers, differences, member, readBundle, type Snapshot } from '../lib/bundle';
import { bundleKey, FEEDS, type Feed, parseWalKey, WAL, walHourPrefix } from '../lib/keys';

interface Env {
	BUCKET: R2Bucket;
	/** Folders of feeds to compact, comma-separated (`wrangler.toml`); NJT's (`WAL`) when unset */
	WALS?: string;
}

/** Enough of R2 for compacting (`R2Bucket` is one) */
export interface Bucket {
	list(options: { prefix: string; limit?: number; cursor?: string }): Promise<{ objects: { key: string; size: number }[]; truncated: boolean; cursor?: string }>;
	get(key: string): Promise<{
		body: ReadableStream<Uint8Array>;
		arrayBuffer(): Promise<ArrayBuffer>;
		uploaded: Date;
		customMetadata?: Record<string, string>;
		httpMetadata?: { contentType?: string };
	} | null>;
	put(key: string, value: Uint8Array | string, options: { httpMetadata: { contentType: string }; customMetadata?: Record<string, string> }): Promise<unknown>;
	delete(keys: string[]): Promise<void>;
}

const HOUR_MS = 3_600_000;
/** How old an hour must be: past the tracks builder's 48 hours, and a day's grace to spare */
export const CUTOFF_MS = 72 * HOUR_MS;
/** Snapshot bytes per run: ~2 weekday rush hours of trip updates, ~40 s of CPU each */
export const BUDGET = 500e6;
/** A bundle is held in memory before it's written; an hour of trip updates makes 7-14 MB */
const MAX_BUNDLE = 40e6;
/** Snapshots fetched at a time, 3.5-5 MB each for trip updates: compressing them takes far longer */
const PREFETCH = 2;
export const STATE_KEY = 'state/compact.json';
/** Where a run keeps its place in a folder of feeds: NJT's at `STATE_KEY`, others' beside it (`state/compact/ferries-nyww-wal.json`) */
export const stateKey = (wal = WAL): string => (wal === WAL ? STATE_KEY : `state/compact/${wal.replace(/\/$/, '').replaceAll('/', '-')}.json`);
/** `WALS`: the folders to compact, in order */
export const walsOf = (spec?: string): string[] => (spec ? spec.split(',').map((w) => w.trim()).filter(Boolean) : [WAL]);

/** `YYYY-MM-DDTHH` */
const hourStr = (ms: number): string => new Date(ms).toISOString().slice(0, 13);
const parseHour = (s: string): number => Date.parse(`${s}:00:00Z`);

async function listAll(bucket: Bucket, prefix: string): Promise<{ key: string; size: number }[]> {
	const objects: { key: string; size: number }[] = [];
	for (let cursor: string | undefined; ; ) {
		const page = await bucket.list({ prefix, ...(cursor ? { cursor } : {}) });
		objects.push(...page.objects.map(({ key, size }) => ({ key, size })));
		if (!page.truncated) return objects;
		cursor = page.cursor;
	}
}

export interface Plan {
	feed: Feed;
	hour: number;
	/** Whether the hour has a bundle already */
	bundled: boolean;
	/** Its single snapshots */
	raws: string[];
	bytes: number;
}

/** What's in an hour now */
export async function plan(bucket: Bucket, feed: Feed, hour: number, wal = WAL): Promise<Plan> {
	const key = bundleKey(feed, hour, wal);
	const objects = await listAll(bucket, walHourPrefix(feed, hour, wal));
	const raws = objects.filter((o) => o.key !== key);
	for (const { key } of raws) if (parseWalKey(key).hour !== hour || parseWalKey(key).bundle) throw new Error(`Unexpected ${key} in ${hourStr(hour)}`);
	return { feed, hour, bundled: objects.length > raws.length, raws: raws.map((o) => o.key), bytes: raws.reduce((n, o) => n + o.size, 0) };
}

async function* fetchRaws(bucket: Bucket, keys: string[]): AsyncGenerator<Snapshot> {
	for (let i = 0; i < keys.length; i += PREFETCH) {
		yield* await Promise.all(keys.slice(i, i + PREFETCH).map(async (key): Promise<Snapshot> => {
			const obj = await bucket.get(key);
			if (!obj) throw new Error(`Snapshot vanished: ${key}`);
			const contentType = obj.httpMetadata?.contentType;
			return {
				key,
				data: new Uint8Array(await obj.arrayBuffer()),
				uploaded: obj.uploaded.getTime(),
				customMetadata: obj.customMetadata ?? {},
				...(contentType === undefined ? {} : { contentType }),
			};
		}));
	}
}

/** Two streams of snapshots in key order, as one. A snapshot in both must be the same in both. */
async function* merge(a: AsyncGenerator<Snapshot>, b: AsyncGenerator<Snapshot>): AsyncGenerator<Snapshot> {
	let [x, y] = await Promise.all([a.next(), b.next()]);
	while (!x.done || !y.done) {
		if (y.done || (!x.done && x.value.key < y.value.key)) {
			yield x.value!;
			x = await a.next();
		} else if (x.done || y.value.key < x.value.key) {
			yield y.value;
			y = await b.next();
		} else {
			const diff = differences([await member(x.value)], [await member(y.value)]);
			if (diff.length) throw new Error(`Two different copies of ${x.value.key}: ${diff.join('; ')}`);
			yield x.value;
			[x, y] = await Promise.all([a.next(), b.next()]);
		}
	}
}

async function* none(): AsyncGenerator<Snapshot> {}

export interface Compacted {
	/** Snapshots in the bundle */
	snapshots: number;
	/** Their bytes, and the bundle's */
	bytes: number;
	bundleBytes: number;
	/** Single snapshots deleted */
	deleted: number;
	ms: number;
}

/** Bundles an hour's snapshots (`plan`) with any bundle it has, checks the bundle, then deletes the single ones */
export async function compact(bucket: Bucket, { feed, hour, bundled, raws }: Plan, wal = WAL): Promise<Compacted> {
	const t0 = Date.now();
	const key = bundleKey(feed, hour, wal);
	let old = none();
	if (bundled) {
		const obj = await bucket.get(key);
		if (!obj) throw new Error(`Bundle vanished: ${key}`);
		old = readBundle(obj.body);
	}
	const writer = new BundleWriter(MAX_BUNDLE);
	let bytes = 0;
	try {
		for await (const s of merge(old, fetchRaws(bucket, raws))) {
			await writer.add(s);
			bytes += s.data.length;
		}
	} catch (e) {
		writer.abort();
		throw e;
	}
	const expected: Member[] = writer.members;
	const bundle = await writer.finish();
	await bucket.put(key, bundle, {
		httpMetadata: { contentType: 'application/zstd' },
		customMetadata: { snapshots: `${expected.length}`, bytes: `${bytes}` },
	});

	const written = await bucket.get(key);
	if (!written) throw new Error(`Bundle vanished: ${key}`);
	const problems = differences(expected, await bundleMembers(written.body));
	if (problems.length) throw new Error(`${key} isn't what was written, so its snapshots were kept: ${problems.slice(0, 5).join('; ')}`);
	for (let i = 0; i < raws.length; i += 1000) await bucket.delete(raws.slice(i, i + 1000));
	return { snapshots: expected.length, bytes, bundleBytes: bundle.length, deleted: raws.length, ms: Date.now() - t0 };
}

export interface State {
	/** Each feed's next hour to compact */
	next: Partial<Record<Feed, string>>;
	/** An hour being compacted, and how many runs have started on it: a run that ran out of memory or CPU leaves no other trace */
	trying?: Partial<Record<Feed, { hour: string; runs: number }>>;
	/** Why a feed stopped. Remove the note to try again. */
	failed?: Partial<Record<Feed, string>>;
}

/** Runs that may start on one hour before its feed stops */
const MAX_RUNS = 3;

async function firstHour(bucket: Bucket, feed: Feed, wal: string): Promise<number | null> {
	const { objects: [first] } = await bucket.list({ prefix: `${wal}${feed}/`, limit: 1 });
	return first ? parseWalKey(first.key).hour : null;
}

/** One run: hours old enough, oldest first across feeds, until the budget is spent. Returns what it did. */
export async function run(bucket: Bucket, now: number, budget = BUDGET, wal = WAL): Promise<string[]> {
	const key = stateKey(wal);
	const stored = await bucket.get(key);
	const state: State = stored ? JSON.parse(new TextDecoder().decode(await stored.arrayBuffer())) : { next: {} };
	const next = new Map<Feed, number>();
	for (const feed of FEEDS) {
		const at = state.next[feed] ? parseHour(state.next[feed]!) : await firstHour(bucket, feed, wal);
		if (at !== null) next.set(feed, at);
	}
	const log: string[] = [];
	for (const [feed, why] of Object.entries(state.failed ?? {})) log.push(`${feed}: stopped (${why})`);
	const failures: string[] = [];
	let [spent, changed] = [0, false];
	const save = () => bucket.put(key, JSON.stringify(state, null, 2), { httpMetadata: { contentType: 'application/json' } });
	const fail = (feed: Feed, hour: number, why: string) => {
		state.failed = { ...state.failed, [feed]: `${hourStr(hour)}: ${why}`.slice(0, 1000) };
		delete state.trying?.[feed];
		failures.push(`${feed} ${hourStr(hour)}: ${why}`);
		changed = true;
	};
	try {
		for (;;) {
			const due = [...next].filter(([feed, at]) => !state.failed?.[feed] && at + HOUR_MS + CUTOFF_MS <= now).sort((a, b) => a[1] - b[1]);
			if (!due.length) break;
			const [feed, hour] = due[0];
			const p = await plan(bucket, feed, hour, wal);
			if (spent && spent + p.bytes > budget) break;
			if (p.raws.length) {
				const tried = state.trying?.[feed];
				const runs = tried?.hour === hourStr(hour) ? tried.runs : 0;
				if (runs >= MAX_RUNS) {
					fail(feed, hour, `${runs} runs stopped partway (out of memory or CPU?)`);
					continue;
				}
				state.trying = { ...state.trying, [feed]: { hour: hourStr(hour), runs: runs + 1 } };
				await save();
				try {
					const c = await compact(bucket, p, wal);
					log.push(`${feed} ${hourStr(hour)}: ${c.snapshots} snapshots, ${(c.bytes / 1e6).toFixed(1)} MB → ${(c.bundleBytes / 1e6).toFixed(2)} MB (${(c.bytes / c.bundleBytes).toFixed(1)}x) in ${(c.ms / 1000).toFixed(1)} s; deleted ${c.deleted}`);
				} catch (e) {
					fail(feed, hour, `${e}`);
					continue;
				}
				delete state.trying[feed];
			}
			spent += p.bytes;
			next.set(feed, hour + HOUR_MS);
			state.next[feed] = hourStr(hour + HOUR_MS);
			changed = true;
		}
	} finally {
		if (changed) await save();
	}
	if (failures.length) throw new Error(`Compacting failed, so those feeds stopped (${key}): ${failures.join(' | ')}`);
	return log;
}

export default {
	async scheduled(event, { BUCKET, WALS }): Promise<void> {
		// One folder's failure doesn't hold up the others
		const errors: unknown[] = [];
		for (const wal of walsOf(WALS)) {
			try {
				for (const line of await run(BUCKET, event.scheduledTime, BUDGET, wal)) console.log(`${wal}${line}`);
			} catch (e) {
				errors.push(e);
			}
		}
		if (errors.length === 1) throw errors[0];
		if (errors.length) throw new AggregateError(errors, errors.map(String).join(' | '));
	},
} satisfies ExportedHandler<Env>;
