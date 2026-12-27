import { beforeEach, describe, expect, test, vi } from 'vitest';
import { targets } from '../ferries/index';
import { sample, type Target } from '../lib/poll';

/** A FeedMessage: a header stamped `ts` (13 bytes in all, for these timestamps), then the given entity ids (5 bytes each) */
function feed(ts: number, ...ids: string[]): Uint8Array {
	const varint = (n: number): number[] => {
		const out: number[] = [];
		for (; n >= 0x80; n = Math.floor(n / 0x80)) out.push((n % 0x80) | 0x80);
		return [...out, n];
	};
	const header = [0x0a, 0x03, 0x32, 0x2e, 0x30, 0x18, ...varint(ts)];
	const entities = ids.flatMap((id) => [0x12, id.length + 2, 0x0a, id.length, ...new TextEncoder().encode(id)]);
	return new Uint8Array([0x0a, header.length, ...header, ...entities]);
}

/** Records what's written */
const bucket = () => {
	const puts: { key: string; bytes: number; header_ts: string }[] = [];
	return {
		puts,
		put: async (key: string, data: Uint8Array, opts: { customMetadata: Record<string, string> }): Promise<null> => {
			puts.push({ key, bytes: data.length, header_ts: opts.customMetadata.header_ts });
			return null;
		},
	};
};

let n = 0;
/** A target serving `responses` in turn, with an id of its own so earlier tests' writes don't count */
function target(...responses: (Uint8Array | number)[]): Target {
	const id = `t${n++}`;
	return {
		id,
		fetch: async () => {
			const next = responses.shift()!;
			return typeof next === 'number' ? new Response('', { status: next }) : new Response(next);
		},
		key: (ts, sha) => `${id}/${ts}-${sha.slice(0, 4)}.pb`,
		everyMs: 10_000,
	};
}

const strip = ({ polled_at, ...rest }: { polled_at: number }) => {
	expect(polled_at).toBe(1798387800);
	return rest;
};

describe('sample', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(1798387800_000);
	});

	test('writes a snapshot, skips one whose entities are unchanged though its header moved, and writes the next change', async () => {
		const t = target(feed(1798387779, 'a', 'b'), feed(1798387789, 'a', 'b'), feed(1798387799, 'a', 'c'));
		const b = bucket();
		const samples = [await sample(t, b), await sample(t, b), await sample(t, b)].map(strip);
		const keys = b.puts.map((p) => p.key);
		expect(samples).toEqual([
			{ header_ts: 1798387779, bytes: 23, outcome: 'written', key: keys[0] },
			{ header_ts: 1798387789, bytes: 23, outcome: 'unchanged' },
			{ header_ts: 1798387799, bytes: 23, outcome: 'written', key: keys[1] },
		]);
		expect(b.puts.map(({ key, ...rest }) => ({ key: key.replace(/-\w{4}\.pb$/, ''), ...rest }))).toEqual([
			{ key: `${t.id}/1798387779`, bytes: 23, header_ts: '1798387779' },
			{ key: `${t.id}/1798387799`, bytes: 23, header_ts: '1798387799' },
		]);
	});

	test('an empty feed (no entities) is still a snapshot', async () => {
		const b = bucket();
		expect(strip(await sample(target(feed(1798387779)), b))).toEqual({ header_ts: 1798387779, bytes: 13, outcome: 'written', key: b.puts[0].key });
	});

	test('records HTTP errors and unreadable payloads, writing nothing', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const t = target(503, new Uint8Array([0x12, 0x00]));
		const b = bucket();
		expect([await sample(t, b), await sample(t, b)].map(strip)).toEqual([
			{ outcome: 'error', error: 'Error: HTTP 503' },
			{ outcome: 'error', error: 'Error: Expected FeedMessage.header first, got field 2' },
		]);
		expect(b.puts).toEqual([]);
	});
});

test('ferry targets: each operator\'s three feeds, archived under its own folder', () => {
	expect(targets().map(({ id, everyMs, key }) => [id, everyMs, key(1798387779, 'abcdef0123')])).toEqual([
		['nyww/vehicles', 10_000, 'ferries/nyww/wal/vehicles/2026-12-27/160939Z-abcdef01.pb'],
		['nyww/trips', 30_000, 'ferries/nyww/wal/trips/2026-12-27/160939Z-abcdef01.pb'],
		['nyww/alerts', 60_000, 'ferries/nyww/wal/alerts/2026-12-27/160939Z-abcdef01.pb'],
		['nycferry/vehicles', 10_000, 'ferries/nycferry/wal/vehicles/2026-12-27/160939Z-abcdef01.pb'],
		['nycferry/trips', 30_000, 'ferries/nycferry/wal/trips/2026-12-27/160939Z-abcdef01.pb'],
		['nycferry/alerts', 60_000, 'ferries/nycferry/wal/alerts/2026-12-27/160939Z-abcdef01.pb'],
	]);
});
