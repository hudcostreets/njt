/**
 * Builds compact tables locally from the public archive (`https://njt.hccs.dev/api/files`), for testing and backfill:
 *
 *   pnpm tables:local 2026-12-20T21 [2026-12-20T23]   # one hour, or a range of hours (inclusive)
 *
 * Snapshots are cached under `../tmp/archive/`, and tables written under `../tmp/derived/`, with the same keys as in R2.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tableKey, type TableName } from '../lib/keys';
import { filesApiStore } from '../lib/files-api';
import { buildHour, HOUR_MS, versionsAt } from './build';

// Run from `workers/` (as `pnpm tables:local` does)
const ROOT = join(process.cwd(), '..', 'tmp');
const store = filesApiStore(join(ROOT, 'archive'), 'njt-tables-local/1');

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
