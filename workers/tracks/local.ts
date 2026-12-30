/**
 * Builds hours of tracks locally from a mirror of the raw snapshots, to compare builds:
 *
 *   pnpm tracks:local <snapshots dir> <out dir> <first hour> <last hour> [plain]
 *
 * `<snapshots dir>` holds `wal/vehicles/YYYY-MM-DD/*.pb`, named as in R2. Hours are UTC (`2026-12-21T11`), both
 * included. Tracks follow their trips' shapes, read from `../tmp/derived/shapes/v1/` (`pnpm schedule:local shapes`),
 * with schedule versions' stored times from the public archive; `plain` builds them without. Files are written under
 * `<out dir>` with the same keys as in R2.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { parseHeader, readVehicles } from '../lib/gtfsrt';
import { tracksKey } from '../lib/keys';
import { BUS_STATIC, shapesFor, type ShapesStore } from '../lib/shapes';
import { encodeTracks, HOUR_S, LEAD_S, TAIL_S, TrackBuilder } from '../lib/tracks';

const SITE = 'https://njt.hccs.dev/api/files';
const HEADERS = { 'user-agent': 'njt-tracks-local/1' };
// Run from `workers/` (as `pnpm tracks:local` does)
const TMP = join(process.cwd(), '..', 'tmp');

const store: ShapesStore = {
	async list(prefix) {
		if (prefix === BUS_STATIC) {
			const res = await fetch(`${SITE}/list?prefix=${encodeURIComponent(prefix)}`, { headers: HEADERS });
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

const [src, out, first, last, mode] = process.argv.slice(2);
if (!last) throw new Error('Usage: tracks:local <snapshots dir> <out dir> <first hour> <last hour> [plain]');
const plain = mode === 'plain';
const hourMs = (s: string) => Date.parse(`${s}:00:00Z`);
const root = join(src, 'wal/vehicles');
const files = readdirSync(root)
	.sort()
	.flatMap((d) => readdirSync(join(root, d)).filter((f) => f.endsWith('.pb')).sort().map((f) => ({
		path: join(root, d, f),
		t: Date.parse(`${d}T${f.slice(0, 2)}:${f.slice(2, 4)}:${f.slice(4, 6)}Z`),
	})));
let total = 0;
for (let h = hourMs(first); h <= hourMs(last); h += HOUR_S * 1000) {
	const t0 = performance.now();
	const found = plain ? null : await shapesFor(store, h);
	const builder = new TrackBuilder(h / 1000, found?.shapes);
	const from = h - LEAD_S * 1000;
	const to = h + (HOUR_S + TAIL_S) * 1000;
	let n = 0;
	for (const { path, t } of files) {
		if (t < from || t >= to) continue;
		const buf = new Uint8Array(readFileSync(path));
		builder.add(parseHeader(buf).timestamp, readVehicles(buf));
		n++;
	}
	const bin = encodeTracks(builder.tracks(), from / 1000);
	const gz = gzipSync(bin);
	total += gz.length;
	const path = join(out, tracksKey(h));
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, gz);
	const snapped = plain ? '' : `, ${builder.snapped.yes} along shapes (${found?.versions.join(', ') ?? 'none'}), ${builder.snapped.no} not`;
	console.log(`${tracksKey(h)}: ${n} snapshots${snapped}; ${(gz.length / 1e3).toFixed(0)} KB in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}
console.log(`${(total / 1e6).toFixed(1)} MB in all`);
