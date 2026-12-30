/**
 * Reading a feed's raw snapshots (`wal/`), whether each hour is still in single snapshots or has been bundled
 * (`bundle.ts`, `../compact`). Storage is passed in, so the same code runs in Workers (`r2Store`), locally and in tests.
 */
import { readBundle } from './bundle';
import { bundleKey, dateStr, type Feed, parseWalKey, WAL, walFrom, walHourPrefix } from './keys';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export interface Obj {
	key: string;
	/** When it was written, epoch ms: for raw snapshots, when it was polled (within a second) */
	uploaded: number;
}

export interface Store {
	/** Objects under `prefix`, in key order. With a range, only those after `after` and before `before`, at least. */
	list(prefix: string, range?: { after?: string; before?: string }): Promise<Obj[]>;
	get(key: string): Promise<Uint8Array>;
}

export function r2Store(bucket: R2Bucket): Store {
	return {
		async list(prefix, { after, before } = {}) {
			const objs: Obj[] = [];
			for (let cursor: string | undefined; ; ) {
				const page = await bucket.list({ prefix, cursor, ...(after === undefined ? {} : { startAfter: after }) });
				for (const o of page.objects) {
					if (before !== undefined && o.key >= before) return objs;
					objs.push({ key: o.key, uploaded: o.uploaded.getTime() });
				}
				if (!page.truncated) return objs;
				cursor = page.cursor;
			}
		},
		async get(key) {
			const obj = await bucket.get(key);
			if (!obj) throw new Error(`Snapshot vanished: ${key}`);
			return new Uint8Array(await obj.arrayBuffer());
		},
	};
}

export interface Snapshot extends Obj {
	data: Uint8Array;
}

/** A snapshot in a range: listed (raw), or already read out of its hour's bundle */
export type WalItem = Obj & { data?: Uint8Array };

/** A Worker may have only 6 requests open at once */
const BATCH = 6;

/** What's in `[from, to)` (epoch ms, by snapshots' names): raw snapshots as listed, and bundled ones as read, in key order */
async function* items(store: Store, feed: Feed, from: number, to: number, wal: string): AsyncGenerator<WalItem> {
	const [lo, hi] = [walFrom(feed, from, wal), walFrom(feed, to, wal)];
	const first = Math.floor(from / HOUR_MS) * HOUR_MS;
	const after = walHourPrefix(feed, first, wal);
	const objs: Obj[] = [];
	for (let day = Math.floor(from / DAY_MS) * DAY_MS; day < to; day += DAY_MS) {
		objs.push(...(await store.list(`${wal}${feed}/${dateStr(day)}/`, { after, before: hi })));
	}
	const raws = new Map<number, Obj[]>();
	const bundles = new Set<number>();
	for (const o of objs) {
		if (o.key <= after || o.key >= hi) continue;
		const { hour, bundle } = parseWalKey(o.key);
		if (bundle) {
			if (hour < to) bundles.add(hour);
		} else if (o.key >= lo) {
			if (!raws.has(hour)) raws.set(hour, []);
			raws.get(hour)!.push(o);
		}
	}
	for (let hour = first; hour < to; hour += HOUR_MS) {
		const rawHere = raws.get(hour) ?? [];
		if (!bundles.has(hour)) {
			yield* rawHere;
			continue;
		}
		// Snapshots that arrived after their hour was bundled stay single, so merge them in
		let i = 0;
		for await (const s of readBundle([await store.get(bundleKey(feed, hour, wal))])) {
			if (s.key < lo || s.key >= hi) continue;
			for (; i < rawHere.length && rawHere[i].key < s.key; i++) yield rawHere[i];
			// The bundle's copy, if the compactor hasn't yet deleted the single one
			if (i < rawHere.length && rawHere[i].key === s.key) i++;
			yield { key: s.key, uploaded: s.uploaded, data: s.data };
		}
		yield* rawHere.slice(i);
	}
}

/**
 * Every snapshot of `feed` named in `[from, to)` (epoch ms), with its bytes, in key order: one bundle's snapshot, or a
 * few single ones, in memory at a time.
 */
export async function* walRead(store: Store, feed: Feed, from: number, to: number, wal = WAL): AsyncGenerator<Snapshot> {
	let pending: Obj[] = [];
	async function* flush(): AsyncGenerator<Snapshot> {
		const bufs = await Promise.all(pending.map((o) => store.get(o.key)));
		for (let i = 0; i < pending.length; i++) yield { ...pending[i], data: bufs[i] };
		pending = [];
	}
	for await (const item of items(store, feed, from, to, wal)) {
		if (item.data) {
			yield* flush();
			yield item as Snapshot;
		} else {
			pending.push(item);
			if (pending.length === BATCH) yield* flush();
		}
	}
	yield* flush();
}

/**
 * The snapshots of `feed` named in `[from, to)` (epoch ms), in key order, to choose from before reading them
 * (`walGet`). Bundled ones come with their bytes, so this is for feeds whose hours are small (alerts).
 */
export async function walList(store: Store, feed: Feed, from: number, to: number, wal = WAL): Promise<WalItem[]> {
	const out: WalItem[] = [];
	for await (const item of items(store, feed, from, to, wal)) out.push(item);
	return out;
}

/** The bytes of snapshots from `walList`, in order, a few at a time */
export async function* walGet(store: Store, objs: WalItem[]): AsyncGenerator<Snapshot> {
	for (let i = 0; i < objs.length; i += BATCH) {
		const batch = objs.slice(i, i + BATCH);
		const bufs = await Promise.all(batch.map((o) => o.data ?? store.get(o.key)));
		for (let j = 0; j < batch.length; j++) yield { key: batch[j].key, uploaded: batch[j].uploaded, data: bufs[j] };
	}
}
