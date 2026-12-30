import { describe, expect, test } from 'vitest';
import { readBundle, sha256, type Snapshot } from '../lib/bundle';
import { bundleKey, ferryWal, WAL } from '../lib/keys';
import { type Bucket, compact, CUTOFF_MS, plan, run, type State, STATE_KEY, stateKey, walsOf } from '../compact/index';
import { bundle, tripSnapshots } from './helpers';

interface Stored {
	data: Uint8Array;
	uploaded: Date;
	customMetadata?: Record<string, string>;
	httpMetadata?: { contentType?: string };
}

/** An in-memory R2 bucket, enough for the compactor. `onPut` can change what gets stored. */
class FakeBucket implements Bucket {
	objects = new Map<string, Stored>();
	clock = Date.parse('2026-12-24T00:00:00Z');
	onPut?: (key: string, data: Uint8Array) => Uint8Array;

	constructor(snapshots: Snapshot[] = []) {
		for (const s of snapshots) this.objects.set(s.key, { data: s.data, uploaded: new Date(s.uploaded), customMetadata: s.customMetadata, httpMetadata: { contentType: s.contentType } });
	}

	async list({ prefix, limit }: { prefix: string; limit?: number }) {
		const keys = [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort().slice(0, limit);
		return { objects: keys.map((key) => ({ key, size: this.objects.get(key)!.data.length })), truncated: false };
	}

	async get(key: string) {
		const o = this.objects.get(key);
		if (!o) return null;
		return { ...o, body: new Response(o.data.slice()).body!, arrayBuffer: async () => o.data.slice().buffer };
	}

	async put(key: string, value: Uint8Array | string, { httpMetadata, customMetadata }: { httpMetadata: { contentType: string }; customMetadata?: Record<string, string> }) {
		const data = typeof value === 'string' ? new TextEncoder().encode(value) : value;
		this.objects.set(key, { data: this.onPut?.(key, data) ?? data, uploaded: new Date(this.clock++), httpMetadata, ...(customMetadata ? { customMetadata } : {}) });
	}

	async delete(keys: string[]) {
		for (const key of keys) this.objects.delete(key);
	}

	keys = () => [...this.objects.keys()].sort();
	state = (key = STATE_KEY): State => JSON.parse(new TextDecoder().decode(this.objects.get(key)!.data));
}

const all = async <T>(gen: AsyncIterable<T>): Promise<T[]> => {
	const out: T[] = [];
	for await (const x of gen) out.push(x);
	return out;
};

const H = Date.parse('2026-12-20T21:00:00Z');
const KEY = bundleKey('trips', H);
const SNAPSHOTS = tripSnapshots();
const KEYS = SNAPSHOTS.map((s) => s.key);
const BYTES = SNAPSHOTS.reduce((n, s) => n + s.data.length, 0);
const read = async (b: FakeBucket, key = KEY) => all(readBundle([b.objects.get(key)!.data]));

describe('compact', () => {
	test('bundles an hour, checks it, and deletes its snapshots', async () => {
		const b = new FakeBucket(SNAPSHOTS);
		const p = await plan(b, 'trips', H);
		expect(p).toEqual({ feed: 'trips', hour: H, bundled: false, raws: KEYS, bytes: BYTES });
		const { ms, bundleBytes, ...c } = await compact(b, p);
		expect(c).toEqual({ snapshots: 3, bytes: BYTES, deleted: 3 });
		expect(b.keys()).toEqual([KEY]);
		expect(bundleBytes).toBe(b.objects.get(KEY)!.data.length);
		expect(await read(b)).toEqual(SNAPSHOTS);
		expect([b.objects.get(KEY)!.httpMetadata, b.objects.get(KEY)!.customMetadata]).toEqual([
			{ contentType: 'application/zstd' }, { snapshots: '3', bytes: `${BYTES}` },
		]);
		expect(await plan(b, 'trips', H)).toEqual({ feed: 'trips', hour: H, bundled: true, raws: [], bytes: 0 });
	});

	test('after a run stopped between writing the bundle and deleting: the same bundle, and the snapshots deleted', async () => {
		const clean = new FakeBucket(SNAPSHOTS);
		await compact(clean, await plan(clean, 'trips', H));
		const b = new FakeBucket(SNAPSHOTS);
		b.objects.set(KEY, clean.objects.get(KEY)!);
		await compact(b, await plan(b, 'trips', H));
		expect(b.keys()).toEqual([KEY]);
		expect(b.objects.get(KEY)!.data).toEqual(clean.objects.get(KEY)!.data);
	});

	test('a snapshot that came after its hour was bundled joins the bundle', async () => {
		const b = new FakeBucket(SNAPSHOTS.slice(0, 2));
		await compact(b, await plan(b, 'trips', H));
		b.objects.set(SNAPSHOTS[2].key, new FakeBucket([SNAPSHOTS[2]]).objects.get(SNAPSHOTS[2].key)!);
		const p = await plan(b, 'trips', H);
		expect([p.bundled, p.raws]).toEqual([true, [SNAPSHOTS[2].key]]);
		const { snapshots, deleted } = await compact(b, p);
		expect([snapshots, deleted]).toEqual([3, 1]);
		expect(b.keys()).toEqual([KEY]);
		expect(await read(b)).toEqual(SNAPSHOTS);
	});

	test('two different copies of a snapshot: nothing is written or deleted', async () => {
		const b = new FakeBucket(SNAPSHOTS);
		const old = (await bundle([{ ...SNAPSHOTS[0], data: new Uint8Array([1, 2, 3]) }])).bytes;
		b.objects.set(KEY, { data: old, uploaded: new Date(0) });
		const sha = await sha256(new Uint8Array([1, 2, 3]));
		await expect(compact(b, await plan(b, 'trips', H))).rejects.toThrow(new Error(
			`Two different copies of ${KEYS[0]}: #0 ${KEYS[0]}: size 683, expected 3; sha256 "${await sha256(SNAPSHOTS[0].data)}", expected "${sha}"`,
		));
		expect(b.keys()).toEqual([KEY, ...KEYS]);
		expect(b.objects.get(KEY)!.data).toEqual(old);
	});
});

describe('the check before deleting refuses any difference', () => {
	const sha = async (i: number) => sha256(SNAPSHOTS[i].data);
	const cases: [string, () => Promise<Uint8Array>, () => Promise<string>][] = [
		['a snapshot missing', async () => (await bundle(SNAPSHOTS.slice(0, 2))).bytes, async () => `2 members, expected 3; #2: missing ${KEYS[2]}`],
		[
			'a snapshot changed',
			async () => (await bundle([SNAPSHOTS[0], { ...SNAPSHOTS[1], data: SNAPSHOTS[2].data }, SNAPSHOTS[2]])).bytes,
			async () => `#1 ${KEYS[1]}: sha256 "${await sha(2)}", expected "${await sha(1)}"`,
		],
		[
			'metadata changed',
			async () => (await bundle([SNAPSHOTS[0], { ...SNAPSHOTS[1], customMetadata: { polled_at: '1' } }, SNAPSHOTS[2]])).bytes,
			async () => `#1 ${KEYS[1]}: customMetadata {"polled_at":"1"}, expected {"polled_at":"1797800475.125","header_ts":"1797800475"}`,
		],
		[
			'written time changed',
			async () => (await bundle([{ ...SNAPSHOTS[0], uploaded: SNAPSHOTS[0].uploaded + 1 }, ...SNAPSHOTS.slice(1)])).bytes,
			async () => `#0 ${KEYS[0]}: uploaded ${SNAPSHOTS[0].uploaded + 1}, expected ${SNAPSHOTS[0].uploaded}`,
		],
	];

	test.each(cases)('%s', async (_, stored, problem) => {
		const b = new FakeBucket(SNAPSHOTS);
		const bad = await stored();
		b.onPut = () => bad;
		await expect(compact(b, await plan(b, 'trips', H))).rejects.toThrow(new Error(`${KEY} isn't what was written, so its snapshots were kept: ${await problem()}`));
		expect(b.keys()).toEqual([KEY, ...KEYS]);
	});

	test('damaged bytes', async () => {
		const b = new FakeBucket(SNAPSHOTS);
		b.onPut = (_, data) => {
			const bad = data.slice();
			bad[bad.length >> 1] ^= 1;
			return bad;
		};
		await expect(compact(b, await plan(b, 'trips', H))).rejects.toThrow();
		expect(b.keys()).toEqual([KEY, ...KEYS]);
	});
});

describe('run', () => {
	// Two hours of trip updates: 21:00 (the fixtures), and 22:00
	const later = SNAPSHOTS.map((s) => ({ ...s, key: s.key.replace('/21', '/22'), uploaded: s.uploaded + 3_600_000 }));
	const LATER = bundleKey('trips', H + 3_600_000);
	const ripe = (hour: number) => hour + 3_600_000 + CUTOFF_MS;

	test('a ferry operator\'s folder, with its own place, apart from NJT\'s', async () => {
		const wal = ferryWal('nyww');
		const ferry = SNAPSHOTS.map((s) => ({ ...s, key: s.key.replace(WAL, wal) }));
		const b = new FakeBucket([...SNAPSHOTS, ...ferry]);
		await run(b, ripe(H), undefined, wal);
		const FERRY_STATE = 'state/compact/ferries-nyww-wal.json';
		expect(stateKey(wal)).toBe(FERRY_STATE);
		expect(b.keys()).toEqual([...KEYS, FERRY_STATE, bundleKey('trips', H, wal)].sort());
		expect(b.state(FERRY_STATE)).toEqual({ next: { trips: '2026-12-20T22' }, trying: {} });
		expect(await read(b, bundleKey('trips', H, wal))).toEqual(ferry);
	});

	test('`WALS`: NJT\'s folder when unset, else the folders listed', () => {
		expect([walsOf(), walsOf(''), walsOf('wal/, ferries/nyww/wal/,ferries/nycferry/wal/')]).toEqual([
			['wal/'], ['wal/'], ['wal/', 'ferries/nyww/wal/', 'ferries/nycferry/wal/'],
		]);
	});

	test('hours old enough, from the first, then from where it got to; again, nothing', async () => {
		const b = new FakeBucket([...SNAPSHOTS, ...later]);
		expect(await run(b, ripe(H) - 1)).toEqual([]);
		expect(b.objects.has(STATE_KEY)).toBe(false);
		const log = await run(b, ripe(H));
		const bundleBytes = b.objects.get(KEY)!.data.length;
		expect(log.map((l) => l.replace(/ in [\d.]+ s;/, ' in <time>;'))).toEqual([
			`trips 2026-12-20T21: 3 snapshots, 0.0 MB → 0.00 MB (${(BYTES / bundleBytes).toFixed(1)}x) in <time>; deleted 3`,
		]);
		expect(b.keys()).toEqual([...later.map((s) => s.key), STATE_KEY, KEY].sort());
		expect(b.state()).toEqual({ next: { trips: '2026-12-20T22' }, trying: {} });
		await run(b, ripe(H + 3_600_000));
		expect(b.keys()).toEqual([STATE_KEY, KEY, LATER].sort());
		expect(b.state()).toEqual({ next: { trips: '2026-12-20T23' }, trying: {} });
		const before = new Map(b.objects);
		expect(await run(b, ripe(H + 3_600_000))).toEqual([]);
		expect(b.objects).toEqual(before);
	});

	test('stops when the budget is spent, after at least one hour', async () => {
		const b = new FakeBucket([...SNAPSHOTS, ...later]);
		await run(b, ripe(H + 3_600_000), BYTES + 1);
		expect(b.keys()).toEqual([...later.map((s) => s.key), STATE_KEY, KEY].sort());
		await run(b, ripe(H + 3_600_000), 1);
		expect(b.keys()).toEqual([STATE_KEY, KEY, LATER].sort());
	});

	test('a failed hour stops its feed, keeps its snapshots, and says why', async () => {
		const b = new FakeBucket([...SNAPSHOTS, ...later]);
		const bad = (await bundle(SNAPSHOTS.slice(0, 2))).bytes;
		b.onPut = (key, data) => (key === KEY ? bad : data);
		await expect(run(b, ripe(H + 3_600_000))).rejects.toThrow(new Error(
			`Compacting failed, so those feeds stopped (${STATE_KEY}): trips 2026-12-20T21: Error: ${KEY} isn't what was written, so its snapshots were kept: 2 members, expected 3; #2: missing ${KEYS[2]}`,
		));
		expect(b.keys()).toEqual([...KEYS, ...later.map((s) => s.key), STATE_KEY, KEY].sort());
		const failed = { trips: `2026-12-20T21: Error: ${KEY} isn't what was written, so its snapshots were kept: 2 members, expected 3; #2: missing ${KEYS[2]}` };
		expect(b.state()).toEqual({ next: {}, trying: {}, failed });
		b.onPut = undefined;
		expect(await run(b, ripe(H + 3_600_000))).toEqual([`trips: stopped (${failed.trips})`]);
		expect(b.keys()).toEqual([...KEYS, ...later.map((s) => s.key), STATE_KEY, KEY].sort());
	});

	test('an hour that runs keep stopping partway through stops its feed', async () => {
		const b = new FakeBucket(SNAPSHOTS);
		const state: State = { next: { trips: '2026-12-20T21' }, trying: { trips: { hour: '2026-12-20T21', runs: 3 } } };
		await b.put(STATE_KEY, JSON.stringify(state), { httpMetadata: { contentType: 'application/json' } });
		await expect(run(b, ripe(H))).rejects.toThrow(new Error(`Compacting failed, so those feeds stopped (${STATE_KEY}): trips 2026-12-20T21: 3 runs stopped partway (out of memory or CPU?)`));
		expect(b.keys()).toEqual([...KEYS, STATE_KEY].sort());
		expect(b.state()).toEqual({ next: { trips: '2026-12-20T21' }, trying: {}, failed: { trips: '2026-12-20T21: 3 runs stopped partway (out of memory or CPU?)' } });
	});
});
