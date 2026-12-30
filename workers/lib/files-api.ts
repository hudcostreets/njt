/**
 * The archive as the site serves it to anyone (`https://njt.hccs.dev/api/files`), for running builders locally
 * (`../tables/local.ts`, `../compact/local.ts`). Node only.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type Obj, type Store } from './wal';

const SITE = 'https://njt.hccs.dev/api/files';

/** Files are cached under `cache`, by key. Cloudflare turns away clients that don't name themselves (`userAgent`). */
export function filesApiStore(cache: string, userAgent: string): Store {
	const headers = { 'user-agent': userAgent };
	return {
		// The files API lists by prefix only; callers keep the range they asked for
		async list(prefix) {
			const objs: Obj[] = [];
			for (let cursor: string | undefined; ; ) {
				const url = `${SITE}/list?prefix=${encodeURIComponent(prefix)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
				const res = await fetch(url, { headers });
				if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
				const page = (await res.json()) as { entries: { key: string; lastModified: string; isDir: boolean }[]; cursor?: string };
				objs.push(...page.entries.filter((e) => !e.isDir).map((e) => ({ key: e.key, uploaded: Date.parse(e.lastModified) })));
				if (!(cursor = page.cursor)) return objs;
			}
		},
		async get(key) {
			const path = join(cache, key);
			if (existsSync(path)) return new Uint8Array(readFileSync(path));
			const res = await fetch(`${SITE}/get?path=${encodeURIComponent(key)}`, { headers });
			if (!res.ok) throw new Error(`${key}: HTTP ${res.status}`);
			const buf = new Uint8Array(await res.arrayBuffer());
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, buf);
			return buf;
		},
	};
}
