/**
 * Builds the statewide schedule products (`../lib/schedule.ts`) whenever a new bus or rail schedule version is stored
 * (`../monitor/static.ts` checks hourly at :07): rail stations and lines, station timetables, a bus map, and bus stops
 * with their routes, under `derived/schedule/v1/{bus}_{rail}_r{rev}/`, with `derived/schedule/v1/index.json` listing
 * every build. A new builder revision (`SCHEDULE_REV`) builds the latest schedules again, under a new id. The site
 * serves them at `/api/schedule`.
 *
 * A build streams the ~60 MB bus schedule: ~10 s of CPU and ~70 MB of memory.
 *
 * Each bus version also gets its shapes (`shapesKey`), for `../tracks` to draw buses along their routes: one version
 * a run, newest first, so the versions stored before shapes existed are done in the runs after.
 */
import type { ZipSource } from '../lib/gtfs';
import { parseShapesKey, scheduleId, SCHEDULE_INDEX, scheduleKey, SCHEDULE_PRODUCTS, SHAPES_PREFIX, shapesKey } from '../lib/keys';
import { build, type Built, latest, shapes, type Store, versions } from './build';

interface Env {
	BUCKET: R2Bucket;
}

async function r2Zip(bucket: R2Bucket, key: string): Promise<ZipSource> {
	const head = await bucket.head(key);
	if (!head) throw new Error(`No ${key}`);
	const get = async (offset: number, length: number) => {
		const obj = await bucket.get(key, { range: { offset, length } });
		if (!obj) throw new Error(`${key} vanished`);
		return obj;
	};
	return {
		size: head.size,
		read: async (offset, length) => new Uint8Array(await (await get(offset, length)).arrayBuffer()),
		stream: async (offset, length) => (await get(offset, length)).body,
	};
}

const r2Store = (bucket: R2Bucket): Store => ({
	async list(prefix) {
		const objs: { key: string; uploaded: number }[] = [];
		for (let cursor: string | undefined; ; ) {
			const page = await bucket.list({ prefix, cursor });
			objs.push(...page.objects.map((o) => ({ key: o.key, uploaded: o.uploaded.getTime() })));
			if (!page.truncated) return objs;
			cursor = page.cursor;
		}
	},
	zip: (key) => r2Zip(bucket, key),
});

export default {
	async scheduled(_event, { BUCKET }): Promise<void> {
		const store = r2Store(BUCKET);
		const have = new Set((await store.list(SHAPES_PREFIX)).map((o) => parseShapesKey(o.key)));
		const missing = (await versions(store, 'bus-g2')).filter((v) => !have.has(v.version)).pop();
		if (missing) {
			const t0 = Date.now();
			const json = new TextEncoder().encode(JSON.stringify(await shapes(store, missing)));
			const gz = await new Response(new Response(json).body!.pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
			await BUCKET.put(shapesKey(missing.version), gz, { httpMetadata: { contentType: 'application/json', contentEncoding: 'gzip' } });
			console.log(`${shapesKey(missing.version)}: ${(json.length / 1e6).toFixed(1)} MB, ${(gz.byteLength / 1e6).toFixed(1)} MB gzipped, in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
		}
		const [busV, railV] = await Promise.all([latest(store, 'bus-g2'), latest(store, 'rail-public')]);
		const index = ((await (await BUCKET.get(SCHEDULE_INDEX))?.json()) as Built[] | undefined) ?? [];
		const id = scheduleId(busV.version, railV.version);
		if (index.some((b) => b.id === id)) return;
		const t0 = Date.now();
		const b = await build(store, busV, railV);
		const bytes = {} as Built['bytes'];
		// `bus-stops` last, then the index: a build is listed only once all of it is written
		for (const name of SCHEDULE_PRODUCTS) {
			const json = `${JSON.stringify(b.products[name])}\n`;
			bytes[name] = json.length;
			await BUCKET.put(scheduleKey(b.id, name), json, { httpMetadata: { contentType: 'application/json' } });
		}
		const entry: Built = { id: b.id, bus: busV, rail: railV, days: b.days, built: new Date().toISOString(), bytes };
		await BUCKET.put(SCHEDULE_INDEX, `${JSON.stringify([entry, ...index.filter((e) => e.id !== b.id)], null, 1)}\n`, { httpMetadata: { contentType: 'application/json' } });
		console.log(`${b.id}: ${JSON.stringify(b.days)} in ${((Date.now() - t0) / 1000).toFixed(1)} s; ${JSON.stringify(b.counts)}`);
	},
} satisfies ExportedHandler<Env>;
