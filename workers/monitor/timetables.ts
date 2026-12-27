/**
 * When a ferry operator's new schedule version is stored, what changed for riders: each day both versions cover, from
 * today on, compared by what runs (`../lib/timetable.ts`). Written to `ferries/{agency}/changes/{version}.json` when
 * anything did, with a line per route per change for people.
 */
import { bytesSource, GtfsZip } from '../lib/gtfs';
import { ferryChangesKey, type Agency } from '../lib/keys';
import { describe, diffTimetables, readTimetable, type Timetable, type TimetableDiff } from '../lib/timetable';
import type { StaticState } from './static';

/** Today's date (`YYYY-MM-DD`) where the ferries run */
export const easternDate = (ms = Date.now()): string => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

export interface Changes extends TimetableDiff {
	/** From `today` on */
	since: string;
	lines: string[];
}

/** What this needs of an R2 bucket */
export interface Bucket {
	get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
	put(key: string, value: string, options: { httpMetadata: { contentType: string } }): Promise<unknown>;
}

async function read(bucket: Bucket, key: string, version: string, from: string): Promise<Timetable> {
	const obj = await bucket.get(key);
	if (!obj) throw new Error(`Schedule vanished: ${key}`);
	return readTimetable(await GtfsZip.open(bytesSource(new Uint8Array(await obj.arrayBuffer()))), version, from);
}

/** The changes from `prev` to `next` (a source's state before and after a check), or null if no new version was stored */
export async function scheduleChanges(
	bucket: Bucket,
	agency: Agency,
	prev: StaticState,
	next: StaticState,
	today = easternDate(),
): Promise<Changes | null> {
	if (!prev.key || !prev.version || !next.key || !next.version || prev.key === next.key) return null;
	const [a, b] = await Promise.all([read(bucket, prev.key, prev.version, today), read(bucket, next.key, next.version, today)]);
	const diff = diffTimetables(a, b, today);
	const changes: Changes = { ...diff, since: today, lines: describe(diff, a, b) };
	if (changes.lines.length) {
		await bucket.put(ferryChangesKey(agency, next.version), JSON.stringify(changes), { httpMetadata: { contentType: 'application/json' } });
	}
	return changes;
}
