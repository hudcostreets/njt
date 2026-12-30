import { describe, expect, test } from 'vitest';
import { BundleWriter, bundleMembers, differences, type Member, readBundle } from '../lib/bundle';
import { bundleKey, parseWalKey, walHourPrefix } from '../lib/keys';
import { TAR_END, type TarFile, tarFile, untar } from '../lib/tar';
import { bundle, fixture, TRIP_FILES, tripSnapshots } from './helpers';

const all = async <T>(gen: AsyncIterable<T>): Promise<T[]> => {
	const out: T[] = [];
	for await (const x of gen) out.push(x);
	return out;
};

describe('keys', () => {
	const HOUR = Date.parse('2026-12-20T21:00:00Z');
	test('a bundle sits just before its hour of snapshots', () => {
		expect([walHourPrefix('trips', HOUR + 1234), bundleKey('trips', HOUR + 1234)]).toEqual(['wal/trips/2026-12-20/21', 'wal/trips/2026-12-20/21.tar.zst']);
		expect(['wal/trips/2026-12-20/205959Z-ffffffff.pb', bundleKey('trips', HOUR), 'wal/trips/2026-12-20/210000Z-00000000.pb'].sort()).toEqual([
			'wal/trips/2026-12-20/205959Z-ffffffff.pb', 'wal/trips/2026-12-20/21.tar.zst', 'wal/trips/2026-12-20/210000Z-00000000.pb',
		]);
	});

	test('`parseWalKey`', () => {
		expect([parseWalKey('wal/trips/2026-12-20/215959Z-0123abcd.pb'), parseWalKey('wal/alerts/2026-12-20/21.tar.zst')]).toEqual([
			{ hour: HOUR, bundle: false }, { hour: HOUR, bundle: true },
		]);
		expect(() => parseWalKey('wal/trips/2026-12-20/21-00.json')).toThrow('Not a snapshot or bundle key: wal/trips/2026-12-20/21-00.json');
	});
});

describe('tar', () => {
	const files: TarFile[] = [
		{ name: 'wal/trips/2026-12-20/210010Z-8a02464c.pb', data: fixture(TRIP_FILES[0]), mtime: 1797800421007, pax: { 'SCHILY.xattr.user.r2.polled_at': '1797800410.125' } },
		{ name: `long/${'x'.repeat(120)}.pb`, data: new Uint8Array([1, 2, 3]), mtime: 5, pax: {} },
		{ name: 'empty', data: new Uint8Array(0), mtime: 1797800421000, pax: { note: 'a=b\nc é' } },
	];

	test('round trip: names (long ones too), bytes, mtimes to the ms, and pax fields', async () => {
		const blocks = [...files.flatMap(tarFile), TAR_END];
		const tar = new Uint8Array(blocks.reduce((n, b) => n + b.length, 0));
		blocks.reduce((at, b) => (tar.set(b, at), at + b.length), 0);
		expect(tar.length % 512).toBe(0);
		// Split into odd-sized chunks, as a stream would come
		const chunks = Array.from({ length: Math.ceil(tar.length / 777) }, (_, i) => tar.subarray(i * 777, (i + 1) * 777));
		expect(await all(untar((async function* () { yield* chunks; })()))).toEqual(files);
	});

	test('a truncated tar is an error', async () => {
		const blocks = tarFile(files[0]);
		await expect(all(untar((async function* () { yield* blocks; })()))).rejects.toThrow('Tar has no end');
		await expect(all(untar((async function* () { yield* blocks.slice(0, 4); yield blocks[4].subarray(0, 100); })()))).rejects.toThrow('Tar ended mid-block: wanted 683 bytes, got 100');
	});
});

describe('bundles', () => {
	test('round trip: every snapshot back, byte for byte, with its metadata', async () => {
		const snapshots = tripSnapshots();
		const { bytes } = await bundle(snapshots);
		expect(await all(readBundle([bytes]))).toEqual(snapshots);
	});

	test('the same snapshots make the same bundle', async () => {
		const [a, b] = await Promise.all([bundle(tripSnapshots()), bundle(tripSnapshots())]);
		expect(a.bytes).toEqual(b.bytes);
	});

	test('what goes in is what reads back', async () => {
		const { bytes, members } = await bundle(tripSnapshots());
		expect(members.map((m) => [m.key, m.size, m.sha256.slice(0, 8)])).toEqual([
			['wal/trips/2026-12-20/210010Z-8a02464c.pb', 683, 'a953a9c7'],
			['wal/trips/2026-12-20/210115Z-ee44be58.pb', 665, 'f517a4df'],
			['wal/trips/2026-12-20/210220Z-7cb1fc68.pb', 665, '772bb82c'],
		]);
		expect(await bundleMembers([bytes])).toEqual(members);
	});

	test('snapshots must come in key order', async () => {
		const [a, b] = tripSnapshots();
		const writer = new BundleWriter();
		await writer.add(b);
		await expect(writer.add(a)).rejects.toThrow(`Out of order: ${a.key} after ${b.key}`);
		writer.abort();
	});

	test('a bundle that grows too large is given up', async () => {
		const writer = new BundleWriter(100);
		await expect((async () => {
			for (const s of tripSnapshots()) await writer.add(s);
			await writer.finish();
		})()).rejects.toThrow('Bundle passed 100 bytes');
	});

	test('a damaged bundle is an error, not wrong snapshots', async () => {
		const { bytes } = await bundle(tripSnapshots());
		for (const at of [100, Math.floor(bytes.length / 2), bytes.length - 10]) {
			const bad = bytes.slice();
			bad[at] ^= 0x10;
			await expect(all(readBundle([bad]))).rejects.toThrow();
		}
		await expect(all(readBundle([bytes.subarray(0, bytes.length - 50)]))).rejects.toThrow();
	});
});

describe('differences', () => {
	const m = (key: string, more: Partial<Member> = {}): Member => ({ key, size: 3, sha256: 'aa', uploaded: 1000, customMetadata: { header_ts: '1' }, contentType: 'application/x-protobuf', ...more });

	test('none, for the same members', () => {
		expect(differences([m('a'), m('b')], [m('a'), m('b', { customMetadata: { header_ts: '1' } })])).toEqual([]);
	});

	test('each way a bundle can be wrong', () => {
		expect(differences([m('a'), m('b'), m('c')], [m('a', { sha256: 'ab' }), m('b', { uploaded: 1001, customMetadata: { header_ts: '2' } })])).toEqual([
			'2 members, expected 3',
			'#0 a: sha256 "ab", expected "aa"',
			'#1 b: uploaded 1001, expected 1000; customMetadata {"header_ts":"2"}, expected {"header_ts":"1"}',
			'#2: missing c',
		]);
		expect(differences([m('a')], [m('a', { contentType: undefined, size: 4 }), m('b')])).toEqual([
			'2 members, expected 1',
			'#0 a: size 4, expected 3; contentType undefined, expected "application/x-protobuf"',
			'#1: unexpected b',
		]);
	});
});
