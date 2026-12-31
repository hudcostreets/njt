/**
 * The site's Worker (Workers + static assets): serves the app from `env.ASSETS`, rewriting each page's title and
 * link-preview tags for its URL. Also:
 * - `/assets/*`: the build's hashed files, or a 404 nothing caches (`serveAsset`)
 * - `/api/files/*`: `@rdub/file-tree` list/get over the R2 bucket `njt`, plus `data/` (`/data/*`), behind `/files/*`
 * - `/api/health`: the latest health check, hourly history and schedule versions, behind `/health`
 * - `/api/tracks`, `/api/tracks/{date}/{hour}`: bus movement, behind `/replay`
 * - `/api/live`: the last few minutes of bus movement, from the newest raw snapshots, behind the home page's live map
 * - `/api/schedule`, `/api/schedule/{build|latest}/{product}.json`: statewide schedule products, for other sites
 * - `/og/index.png?t=&s=`, `/og/health.png`: link-preview cards (`og.ts`)
 *
 * Any site may read the `/api/` responses, and `/data/*` (`_headers`).
 *
 * `run_worker_first` (`wrangler.jsonc`) sends only those paths and the pages here; other static files skip it.
 * Read-only: everything in the bucket is written by `../../workers`.
 */
import { type Entry, NotFoundError, type Store } from '@rdub/file-tree'
import { createHandlers } from '@rdub/file-tree/server'
import { R2Store } from '@rdub/file-tree/stores/r2'
import { PERIODS, type Period } from '../src/lib/corridors'
import type { DayHistory, Health, HealthPayload } from '../src/lib/health'
import { pageOf } from '../src/lib/pages'
import { pageSection, SECTION_KEY } from '../src/lib/sections'
import type { TracksIndex } from '../src/lib/replay'
import { DATA_FILES, DATA_INDEX, type DataFile } from '../src/lib/dataFiles'
import { FEEDS, minuteStr, parseTracksKey, SCHEDULE_INDEX, scheduleKey, SCHEDULE_PRODUCTS, type ScheduleProduct, TRACKS_PREFIX, tracksKey, walFrom } from '../../workers/lib/keys'
import { type Fix, parseHeader, readVehicles } from '../../workers/lib/gtfsrt'
import { shapesFor, type ShapesStore } from '../../workers/lib/shapes'
import { encodeTracks, LEAD_S, TrackBuilder } from '../../workers/lib/tracks'
import type { Built } from '../../workers/schedule/build'
import type { Tick } from '../../workers/lib/tick'
import { healthCard, mapCard, mapTitles, png, type MapView } from './og'

interface Env {
  ASSETS: Fetcher
  BUCKET: R2Bucket
  CF_VERSION_METADATA: WorkerVersionMetadata
}

const FILES_API = '/api/files'
/** What `/files` shows from the bucket. `state/` (the Workers' scratch) isn't listed. */
const FILES_PREFIXES = ['wal/', 'static/', 'derived/', 'ticks/', 'heartbeat/', 'history/']
/** `/files`' folder of the files at `/data/*` */
const DATA_DIR = 'data/'
const SITE_TITLE = 'NJT data'
const HISTORY_DAYS = 14
const ANY_SITE = { 'access-control-allow-origin': '*' }
const REPLAY_DAYS = 31

interface OgMeta {
  title: string
  description: string
  url: string
  image: string
  /** `og:image:type`, if not `image/png` */
  imageType?: string
  imageAlt: string
  /** Keep search engines out (`/brt`, a draft) */
  noindex?: boolean
}

/** The map page's own params (`MapPage.tsx`): `t` time of day, `s` only buses that stop */
export function mapView(params: URLSearchParams): MapView {
  const t = params.get('t')
  return { period: PERIODS.includes(t as Period) ? t as Period : 'am', stopping: params.has('s') }
}

/** Only non-default params, in a fixed order, plus the deployed version so that a deploy gets fresh images */
function mapImage(origin: string, { period, stopping }: MapView, version: string): string {
  const q = new URLSearchParams()
  if (period !== 'am') q.set('t', period)
  if (stopping) q.set('s', '')
  q.set('v', version)
  return `${origin}/og/index.png?${q}`
}

export function ogMeta(url: URL, version: string): OgMeta {
  const page = pageOf(url.pathname)
  const section = pageSection(page, url.searchParams.get(SECTION_KEY))
  const link = `${url.origin}${url.pathname}${url.search}`
  if (page === 'health') return {
    title: `${section?.title ?? 'Archive health'} — ${SITE_TITLE}`,
    description: 'Is the archive of NJ TRANSIT bus data keeping up? Feed status, minutes captured hour by hour, and every schedule version saved.',
    url: link,
    image: `${url.origin}/og/health.png?v=${version}`,
    imageAlt: 'Share of minutes captured by the NJ TRANSIT bus data archive',
  }
  if (page === 'routes') return {
    title: `${section?.title ?? 'Every bus route, one line each'} — ${SITE_TITLE}`,
    description: "Hudson County's NJ TRANSIT bus routes, each its own line, side by side where they share a street, as on a subway map.",
    url: link,
    image: mapImage(url.origin, mapView(new URLSearchParams()), version),
    imageAlt: 'Map of bus frequency in Hudson County',
  }
  if (page === 'replay') return {
    title: `${section?.title ?? 'Bus replay'} — ${SITE_TITLE}`,
    description: 'Every NJ TRANSIT bus, replayed from the positions it reported, colored by its speed, kind of service or route.',
    url: link,
    // A still of the replay itself (`public/og-replay.jpg`): `tk-movie-render -w 1200 -h 630 -s 1.25 -g -c chrome
    // 'https://njt.hccs.dev/replay?mv&clip=261230T1330-261230T1331&mlen=1&cfps=2&ll=40.7650-74.0100+13.1' <dir>`, its last
    // frame as JPEG
    image: `${url.origin}/og-replay.jpg?v=${version}`,
    imageType: 'image/jpeg',
    imageAlt: 'Replay of NJ TRANSIT buses at 1:30 PM on Wednesday, December 30, 2026: dozens crawling under 6 mph on the approach to the Lincoln Tunnel',
  }
  if (page === 'brt') return {
    title: `DRAFT: BRT lines for discussion — ${SITE_TITLE}`,
    description: 'A draft for discussion, not a proposal: candidate bus rapid transit lines for Hudson County, drawn over today’s bus service and Jersey City’s riders.',
    url: link,
    image: mapImage(url.origin, mapView(new URLSearchParams()), version),
    imageAlt: 'Map of bus frequency in Hudson County',
    noindex: true,
  }
  const view = mapView(url.searchParams)
  const { title, subtitle } = mapTitles(view)
  const image = { image: mapImage(url.origin, view, version), imageAlt: `${title}. ${subtitle}` }
  if (page === 'files') {
    const path = decodeURIComponent(url.pathname.replace(/^\/files\/?/, '')).replace(/\/+$/, '')
    return {
      title: path ? `${path} — ${SITE_TITLE}` : `Files — ${SITE_TITLE}`,
      description: 'Every bus position, trip update, service alert and schedule NJ TRANSIT has published since December 19, 2026, as received, and the cleaned ridership and frequency data this site shows.',
      url: link,
      ...image,
    }
  }
  if (page === 'data') return {
    title: `${section?.title ?? 'Where to find the data'} — ${SITE_TITLE}`,
    description: 'NJ TRANSIT and PATH ridership and service data, cleaned and ready to use: what this site keeps, what others have published, and what is still only on paper.',
    url: link,
    ...image,
  }
  return {
    title: section && section.id !== 'map' ? `${section.title} — ${SITE_TITLE}` : `${title} — ${SITE_TITLE}`,
    description: section?.id === 'live'
      ? 'Every NJ TRANSIT bus on the road, statewide, where it reported being about a minute ago, colored by how fast it was moving.'
      : `${subtitle}. Every NJ TRANSIT route on each street combined, from the published schedule.`,
    url: link,
    ...image,
  }
}

/** When each feed was last fetched, from the newest of the last few minutes' records */
async function lastFetched(bucket: R2Bucket, now = Date.now()): Promise<HealthPayload['fetched']> {
  const { objects } = await bucket.list({ prefix: 'ticks/', startAfter: `ticks/${minuteStr(now - 10 * 60_000)}` })
  const tick = objects.length ? await (await bucket.get(objects[objects.length - 1].key))!.json<Tick>() : null
  return Object.fromEntries(FEEDS.flatMap(f => {
    const ok = (tick?.samples[f] ?? []).filter(s => s.outcome !== 'error')
    return ok.length ? [[f, Math.max(...ok.map(s => s.polled_at))]] : []
  }))
}

async function healthPayload(bucket: R2Bucket): Promise<HealthPayload> {
  const json = async <T>(key: string): Promise<T | null> => (await bucket.get(key))?.json<T>() ?? null
  const [health, alerts, fetched, days, files] = await Promise.all([
    json<Health>('state/health.json'),
    json<{ firing: Record<string, unknown> }>('state/alerts.json'),
    lastFetched(bucket),
    bucket.list({ prefix: 'history/' }),
    bucket.list({ prefix: 'static/' }),
  ])
  // Either outgrowing one page (1000 keys) would silently drop the newest
  if (days.truncated || files.truncated) throw new Error('Listing needs paging')
  const history = await Promise.all(days.objects.slice(-HISTORY_DAYS).map(async ({ key }) => (await json<DayHistory>(key))!))
  return {
    health,
    fetched,
    firing: Object.keys(alerts?.firing ?? {}),
    history,
    schedules: files.objects.map(({ key, size, uploaded }) => {
      const [, source, file] = key.split('/')
      return { source, version: file.replace(/\.zip$/, ''), key, bytes: size, stored_at: uploaded.getTime() / 1000 }
    }),
  }
}

async function tracksIndex(bucket: R2Bucket, now = Date.now()): Promise<TracksIndex> {
  const hours: TracksIndex['hours'] = []
  for (let cursor: string | undefined; ;) {
    const page = await bucket.list({ prefix: TRACKS_PREFIX, startAfter: tracksKey(now - REPLAY_DAYS * 86_400_000), include: ['customMetadata'], cursor })
    hours.push(...page.objects.map(({ key, customMetadata }) => ({
      start: parseTracksKey(key) / 1000,
      buses: JSON.parse(customMetadata!.buses) as (number | null)[],
      ...customMetadata!.until ? { until: Number(customMetadata!.until) } : {},
      ...customMetadata!.rev ? { rev: Number(customMetadata!.rev) } : {},
    })))
    if (!page.truncated) return { hours }
    cursor = page.cursor
  }
}

/** Already gzipped in R2, so passed through as is. An hour so far (`until`) is rebuilt every five minutes. */
async function tracksFile(bucket: R2Bucket, key: string): Promise<Response> {
  const file = await bucket.get(key)
  if (!file) return new Response('Not found\n', { status: 404 })
  const growing = file.customMetadata?.until !== undefined
  return new Response(file.body, {
    headers: { 'content-type': 'application/octet-stream', 'content-encoding': 'gzip', 'cache-control': `public, max-age=${growing ? 60 : 86400}`, etag: file.httpEtag, ...ANY_SITE },
    encodeBody: 'manual',
  })
}

/** Seconds of the recent past `/api/live` holds: enough for trails, and for speeds averaged over a minute and a half */
const LIVE_S = 300
const WAL_VEHICLES = 'wal/vehicles/'

/** Enough of R2 for `liveTracks` */
export interface Snapshots {
  list(options: { prefix: string, startAfter: string }): Promise<{ objects: { key: string }[] }>
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>
}

/** How long an isolate keeps its listing of schedule versions and their shapes: a new version comes about weekly */
const SHAPES_LISTING_MS = 5 * 60_000
const shapesListings = new Map<string, { at: number, objects: { key: string, uploaded: number }[] }>()

/** Route shapes for `liveTracks`, from R2 (`njt-schedule`'s shapes products), with listings kept `SHAPES_LISTING_MS` */
export function shapesStore(bucket: R2Bucket, clock = Date.now): ShapesStore {
  return {
    async list(prefix) {
      const kept = shapesListings.get(prefix)
      if (kept && clock() - kept.at < SHAPES_LISTING_MS) return kept.objects
      const objects: { key: string, uploaded: number }[] = []
      let cursor: string | undefined
      do {
        const page = await bucket.list({ prefix, cursor })
        objects.push(...page.objects.map(o => ({ key: o.key, uploaded: o.uploaded.getTime() })))
        cursor = page.truncated ? page.cursor : undefined
      } while (cursor)
      shapesListings.set(prefix, { at: clock(), objects })
      return objects
    },
    async get(key) {
      const obj = await bucket.get(key)
      return obj && new Uint8Array(await obj.arrayBuffer())
    },
  }
}

/** Snapshots already read, kept between requests that reach the same isolate, so that each reads only the newest */
const decoded = new Map<string, { ts: number, fixes: Fix[] }>()

/** The last `LIVE_S` seconds of bus movement, as a tracks file (`../../workers/lib/tracks.ts`), from the newest raw
 *  snapshots (`wal/vehicles/`, about four a minute); with `shapes`, each bus follows its trip's route between reports */
export async function liveTracks(bucket: Snapshots, now = Date.now(), shapes?: ShapesStore): Promise<Uint8Array> {
  const from = Math.floor(now / 1000) - LIVE_S
  // Some 20 keys, so one page
  const { objects } = await bucket.list({ prefix: WAL_VEHICLES, startAfter: walFrom('vehicles', from * 1000) })
  const keys = objects.map(o => o.key)
  const wanted = new Set(keys)
  for (const key of decoded.keys()) if (!wanted.has(key)) decoded.delete(key)
  const missing = keys.filter(key => !decoded.has(key))
  const read = async () => {
    // In batches: a Worker may only have 6 requests open at once
    for (let i = 0; i < missing.length; i += 6) {
      await Promise.all(missing.slice(i, i + 6).map(async key => {
        const obj = await bucket.get(key)
        if (!obj) throw new Error(`Snapshot vanished: ${key}`)
        const buf = new Uint8Array(await obj.arrayBuffer())
        decoded.set(key, { ts: parseHeader(buf).timestamp, fixes: [...readVehicles(buf)] })
      }))
    }
  }
  const [found] = await Promise.all([shapes ? shapesFor(shapes, now) : null, read()])
  // It keeps reports from `LEAD_S` before the "hour" it's given
  const builder = new TrackBuilder(from + LEAD_S, found?.shapes)
  for (const key of keys) {
    const { ts, fixes } = decoded.get(key)!
    builder.add(ts, fixes)
  }
  return encodeTracks(builder.tracks(), from)
}

/** The runtime gzips it on the way out, a miss or a hit (`forCache`, `fromCache`) */
const gzipped = (data: Uint8Array, headers: Record<string, string>): Response =>
  new Response(data, { headers: { 'content-type': 'application/octet-stream', 'content-encoding': 'gzip', ...headers } })

/** Enough of `env.ASSETS` for `serveAsset` and `siteData` */
export interface Assets {
  fetch(input: string | Request): Promise<Response>
}

/** A hashed build file, or a 404 nothing caches. The asset server answers a missing file with `index.html` (the SPA
 *  fallback), and `_headers` marks every `/assets/*` response `immutable` for a year: a browser asking for a new chunk
 *  before a deploy reached its edge would keep HTML as that chunk. From hbt (`b443186`). */
export async function serveAsset(request: Request, assets: Assets): Promise<Response> {
  const response = await assets.fetch(request)
  if (!(response.headers.get('content-type') ?? '').includes('text/html')) return response
  return new Response('not found', { status: 404, headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' } })
}

/** The files at `/data/*` as a file-tree `Store`: those `/data/index.json` lists (`scripts/data.ts`), since the asset
 *  server can't list a directory. They're a few MB at most, so a range is cut from the whole file. */
export function siteData(assets: Assets, origin: string): Store {
  const index = async () => (await (await assets.fetch(`${origin}/data/${DATA_INDEX}`)).json()) as DataFile[]
  return {
    async list(prefix) {
      if (prefix !== '') return { entries: [] }
      return { entries: (await index()).map(({ name, size, updated }) => ({ key: name, size, lastModified: updated, isDir: false })) }
    },
    async get(path, range) {
      if (!(path in DATA_FILES)) throw new NotFoundError(`${DATA_DIR}${path}`)
      const response = await assets.fetch(`${origin}/data/${path}`)
      // The SPA fallback answers a file missing from the deploy
      if (!response.ok || (response.headers.get('content-type') ?? '').includes('text/html')) throw new NotFoundError(`${DATA_DIR}${path}`)
      const bytes = new Uint8Array(await response.arrayBuffer())
      return {
        bytes: range ? bytes.slice(range.offset, range.offset + range.length) : bytes,
        totalSize: bytes.length,
        contentType: response.headers.get('content-type') ?? undefined,
      }
    },
    capabilities: { range: true },
  }
}

/** `/files`: the bucket's archive, with `data` (`siteData`) as one more top-level folder, so the archive's paths stay
 *  as they are in the bucket */
export function filesStore(archive: Store, data: Store): Store {
  const inData = (path: string) => path === DATA_DIR.slice(0, -1) || path.startsWith(DATA_DIR)
  const byKey = (a: Entry, b: Entry) => a.key.localeCompare(b.key)
  return {
    async list(prefix, opts) {
      if (prefix === '') {
        const { entries } = await archive.list('', opts)
        return { entries: [...entries, { key: DATA_DIR, isDir: true }].sort(byKey) }
      }
      if (!inData(prefix)) return archive.list(prefix, opts)
      const { entries, cursor } = await data.list(prefix.slice(DATA_DIR.length), opts)
      return { entries: entries.map(e => ({ ...e, key: `${DATA_DIR}${e.key}` })), ...cursor && { cursor } }
    },
    get: (path, range) => inData(path) ? data.get(path.slice(DATA_DIR.length), range) : archive.get(path, range),
    capabilities: { range: true },
  }
}

const SCHEDULE_API = '/api/schedule'

/** Enough of R2 for `scheduleResponse` */
export interface Bucket {
  get(key: string): Promise<{ body: ReadableStream, httpEtag: string, json<T>(): Promise<T> } | null>
}

/**
 * `/api/schedule`: every build of the statewide schedule products (`../../workers/schedule`), newest first, with the
 * latest products' addresses. `/api/schedule/{id}/{product}.json`: one build's product; `latest` for the newest build.
 * Null for any other path.
 */
export async function scheduleResponse(bucket: Bucket, path: string): Promise<Response | null> {
  const builds = async () => await (await bucket.get(SCHEDULE_INDEX))?.json<Built[]>() ?? []
  if (path === SCHEDULE_API) {
    const all = await builds()
    return Response.json({
      about: 'Statewide products from NJ TRANSIT\'s schedules, rebuilt for each new version: https://github.com/hudcostreets/njt#using-the-data-elsewhere',
      latest: all[0]?.id ?? null,
      products: Object.fromEntries(SCHEDULE_PRODUCTS.map(p => [p, `${SCHEDULE_API}/latest/${p}.json`])),
      builds: all,
    }, { headers: { 'cache-control': 'public, max-age=300', ...ANY_SITE } })
  }
  const m = path.match(/^\/api\/schedule\/([^/]+)\/([a-z-]+)\.json$/)
  if (!m || !SCHEDULE_PRODUCTS.includes(m[2] as ScheduleProduct)) return null
  const latest = m[1] === 'latest'
  const id = latest ? (await builds())[0]?.id : m[1]
  const file = id && await bucket.get(scheduleKey(id, m[2] as ScheduleProduct))
  if (!file) return new Response('Not found\n', { status: 404, headers: ANY_SITE })
  return new Response(file.body, {
    headers: {
      'content-type': 'application/json',
      // A build's files don't change; `latest` moves when a new schedule version is built
      'cache-control': `public, max-age=${latest ? 3600 : 86400}`,
      etag: file.httpEtag,
      'x-schedule-build': id,
      ...ANY_SITE,
    },
  })
}

/** Where a cached response keeps the `cache-control` and `content-encoding` it was made with */
const KEPT = 'x-cache-control'
const KEPT_ENCODING = 'x-content-encoding'

/**
 * The copy of a response the edge cache stores: its `cache-control` kept beside it (`fromCache`), and its body as made,
 * not gzipped. Given a gzipped body, the cache in production hands it back decoded, still labeled `content-encoding:
 * gzip`, while `wrangler dev`'s hands it back as stored, so neither copy could be served as it comes. Without the
 * label, both hand back the body as made, and the runtime gzips it on the way out.
 */
export function forCache(response: Response): Response {
  const headers = new Headers(response.headers)
  headers.set(KEPT, headers.get('cache-control') ?? '')
  const encoding = headers.get('content-encoding')
  if (encoding !== null) {
    headers.set(KEPT_ENCODING, encoding)
    headers.delete('content-encoding')
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

/**
 * A response from the edge cache, as it was made. On a cache hit, the zone's Browser Cache TTL (4 hours) replaces any
 * shorter `max-age`, so browsers would keep `/api/live`, `/api/health` and the rest that long. A new response, without
 * the hit's `cf-cache-status`, carries the original instead.
 */
export function fromCache(hit: Response): Response {
  const headers = new Headers(hit.headers)
  const kept = headers.get(KEPT)
  if (kept !== null) headers.set('cache-control', kept)
  const encoding = headers.get(KEPT_ENCODING)
  if (encoding !== null) headers.set('content-encoding', encoding)
  headers.delete(KEPT)
  headers.delete(KEPT_ENCODING)
  headers.delete('cf-cache-status')
  headers.set('x-edge-cache', 'hit')
  return new Response(hit.body, { status: hit.status, statusText: hit.statusText, headers })
}

async function cached(request: Request, ctx: ExecutionContext, make: () => Promise<Response>): Promise<Response> {
  const hit = await caches.default.match(request)
  if (hit) return fromCache(hit)
  const response = await make()
  if (response.ok) ctx.waitUntil(caches.default.put(request, forCache(response.clone())))
  return response
}

const setContent = (value: string): HTMLRewriterElementContentHandlers => ({ element(el) { el.setAttribute('content', value) } })

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname.startsWith('/assets/')) return serveAsset(request, env.ASSETS)
    if (url.pathname.startsWith(`${FILES_API}/`)) {
      const store = filesStore(R2Store(env.BUCKET, { prefixes: FILES_PREFIXES, bucketName: 'njt' }), siteData(env.ASSETS, url.origin))
      const handlers = createHandlers(store, { basePath: FILES_API, corsOrigin: '*' })
      return await handlers.handle(request) ?? new Response('Not found\n', { status: 404 })
    }
    if (url.pathname === '/api/health') {
      return cached(request, ctx, async () => Response.json(await healthPayload(env.BUCKET), { headers: { 'cache-control': 'public, max-age=30', ...ANY_SITE } }))
    }
    if (url.pathname === '/api/tracks') {
      return cached(request, ctx, async () => Response.json(await tracksIndex(env.BUCKET), { headers: { 'cache-control': 'public, max-age=60', ...ANY_SITE } }))
    }
    if (url.pathname === '/api/live') {
      // New snapshots arrive about every 15 seconds
      return cached(request, ctx, async () => gzipped(await liveTracks(env.BUCKET, Date.now(), shapesStore(env.BUCKET)), { 'cache-control': 'public, max-age=5', ...ANY_SITE }))
    }
    if (url.pathname === SCHEDULE_API || url.pathname.startsWith(`${SCHEDULE_API}/`)) {
      return cached(request, ctx, async () => await scheduleResponse(env.BUCKET, url.pathname) ?? new Response('Not found\n', { status: 404, headers: ANY_SITE }))
    }
    const hour = url.pathname.match(/^\/api\/tracks\/(\d{4}-\d{2}-\d{2}\/\d{2})$/)
    if (hour) return tracksFile(env.BUCKET, `${TRACKS_PREFIX}${hour[1]}.bin.gz`)
    if (url.pathname === '/og/index.png') return cached(request, ctx, () => png(mapCard(mapView(url.searchParams)), 604800))
    if (url.pathname === '/og/health.png') return cached(request, ctx, async () => png(healthCard(await healthPayload(env.BUCKET)), 3600))
    if (/^\/(api|og)\//.test(url.pathname)) return new Response('Not found\n', { status: 404 })

    const response = await env.ASSETS.fetch(request)
    if (!response.headers.get('content-type')?.includes('text/html')) return response
    // `wrangler dev` has no version id
    const meta = ogMeta(url, env.CF_VERSION_METADATA.id.slice(0, 8) || 'dev')
    const rewriter = new HTMLRewriter()
      .on('title', { element(el) { el.setInnerContent(meta.title) } })
      .on('meta[name="description"]', setContent(meta.description))
      .on('meta[property="og:title"]', setContent(meta.title))
      .on('meta[property="og:description"]', setContent(meta.description))
      .on('meta[property="og:url"]', setContent(meta.url))
      .on('meta[property="og:image"]', setContent(meta.image))
      .on('meta[property="og:image:type"]', setContent(meta.imageType ?? 'image/png'))
      .on('meta[property="og:image:alt"]', setContent(meta.imageAlt))
    if (!meta.noindex) return rewriter.transform(response)
    const out = rewriter
      .on('head', { element(el) { el.append('<meta name="robots" content="noindex, nofollow" />', { html: true }) } })
      .transform(response)
    const headers = new Headers(out.headers)
    headers.set('x-robots-tag', 'noindex, nofollow')
    return new Response(out.body, { status: out.status, statusText: out.statusText, headers })
  },
} satisfies ExportedHandler<Env>
