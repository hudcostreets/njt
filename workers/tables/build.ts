/**
 * Builds one UTC hour of compact tables (`../lib/tables.ts`) from the raw archive, whether its snapshots are still
 * single or bundled (`../lib/wal.ts`). Storage is passed in, so the same code runs in the Worker (`index.ts`, on R2) and
 * locally (`local.ts`, over the site's public file API).
 */
import { parseHeader, readAlerts, readTripUpdates } from '../lib/gtfsrt';
import { type TableName } from '../lib/keys';
import { toParquet } from '../lib/parquet';
import { type AlertSnapshot, alertsTable, type Table, TripTables } from '../lib/tables';
import { type Store, walGet, walList, walRead } from '../lib/wal';

export const HOUR_MS = 3_600_000;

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

export interface Built {
	tables: Partial<Record<TableName, Uint8Array>>;
	rows: Partial<Record<TableName, number>>;
	inputs: { trips: number; tripBytes: number; alerts: number };
}

export async function buildHour(store: Store, hour: number, versionAt: (ms: number) => string): Promise<Built> {
	const trips = new TripTables();
	let [tripCount, tripBytes] = [0, 0];
	for await (const { data } of walRead(store, 'trips', hour, hour + HOUR_MS)) {
		tripCount++;
		tripBytes += data.length;
		const ts = parseHeader(data).timestamp;
		trips.add(ts, readTripUpdates(data), versionAt(ts * 1000));
	}

	// The alerts feed's header time can be an hour or more stale, so its snapshots are placed by when they were polled.
	// The last one polled before the hour says what was in effect when it began.
	const alertObjs = (await walList(store, 'alerts', hour - 24 * HOUR_MS, hour + 2 * HOUR_MS)).sort((a, b) => a.uploaded - b.uploaded);
	const lead = alertObjs.filter((o) => o.uploaded < hour).at(-1);
	const inHour = alertObjs.filter((o) => o.uploaded >= hour && o.uploaded < hour + HOUR_MS);
	const snapshots: AlertSnapshot[] = [];
	for await (const { uploaded, data } of walGet(store, [...(lead ? [lead] : []), ...inHour])) {
		snapshots.push({ polledAt: Math.floor(uploaded / 1000), alerts: [...readAlerts(data)] });
	}

	const t = trips.tables();
	const all: Record<TableName, Table> = { ...t, alerts: alertsTable(snapshots, hour / 1000, (hour + HOUR_MS) / 1000) };
	const meta = { hour: new Date(hour).toISOString(), trip_snapshots: `${tripCount}`, alert_snapshots: `${snapshots.length}` };
	const built: Built = { tables: {}, rows: {}, inputs: { trips: tripCount, tripBytes, alerts: snapshots.length } };
	for (const [name, table] of Object.entries(all) as [TableName, Table][]) {
		built.tables[name] = toParquet(table, meta);
		built.rows[name] = table.rows;
	}
	return built;
}
