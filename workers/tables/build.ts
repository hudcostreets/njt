/**
 * Builds one UTC hour of compact tables (`../lib/tables.ts`) from the raw archive. Storage is passed in, so the same
 * code runs in the Worker (`index.ts`, on R2) and locally (`local.ts`, over the site's public file API).
 */
import { parseHeader, readAlerts, readTripUpdates } from '../lib/gtfsrt';
import { dateStr, type TableName, walFrom } from '../lib/keys';
import { toParquet } from '../lib/parquet';
import { type AlertSnapshot, alertsTable, type Table, TripTables } from '../lib/tables';

export const HOUR_MS = 3_600_000;

export interface Obj {
	key: string;
	/** When it was written, epoch ms: for raw snapshots, when it was polled (within a second) */
	uploaded: number;
}

export interface Store {
	/** Every object under `prefix`, in key order */
	list(prefix: string): Promise<Obj[]>;
	get(key: string): Promise<Uint8Array>;
}

/** A Worker may have only 6 requests open at once */
const BATCH = Number(globalThis.process?.env?.NJT_TABLES_BATCH ?? 6);

async function* fetchAll(store: Store, keys: string[]): AsyncGenerator<[string, Uint8Array]> {
	for (let i = 0; i < keys.length; i += BATCH) {
		const batch = keys.slice(i, i + BATCH);
		const bufs = await Promise.all(batch.map((k) => store.get(k)));
		for (let j = 0; j < batch.length; j++) yield [batch[j], bufs[j]];
	}
}

/**
 * The G2 schedule version in effect at each moment: the latest stored before it, else the earliest (the archive of
 * real-time data began before the first schedule was stored). Our check is hourly, so a new version can be labeled up
 * to an hour late.
 */
export async function versionsAt(store: Store): Promise<(ms: number) => string> {
	const versions = (await store.list('static/bus-g2/'))
		.map((o) => ({ version: o.key.slice('static/bus-g2/'.length).replace(/\.zip$/, ''), at: o.uploaded }))
		.sort((a, b) => a.at - b.at);
	if (!versions.length) throw new Error('No G2 schedule stored yet');
	return (ms) => (versions.filter((v) => v.at <= ms).at(-1) ?? versions[0]).version;
}

/** Raw snapshots of `feed` whose header time is in `[from, to)` */
async function walIn(store: Store, feed: 'trips' | 'alerts', from: number, to: number): Promise<Obj[]> {
	const objs: Obj[] = [];
	for (let day = Date.parse(dateStr(from)); day < to; day += 24 * HOUR_MS) objs.push(...(await store.list(`wal/${feed}/${dateStr(day)}/`)));
	const [lo, hi] = [walFrom(feed, from), walFrom(feed, to)];
	return objs.filter((o) => o.key >= lo && o.key < hi);
}

export interface Built {
	tables: Partial<Record<TableName, Uint8Array>>;
	rows: Partial<Record<TableName, number>>;
	inputs: { trips: number; tripBytes: number; alerts: number };
}

export async function buildHour(store: Store, hour: number, versionAt: (ms: number) => string): Promise<Built> {
	const trips = new TripTables();
	const tripObjs = await walIn(store, 'trips', hour, hour + HOUR_MS);
	let tripBytes = 0;
	for await (const [, buf] of fetchAll(store, tripObjs.map((o) => o.key))) {
		tripBytes += buf.length;
		const ts = parseHeader(buf).timestamp;
		trips.add(ts, readTripUpdates(buf), versionAt(ts * 1000));
	}

	// The alerts feed's header time can be an hour or more stale, so its snapshots are placed by when they were polled.
	// The last one polled before the hour says what was in effect when it began.
	const alertObjs = (await walIn(store, 'alerts', hour - 24 * HOUR_MS, hour + 2 * HOUR_MS)).sort((a, b) => a.uploaded - b.uploaded);
	const lead = alertObjs.filter((o) => o.uploaded < hour).at(-1);
	const inHour = alertObjs.filter((o) => o.uploaded >= hour && o.uploaded < hour + HOUR_MS);
	const wanted = [...(lead ? [lead] : []), ...inHour];
	const snapshots: AlertSnapshot[] = [];
	const bufs = new Map<string, Uint8Array>();
	for await (const [key, buf] of fetchAll(store, wanted.map((o) => o.key))) bufs.set(key, buf);
	for (const o of wanted) snapshots.push({ polledAt: Math.floor(o.uploaded / 1000), alerts: [...readAlerts(bufs.get(o.key)!)] });

	const t = trips.tables();
	const all: Record<TableName, Table> = { ...t, alerts: alertsTable(snapshots, hour / 1000, (hour + HOUR_MS) / 1000) };
	const meta = { hour: new Date(hour).toISOString(), trip_snapshots: `${tripObjs.length}`, alert_snapshots: `${wanted.length}` };
	const built: Built = { tables: {}, rows: {}, inputs: { trips: tripObjs.length, tripBytes, alerts: wanted.length } };
	for (const [name, table] of Object.entries(all) as [TableName, Table][]) {
		built.tables[name] = toParquet(table, meta);
		built.rows[name] = table.rows;
	}
	return built;
}
