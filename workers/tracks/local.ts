/**
 * Builds hours of tracks locally, to compare builds or rebuild hours without writing to R2:
 *
 *   pnpm tracks:local <source> <out dir> <first hour> <last hour> [plain]
 *
 * `<source>` is `api`, to read the archive's raw snapshots (single or bundled) from the public files API
 * (`https://njt.hccs.dev/api/files`, cached under `../tmp/archive/`), or a directory holding `wal/vehicles/` with keys
 * as in R2. Hours are UTC (`2026-12-21T11`), both included. Tracks follow their trips' shapes, read from
 * `../tmp/derived/shapes/v1/` (`pnpm schedule:local shapes`, or copies of R2's), with schedule versions' stored times
 * from the public archive; `plain` builds them without. Files are written under `<out dir>` with the same keys as in R2.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { filesApiStore } from '../lib/files-api';
import { tracksKey } from '../lib/keys';
import { BUS_STATIC, shapesFor, type ShapesStore } from '../lib/shapes';
import { HOUR_S } from '../lib/tracks';
import type { Obj, Store } from '../lib/wal';
import { trackHour } from './index';

const SITE = 'https://njt.hccs.dev/api/files';
const USER_AGENT = 'njt-tracks-local/1';
// Run from `workers/` (as `pnpm tracks:local` does)
const TMP = join(process.cwd(), '..', 'tmp');

const shapesStore: ShapesStore = {
	async list(prefix) {
		if (prefix === BUS_STATIC) {
			const res = await fetch(`${SITE}/list?prefix=${encodeURIComponent(prefix)}`, { headers: { 'user-agent': USER_AGENT } });
			if (!res.ok) throw new Error(`${prefix}: HTTP ${res.status}`);
			const page = (await res.json()) as { entries: { key: string; lastModified: string; isDir: boolean }[] };
			return page.entries.filter((e) => !e.isDir).map((e) => ({ key: e.key, uploaded: Date.parse(e.lastModified) }));
		}
		const dir = join(TMP, prefix);
		return existsSync(dir) ? readdirSync(dir).map((f) => ({ key: `${prefix}${f}`, uploaded: 0 })) : [];
	},
	async get(key) {
		const path = join(TMP, key);
		return existsSync(path) ? new Uint8Array(readFileSync(path)) : null;
	},
};

/** Snapshots and bundles in a directory, by key */
function dirStore(root: string): Store {
	return {
		async list(prefix, { after, before } = {}) {
			const dir = join(root, prefix);
			if (!existsSync(dir)) return [];
			return readdirSync(dir)
				.map((f): Obj => ({ key: `${prefix}${f}`, uploaded: 0 }))
				.filter(({ key }) => (after === undefined || key > after) && (before === undefined || key < before))
				.sort((a, b) => (a.key < b.key ? -1 : 1));
		},
		async get(key) {
			return new Uint8Array(readFileSync(join(root, key)));
		},
	};
}

const [src, out, first, last, mode] = process.argv.slice(2);
if (!last) throw new Error('Usage: tracks:local <api | snapshots dir> <out dir> <first hour> <last hour> [plain]');
const plain = mode === 'plain';
const store = src === 'api' ? filesApiStore(join(TMP, 'archive'), USER_AGENT) : dirStore(src);
const hourMs = (s: string) => Date.parse(`${s}:00:00Z`);
let total = 0;
for (let h = hourMs(first); h <= hourMs(last); h += HOUR_S * 1000) {
	const t0 = performance.now();
	const found = plain ? null : await shapesFor(shapesStore, h);
	const { tracks, snapshots, snapped } = await trackHour(store, h, undefined, found?.shapes);
	const gz = gzipSync(tracks);
	total += gz.length;
	const path = join(out, tracksKey(h));
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, gz);
	const along = plain ? '' : `, ${snapped.yes} along shapes (${found?.versions.join(', ') ?? 'none'}), ${snapped.no} not`;
	console.log(`${tracksKey(h)}: ${snapshots} snapshots${along}; ${(gz.length / 1e3).toFixed(0)} KB in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}
console.log(`${(total / 1e6).toFixed(1)} MB in all`);
