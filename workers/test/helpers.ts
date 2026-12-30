/** Fixtures and stand-ins shared by tests */
import { readdirSync, readFileSync } from 'node:fs';
import { BundleWriter, type Member, type Snapshot } from '../lib/bundle';
import { bundleKey, type Feed } from '../lib/keys';
import { type Obj, type Store } from '../lib/wal';

export const FIXTURES = new URL('./fixtures/', import.meta.url);
export const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(name, FIXTURES)));
export const TRIP_FILES = readdirSync(FIXTURES).filter((f) => f.startsWith('trips-')).sort();

/** The trip fixtures as R2 holds them: `wal/trips/2026-12-20/210010Z-8a02464c.pb`, … */
export const tripSnapshots = (): Snapshot[] => TRIP_FILES.map((f, i) => {
	const name = f.split('-').slice(2).join('-');
	return {
		key: `wal/trips/2026-12-20/${name}`,
		data: fixture(f),
		uploaded: Date.parse(`2026-12-20T21:0${i}:2${i}.${i}07Z`),
		customMetadata: { polled_at: `${1797800410 + 65 * i}.${i}25`, header_ts: `${1797800410 + 65 * i}` },
		contentType: 'application/x-protobuf',
	};
});

export async function bundle(snapshots: Snapshot[]): Promise<{ bytes: Uint8Array; members: Member[] }> {
	const writer = new BundleWriter();
	for (const s of snapshots) await writer.add(s);
	const bytes = await writer.finish();
	return { bytes, members: writer.members };
}

/** An in-memory bucket. It ignores list ranges, as a store may. */
export function memStore(objects: Map<string, { uploaded: number; data: Uint8Array }>): Store {
	return {
		async list(prefix) {
			return [...objects.keys()].filter((k) => k.startsWith(prefix)).sort().map((key): Obj => ({ key, uploaded: objects.get(key)!.uploaded }));
		},
		async get(key) {
			if (!objects.has(key)) throw new Error(`No ${key}`);
			return objects.get(key)!.data;
		},
	};
}

/** Snapshots as single objects, with those of `bundled` hours (`bundleKey`) in bundles instead */
export async function storeOf(snapshots: Snapshot[], bundled: { feed: Feed; hour: number }[] = []): Promise<Store> {
	const objects = new Map(snapshots.map((s) => [s.key, { uploaded: s.uploaded, data: s.data }]));
	for (const { feed, hour } of bundled) {
		const key = bundleKey(feed, hour);
		const inHour = snapshots.filter((s) => s.key.startsWith(key.replace('.tar.zst', '')));
		for (const s of inHour) objects.delete(s.key);
		objects.set(key, { uploaded: hour + 80 * 3_600_000, data: (await bundle(inHour)).bytes });
	}
	return memStore(objects);
}
