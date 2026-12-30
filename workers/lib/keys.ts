/** R2 key layout (bucket `njt`). All times are UTC. See `specs/gtfs-archive.md`. */

export type Feed = 'vehicles' | 'trips' | 'alerts';
export const FEEDS: Feed[] = ['vehicles', 'trips', 'alerts'];

const iso = (ms: number): string => new Date(ms).toISOString();

/** `YYYY-MM-DD` */
export const dateStr = (ms: number): string => iso(ms).slice(0, 10);

/** `YYYY-MM-DD/HH-MM` */
export const minuteStr = (ms: number): string => `${dateStr(ms)}/${iso(ms).slice(11, 16).replace(':', '-')}`;

/** Inverse of `minuteStr`, for any key ending in `YYYY-MM-DD/HH-MM.<ext>` */
export function parseMinute(key: string): number {
	const m = key.match(/(\d{4}-\d{2}-\d{2})\/(\d{2})-(\d{2})\.\w+$/);
	if (!m) throw new Error(`Not a minute key: ${key}`);
	return Date.parse(`${m[1]}T${m[2]}:${m[3]}:00Z`);
}

/** NJT's raw snapshots. Other agencies' sit under their own folders (`ferryWal`). */
export const WAL = 'wal/';

/** Raw snapshot: named by the feed's own header timestamp, plus a content hash so that two
 *  different payloads stamped with the same second can't overwrite each other. */
export const walKey = (feed: Feed, headerTs: number, sha256: string, wal = WAL): string =>
	`${wal}${feed}/${dateStr(headerTs * 1000)}/${iso(headerTs * 1000).slice(11, 19).replaceAll(':', '')}Z-${sha256.slice(0, 8)}.pb`;

/** Where a feed's snapshots from `ms` on start, in key order */
export const walFrom = (feed: Feed, ms: number, wal = WAL): string => `${wal}${feed}/${dateStr(ms)}/${iso(ms).slice(11, 19).replaceAll(':', '')}Z`;

/** What every key of the UTC hour `ms` is in starts with: its snapshots' and its bundle's (`bundleKey`) */
export const walHourPrefix = (feed: Feed, ms: number, wal = WAL): string => `${wal}${feed}/${dateStr(ms)}/${iso(ms).slice(11, 13)}`;

/**
 * An hour of a feed's snapshots, once it's old enough (`../compact`), in one file: a tar of them, compressed with zstd
 * (`bundle.ts`). It sits in the same folder as the snapshots it replaced, just before where its hour's would be.
 */
export const bundleKey = (feed: Feed, ms: number, wal = WAL): string => `${walHourPrefix(feed, ms, wal)}.tar.zst`;

/** The UTC hour (epoch ms) of a snapshot's or bundle's key, and which it is */
export function parseWalKey(key: string): { hour: number; bundle: boolean } {
	const m = key.match(/\/(\d{4}-\d{2}-\d{2})\/(\d{2})(?:\d{4}Z-[0-9a-f]{8}\.pb|(\.tar\.zst))$/);
	if (!m) throw new Error(`Not a snapshot or bundle key: ${key}`);
	return { hour: Date.parse(`${m[1]}T${m[2]}:00:00Z`), bundle: m[3] !== undefined };
}

/**
 * Ferry operators (`ferries.ts`), archived under `ferries/{agency}/`: their feeds (`wal/`, by `../ferries`) and
 * schedules (`static/`, by `../monitor`). The site's files API doesn't serve this folder: their terms don't clearly
 * allow passing the raw data on.
 */
export type Agency = 'nyww' | 'nycferry';
export const FERRIES = 'ferries/';
export const ferryWal = (agency: Agency): string => `${FERRIES}${agency}/wal/`;
export const ferryStatic = (agency: Agency): string => `${FERRIES}${agency}/static`;
export const ferryTickKey = (ms: number): string => `${FERRIES}ticks/${minuteStr(ms)}.json`;
/** What changed for riders in a new schedule version, when anything did (`../monitor/timetables.ts`) */
export const ferryChangesKey = (agency: Agency, version: string): string => `${FERRIES}${agency}/changes/${version}.json`;

export const TRACKS_PREFIX = 'derived/tracks/v1/';
/** One UTC hour of bus movement (`tracks.ts`) */
export const tracksKey = (ms: number): string => `${TRACKS_PREFIX}${dateStr(ms)}/${iso(ms).slice(11, 13)}.bin.gz`;
/** Inverse of `tracksKey` */
export function parseTracksKey(key: string): number {
	const m = key.match(/(\d{4}-\d{2}-\d{2})\/(\d{2})\.bin\.gz$/);
	if (!m) throw new Error(`Not a tracks key: ${key}`);
	return Date.parse(`${m[1]}T${m[2]}:00:00Z`);
}

/** Bus routes' shapes (`shapes.ts`), one gzipped JSON file per G2 bus schedule version */
export const SHAPES_PREFIX = 'derived/shapes/v1/';
export const shapesKey = (version: string): string => `${SHAPES_PREFIX}${version}.json.gz`;
/** Inverse of `shapesKey`: the version */
export function parseShapesKey(key: string): string {
	const m = key.match(/([^/]+)\.json\.gz$/);
	if (!m || !key.startsWith(SHAPES_PREFIX)) throw new Error(`Not a shapes key: ${key}`);
	return m[1];
}

/** Compact tables (`tables.ts`), one parquet file per table per UTC hour */
export type TableName = 'trips' | 'stop_times' | 'predictions' | 'alerts';
export const TABLES: TableName[] = ['trips', 'stop_times', 'predictions', 'alerts'];
export const TABLES_VERSION = 'v1';
export const tablePrefix = (table: TableName): string => `derived/${table}/${TABLES_VERSION}/`;
export const tableKey = (table: TableName, ms: number): string => `${tablePrefix(table)}${dateStr(ms)}/${iso(ms).slice(11, 13)}.parquet`;
/** Inverse of `tableKey`: the hour, epoch ms */
export function parseTableKey(key: string): number {
	const m = key.match(/(\d{4}-\d{2}-\d{2})\/(\d{2})\.parquet$/);
	if (!m) throw new Error(`Not a table key: ${key}`);
	return Date.parse(`${m[1]}T${m[2]}:00:00Z`);
}

/** Statewide schedule products (`schedule.ts`), one folder per pair of bus and rail schedule versions */
export type ScheduleProduct = 'rail-stations' | 'rail-times' | 'bus-map' | 'bus-stops';
/** `bus-stops` last: it's written last, so its presence means a build is done */
export const SCHEDULE_PRODUCTS: ScheduleProduct[] = ['rail-stations', 'rail-times', 'bus-map', 'bus-stops'];
export const SCHEDULE_PREFIX = 'derived/schedule/v1/';
/** Every build, newest first */
export const SCHEDULE_INDEX = `${SCHEDULE_PREFIX}index.json`;
/**
 * Revision of what the builder makes of a pair of schedules. Bump it with any change to the products (a field added, a
 * fix), so the latest schedules get a new build id and an id always names the same files: they're served as unchanging,
 * and other sites keep them. 2: rail lines' `trips`. Builds before revisions have no suffix.
 */
export const SCHEDULE_REV = 2;
/** A build's id: its bus and rail schedule versions, and the builder's revision */
export const scheduleId = (bus: string, rail: string): string => `${bus}_${rail}_r${SCHEDULE_REV}`;
export const scheduleKey = (id: string, product: ScheduleProduct): string => `${SCHEDULE_PREFIX}${id}/${product}.json`;

export const heartbeatKey = (ms: number): string => `heartbeat/${minuteStr(ms)}.txt`;
export const tickKey = (ms: number): string => `ticks/${minuteStr(ms)}.json`;
/** A schedule version. `dir` defaults to `static/{source}`. */
export const staticKey = (source: string, version: string, dir = `static/${source}`): string => `${dir}/${version}.zip`;
export const staticStateKey = (source: string): string => `state/static/${source}.json`;
export const historyKey = (date: string): string => `history/${date}.json`;
export const HEALTH_KEY = 'state/health.json';
export const ALERTS_KEY = 'state/alerts.json';
