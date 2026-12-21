/**
 * Turns each finished hour of trip updates and alerts into compact parquet tables (`../lib/tables.ts`): `trips`,
 * `stop_times`, `predictions` and `alerts` under `derived/{table}/v1/{date}/{HH}.parquet`. An hour of trip updates is
 * 15-180 MB of snapshots, and its tables ~3 MB.
 *
 * Like `../tracks`, it only reads `wal/` and `static/`, and only writes `derived/`, which can be deleted and rebuilt
 * at any time; and it catches up on hours it missed, a few per run.
 */
import { parseTableKey, tableKey, tablePrefix, type TableName } from '../lib/keys';
import { buildHour, HOUR_MS, type Obj, type Store, versionsAt } from './build';

interface Env {
	BUCKET: R2Bucket;
}

/** An hour takes ~10 s of CPU and ~80 requests at a weekday rush */
const MAX_HOURS = 3;
/** Trip snapshots stamped just before the hour can land a few seconds after it */
const SETTLE_MS = 3 * 60_000;
/** How far back a missed hour is still built. Raw snapshots will be bundled and deleted after a few days
 *  (`specs/gtfs-archive.md`, Phase 2); hours with no trip snapshots are skipped, not written empty. */
const LOOKBACK_MS = 7 * 24 * HOUR_MS;

/** Finished hours (epoch ms) from `start` that aren't in `built`, oldest first */
export function unbuilt(built: Set<number>, start: number, now: number): number[] {
	const hours: number[] = [];
	for (let t = Math.floor(start / HOUR_MS) * HOUR_MS; t + HOUR_MS + SETTLE_MS <= now; t += HOUR_MS) {
		if (!built.has(t)) hours.push(t);
	}
	return hours;
}

const r2Store = (bucket: R2Bucket): Store => ({
	async list(prefix) {
		const objs: Obj[] = [];
		for (let cursor: string | undefined; ; ) {
			const page = await bucket.list({ prefix, cursor });
			objs.push(...page.objects.map((o) => ({ key: o.key, uploaded: o.uploaded.getTime() })));
			if (!page.truncated) return objs;
			cursor = page.cursor;
		}
	},
	async get(key) {
		const obj = await bucket.get(key);
		if (!obj) throw new Error(`Snapshot vanished: ${key}`);
		return new Uint8Array(await obj.arrayBuffer());
	},
});

/** Written last, so its presence means the hour is done */
const MARKER: TableName = 'trips';

export default {
	async scheduled(event, { BUCKET }): Promise<void> {
		const now = event.scheduledTime;
		const { objects: [first] } = await BUCKET.list({ prefix: 'wal/trips/', limit: 1 });
		if (!first) return;
		const m = first.key.match(/(\d{4}-\d{2}-\d{2})\/(\d{2})/)!;
		const start = Math.max(Date.parse(`${m[1]}T${m[2]}:00:00Z`), now - LOOKBACK_MS);
		const store = r2Store(BUCKET);
		const built = (await store.list(tablePrefix(MARKER))).map((o) => parseTableKey(o.key));
		const todo = unbuilt(new Set(built), start, now).slice(0, MAX_HOURS);
		if (!todo.length) return;
		const versionAt = await versionsAt(store);
		for (const hour of todo) {
			const { tables, rows, inputs } = await buildHour(store, hour, versionAt);
			const label = new Date(hour).toISOString().slice(0, 13);
			if (!inputs.trips) {
				console.warn(`${label}: no trip snapshots; skipped`);
				continue;
			}
			const names = (Object.keys(tables) as TableName[]).sort((a, b) => Number(a === MARKER) - Number(b === MARKER));
			for (const name of names) {
				await BUCKET.put(tableKey(name, hour), tables[name]!, {
					httpMetadata: { contentType: 'application/vnd.apache.parquet' },
					customMetadata: { rows: `${rows[name]}` },
				});
			}
			const bytes = Object.values(tables).reduce((n, b) => n + b.length, 0);
			console.log(`${label}: ${inputs.trips} trip snapshots (${(inputs.tripBytes / 1e6).toFixed(1)} MB) and ${inputs.alerts} alert snapshots → ${(bytes / 1e6).toFixed(2)} MB; ${JSON.stringify(rows)}`);
		}
	},
} satisfies ExportedHandler<Env>;
