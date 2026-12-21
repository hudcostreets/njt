/**
 * Builds compact tables locally from the public archive (`https://njt.hccs.dev/api/files`), for testing and backfill:
 *
 *   pnpm tables:local 2026-12-20T21 [2026-12-20T23]   # one hour, or a range of hours (inclusive)
 *
 * Snapshots are cached under `../tmp/archive/`, and tables written under `../tmp/derived/`, with the same keys as in R2.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tableKey, type TableName } from '../lib/keys';
import { buildHour, HOUR_MS, type Obj, type Store, versionsAt } from './build';

const SITE = 'https://njt.hccs.dev/api/files';
// Cloudflare turns away clients that don't name themselves
const HEADERS = { 'user-agent': 'njt-tables-local/1' };
// Run from `workers/` (as `pnpm tables:local` does)
const ROOT = join(process.cwd(), '..', 'tmp');

const store: Store = {
	async list(prefix) {
		const objs: Obj[] = [];
		for (let cursor: string | undefined; ; ) {
			const url = `${SITE}/list?prefix=${encodeURIComponent(prefix)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
			const res = await fetch(url, { headers: HEADERS });
			if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
			const page = (await res.json()) as { entries: { key: string; lastModified: string; isDir: boolean }[]; cursor?: string };
			objs.push(...page.entries.filter((e) => !e.isDir).map((e) => ({ key: e.key, uploaded: Date.parse(e.lastModified) })));
			if (!(cursor = page.cursor)) return objs;
		}
	},
	async get(key) {
		const path = join(ROOT, 'archive', key);
		if (existsSync(path)) return new Uint8Array(readFileSync(path));
		const res = await fetch(`${SITE}/get?path=${encodeURIComponent(key)}`, { headers: HEADERS });
		if (!res.ok) throw new Error(`${key}: HTTP ${res.status}`);
		const buf = new Uint8Array(await res.arrayBuffer());
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, buf);
		return buf;
	},
};

const hourOf = (s: string): number => Date.parse(`${s}:00:00Z`);
const [first, last = first] = process.argv.slice(2);
if (!first) throw new Error('Usage: pnpm tables:local <YYYY-MM-DDTHH> [<YYYY-MM-DDTHH>]');
const versionAt = await versionsAt(store);
for (let hour = hourOf(first); hour <= hourOf(last); hour += HOUR_MS) {
	const t0 = performance.now();
	const built = await buildHour(store, hour, versionAt);
	const sizes: string[] = [];
	for (const [name, bytes] of Object.entries(built.tables) as [TableName, Uint8Array][]) {
		const path = join(ROOT, tableKey(name, hour));
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, bytes);
		sizes.push(`${name} ${built.rows[name]} rows ${(bytes.length / 1e3).toFixed(0)} KB`);
	}
	const total = Object.values(built.tables).reduce((n, b) => n + b.length, 0);
	console.log(`${new Date(hour).toISOString().slice(0, 13)}: ${built.inputs.trips} trip snapshots (${(built.inputs.tripBytes / 1e6).toFixed(1)} MB) + ${built.inputs.alerts} alert snapshots → ${(total / 1e6).toFixed(2)} MB in ${((performance.now() - t0) / 1000).toFixed(1)} s, heap ${(process.memoryUsage().heapUsed / 1e6).toFixed(0)} MB; ${sizes.join(', ')}`);
}
