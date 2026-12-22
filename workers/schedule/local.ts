/**
 * Builds the schedule products locally from the public archive (`https://njt.hccs.dev/api/files`), for testing:
 *
 *   pnpm schedule:local                # the latest bus and rail versions, on the days `serviceDays` picks
 *   pnpm schedule:local 2027-01-12     # that weekday, and the Saturday and Sunday after it
 *
 * Zips are cached under `../tmp/archive/`, and products written under `../tmp/derived/`, with the same keys as in R2.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { addDays, bytesSource, dow } from '../lib/gtfs';
import { scheduleKey, SCHEDULE_PRODUCTS } from '../lib/keys';
import { build, latest, type Store } from './build';

const SITE = 'https://njt.hccs.dev/api/files';
// Cloudflare turns away clients that don't name themselves
const HEADERS = { 'user-agent': 'njt-schedule-local/1' };
// Run from `workers/` (as `pnpm schedule:local` does)
const ROOT = join(process.cwd(), '..', 'tmp');

const store: Store = {
	async list(prefix) {
		const url = `${SITE}/list?prefix=${encodeURIComponent(prefix)}`;
		const res = await fetch(url, { headers: HEADERS });
		if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
		const page = (await res.json()) as { entries: { key: string; lastModified: string; isDir: boolean }[]; cursor?: string };
		if (page.cursor) throw new Error(`${prefix}: more than one page of versions`);
		return page.entries.filter((e) => !e.isDir).map((e) => ({ key: e.key, uploaded: Date.parse(e.lastModified) }));
	},
	async zip(key) {
		const path = join(ROOT, 'archive', key);
		if (!existsSync(path)) {
			const res = await fetch(`${SITE}/get?path=${encodeURIComponent(key)}`, { headers: HEADERS });
			if (!res.ok) throw new Error(`${key}: HTTP ${res.status}`);
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, new Uint8Array(await res.arrayBuffer()));
		}
		return bytesSource(new Uint8Array(readFileSync(path)));
	},
};

const [weekday] = process.argv.slice(2);
let days;
if (weekday) {
	if (![2, 3, 4].includes(dow(weekday))) throw new Error(`${weekday} isn't a Tuesday, Wednesday or Thursday`);
	const saturday = addDays(weekday, 6 - dow(weekday));
	days = { weekday, saturday, sunday: addDays(saturday, 1) };
}
const [busV, railV] = await Promise.all([latest(store, 'bus-g2'), latest(store, 'rail-public')]);
const t0 = performance.now();
const cpu0 = process.cpuUsage();
// A Worker has 128 MB in all; sample the heap to see how close a build comes
let peak = 0;
const sampler = setInterval(() => (peak = Math.max(peak, process.memoryUsage().heapUsed)), 50);
const b = await build(store, busV, railV, days);
clearInterval(sampler);
const cpu = process.cpuUsage(cpu0);
console.log(`${b.id}: ${JSON.stringify(b.days)} in ${((performance.now() - t0) / 1000).toFixed(1)} s (CPU ${((cpu.user + cpu.system) / 1e6).toFixed(1)} s), peak heap ${(peak / 1e6).toFixed(0)} MB`);
for (const name of SCHEDULE_PRODUCTS) {
	const path = join(ROOT, scheduleKey(b.id, name));
	mkdirSync(dirname(path), { recursive: true });
	const json = `${JSON.stringify(b.products[name])}\n`;
	writeFileSync(path, json);
	console.log(`  ${name}: ${b.counts[name]}, ${(json.length / 1e3).toFixed(0)} KB → ${path}`);
}
