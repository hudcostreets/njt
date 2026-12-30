/**
 * Bundles hours of a feed locally, from the public archive (`https://njt.hccs.dev/api/files`), as the compactor would
 * (`index.ts`), to measure it: size, time and CPU. Reads nothing but the public files, and writes nothing to R2.
 *
 *   pnpm compact:local trips 2026-12-29T16 [2026-12-29T22]   # one hour, or a range of hours (inclusive)
 *
 * Snapshots are cached under `../tmp/archive/`, and bundles written under `../tmp/bundles/`, with the same keys as in
 * R2. The files API doesn't give snapshots' metadata, so `header_ts` is read from each, and `polled_at` stands in as
 * when it was written.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BundleWriter, bundleMembers, differences } from '../lib/bundle';
import { filesApiStore } from '../lib/files-api';
import { parseHeader } from '../lib/gtfsrt';
import { bundleKey, dateStr, type Feed, FEEDS, parseWalKey } from '../lib/keys';

const HOUR_MS = 3_600_000;
// Run from `workers/` (as `pnpm compact:local` does)
const ROOT = join(process.cwd(), '..', 'tmp');
const store = filesApiStore(join(ROOT, 'archive'), 'njt-compact-local/1');

const hourOf = (s: string): number => Date.parse(`${s}:00:00Z`);
const [feed, first, last = first] = process.argv.slice(2) as [Feed, string, string?];
if (!FEEDS.includes(feed) || !first) throw new Error(`Usage: pnpm compact:local <${FEEDS.join('|')}> <YYYY-MM-DDTHH> [<YYYY-MM-DDTHH>]`);
const cpuS = (u: { user: number; system: number }) => (u.user + u.system) / 1e6;
let peak = 0;
const sample = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 10);
for (let hour = hourOf(first); hour <= hourOf(last!); hour += HOUR_MS) {
	const objs = (await store.list(`wal/${feed}/${dateStr(hour)}/`)).filter((o) => {
		const { hour: h, bundle } = parseWalKey(o.key);
		return h === hour && !bundle;
	});
	const snapshots = [];
	for (const o of objs) snapshots.push({ ...o, data: await store.get(o.key) });
	const base = process.memoryUsage().rss;
	peak = base;
	const [t0, c0] = [performance.now(), process.cpuUsage()];
	const writer = new BundleWriter();
	let bytes = 0;
	for (const { key, uploaded, data } of snapshots) {
		bytes += data.length;
		const customMetadata = { polled_at: (uploaded / 1000).toFixed(3), header_ts: `${parseHeader(data).timestamp}` };
		await writer.add({ key, data, uploaded, customMetadata, contentType: 'application/x-protobuf' });
	}
	const bundle = await writer.finish();
	const [t1, c1] = [performance.now(), process.cpuUsage(c0)];
	const path = join(ROOT, 'bundles', bundleKey(feed, hour));
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, bundle);
	const c2 = process.cpuUsage();
	const problems = differences(writer.members, await bundleMembers([new Uint8Array(readFileSync(path))]));
	const [t3, c3] = [performance.now(), process.cpuUsage(c2)];
	if (problems.length) throw new Error(`${path}: ${problems.join('; ')}`);
	console.log([
		`${feed} ${new Date(hour).toISOString().slice(0, 13)}: ${snapshots.length} snapshots, ${(bytes / 1e6).toFixed(1)} MB → ${(bundle.length / 1e6).toFixed(2)} MB (${(bytes / bundle.length).toFixed(1)}x)`,
		`bundled in ${((t1 - t0) / 1000).toFixed(1)} s (CPU ${cpuS(c1).toFixed(1)} s, RSS +${((peak - base) / 1e6).toFixed(0)} MB)`,
		`read back and checked in ${((t3 - t1) / 1000).toFixed(1)} s (CPU ${cpuS(c3).toFixed(1)} s)`,
		path,
	].join('; '));
}
clearInterval(sample);
