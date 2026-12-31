import { describe, expect, it, vi } from 'vitest'

// `og.ts` draws the cards; these tests only need its titles
vi.mock('workers-og', () => ({ ImageResponse: Response }))
const { filesStore, forCache, fromCache, liveTracks, mapView, ogMeta, scheduleResponse, serveAsset, shapesStore, siteData } = await import('../worker/index')
const { transit_realtime: rt } = (await import('gtfs-realtime-bindings')).default
const { decodeTracks } = await import('../../workers/lib/tracks')
const { encodePolyline } = await import('../../workers/lib/shapes')
const { gzipSync } = await import('node:zlib')

const meta = (path: string) => {
  const { title, image, noindex } = ogMeta(new URL(path, 'https://njt.hccs.dev'), 'v1')
  return { title, image: image.replace('https://njt.hccs.dev', ''), ...noindex && { noindex } }
}

describe('link previews', () => {
  it('falls back to the AM peak for an unknown time of day', () => {
    expect(['', 't=md', 't=md&s=', 't=xx'].map(q => mapView(new URLSearchParams(q)))).toEqual([
      { period: 'am', stopping: false },
      { period: 'md', stopping: false },
      { period: 'md', stopping: true },
      { period: 'am', stopping: false },
    ])
  })
  it('titles each page, section and file', () => {
    expect(['/', '/?p=y', '/?t=md&p=r', '/routes?r=87', '/routes?p=x', '/replay?t=261219T1800', '/data', '/data?p=k', '/files', '/files/wal/trips/', '/health?p=c', '/brt?b=central&p=o'].map(meta)).toEqual([
      { title: 'How often the bus comes — NJT data', image: '/og/index.png?v=v1' },
      { title: 'Every bus, live — NJT data', image: '/og/index.png?v=v1' },
      { title: 'Where people ride — NJT data', image: '/og/index.png?t=md&v=v1' },
      { title: 'Every bus route, one line each — NJT data', image: '/og/index.png?v=v1' },
      { title: 'About the route map — NJT data', image: '/og/index.png?v=v1' },
      { title: 'Bus replay — NJT data', image: '/og-replay.jpg?v=v1' },
      { title: 'Where to find the data — NJT data', image: '/og/index.png?v=v1' },
      { title: 'PATH data — NJT data', image: '/og/index.png?v=v1' },
      { title: 'Files — NJT data', image: '/og/index.png?v=v1' },
      { title: 'wal/trips — NJT data', image: '/og/index.png?v=v1' },
      { title: 'Minutes captured, hour by hour — NJT data', image: '/og/health.png?v=v1' },
      { title: 'DRAFT: BRT lines for discussion — NJT data', image: '/og/index.png?v=v1', noindex: true },
    ])
  })
})

describe('/api/schedule', () => {
  const files: Record<string, string> = {
    'derived/schedule/v1/index.json': JSON.stringify([{ id: 'B2_R1' }, { id: 'B1_R1' }]),
    'derived/schedule/v1/B2_R1/bus-map.json': '{"build":"new"}',
    'derived/schedule/v1/B1_R1/bus-map.json': '{"build":"old"}',
  }
  const bucket = {
    async get(key: string) {
      const text = files[key]
      if (text === undefined) return null
      return { body: new Response(text).body!, httpEtag: `"${key.length}"`, json: async <T>() => JSON.parse(text) as T }
    },
  }
  const get = async (path: string) => {
    const res = await scheduleResponse(bucket, path)
    if (!res) return null
    const { status, headers } = res
    return { status, build: headers.get('x-schedule-build'), cache: headers.get('cache-control'), cors: headers.get('access-control-allow-origin'), body: await res.text() }
  }
  it('lists builds, newest first, with the latest products', async () => {
    const res = await get('/api/schedule')
    expect({ ...res, body: JSON.parse(res!.body) }).toEqual({
      status: 200,
      build: null,
      cache: 'public, max-age=300',
      cors: '*',
      body: {
        about: "Statewide products from NJ TRANSIT's schedules, rebuilt for each new version: https://github.com/hudcostreets/njt#using-the-data-elsewhere",
        latest: 'B2_R1',
        products: {
          'rail-stations': '/api/schedule/latest/rail-stations.json',
          'rail-times': '/api/schedule/latest/rail-times.json',
          'bus-map': '/api/schedule/latest/bus-map.json',
          'bus-stops': '/api/schedule/latest/bus-stops.json',
        },
        builds: [{ id: 'B2_R1' }, { id: 'B1_R1' }],
      },
    })
  })
  it('serves the latest build, or a given one', async () => {
    expect(await Promise.all(['/api/schedule/latest/bus-map.json', '/api/schedule/B1_R1/bus-map.json', '/api/schedule/B9_R9/bus-map.json', '/api/schedule/latest/routes.json', '/api/schedule/latest'].map(get))).toEqual([
      { status: 200, build: 'B2_R1', cache: 'public, max-age=3600', cors: '*', body: '{"build":"new"}' },
      { status: 200, build: 'B1_R1', cache: 'public, max-age=86400', cors: '*', body: '{"build":"old"}' },
      { status: 404, build: null, cache: null, cors: '*', body: 'Not found\n' },
      null,
      null,
    ])
  })
})

describe('/assets/*', () => {
  const assets = {
    async fetch(input: string | Request) {
      const { pathname } = new URL(typeof input === 'string' ? input : input.url)
      // The asset server's SPA fallback answers a missing file with `index.html`
      return pathname === '/assets/index-abc123.js'
        ? new Response('export {}', { headers: { 'content-type': 'text/javascript', 'cache-control': 'public, max-age=31536000, immutable' } })
        : new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } })
    },
  }
  const get = async (path: string) => {
    const res = await serveAsset(new Request(`https://njt.hccs.dev${path}`), assets)
    return { status: res.status, type: res.headers.get('content-type'), cache: res.headers.get('cache-control'), body: await res.text() }
  }
  it('passes a build file through, and makes a missing one a 404 nothing caches', async () => {
    expect(await Promise.all(['/assets/index-abc123.js', '/assets/MapPage-0000missing.js'].map(get))).toEqual([
      { status: 200, type: 'text/javascript', cache: 'public, max-age=31536000, immutable', body: 'export {}' },
      { status: 404, type: 'text/plain', cache: 'no-store', body: 'not found' },
    ])
  })
})

describe('/files', () => {
  const deployed: Record<string, string> = {
    '/data/index.json': JSON.stringify([
      { name: 'routes.csv', size: 18, updated: '2026-12-23T12:00:00.000Z' },
      { name: 'stops.csv', size: 9, updated: '2026-12-20T12:00:00.000Z' },
    ]),
    '/data/routes.csv': 'route,month\n1,2018-01\n',
    '/data/stops.csv': 'stop,lat\n',
  }
  const assets = {
    async fetch(input: string | Request) {
      const text = deployed[new URL(typeof input === 'string' ? input : input.url).pathname]
      return text === undefined
        ? new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } })
        : new Response(text, { headers: { 'content-type': 'text/csv' } })
    },
  }
  const archive = {
    async list(prefix: string) {
      return prefix === ''
        ? { entries: [{ key: 'derived/', isDir: true }, { key: 'wal/', isDir: true }] }
        : { entries: [{ key: `${prefix}x.pb`, size: 3, isDir: false }] }
    },
    async get(path: string) {
      return { bytes: new TextEncoder().encode(path) }
    },
  }
  const store = filesStore(archive, siteData(assets, 'https://njt.hccs.dev'))
  const keys = async (prefix: string) => (await store.list(prefix)).entries.map(e => e.key)
  const text = async (path: string, range?: { offset: number, length: number }) => new TextDecoder().decode((await store.get(path, range)).bytes)

  it('adds `data/` beside the archive, leaving its paths as they are', async () => {
    expect(await Promise.all(['', 'wal/', 'data/', 'data'].map(keys))).toEqual([
      ['data/', 'derived/', 'wal/'],
      ['wal/x.pb'],
      ['data/routes.csv', 'data/stops.csv'],
      ['data/routes.csv', 'data/stops.csv'],
    ])
    expect((await store.list('data/')).entries).toEqual([
      { key: 'data/routes.csv', size: 18, lastModified: '2026-12-23T12:00:00.000Z', isDir: false },
      { key: 'data/stops.csv', size: 9, lastModified: '2026-12-20T12:00:00.000Z', isDir: false },
    ])
  })
  it('reads `data/` files, whole or a range, and the archive', async () => {
    expect(await Promise.all([text('data/routes.csv'), text('data/routes.csv', { offset: 12, length: 6 }), text('wal/vehicles/x.pb')])).toEqual([
      'route,month\n1,2018-01\n',
      '1,2018',
      'wal/vehicles/x.pb',
    ])
    expect((await store.get('data/routes.csv', { offset: 0, length: 5 })).totalSize).toBe(22)
  })
  it("won't serve a file the site doesn't list, or one the deploy lacks", async () => {
    const names = await Promise.all(['data/index.json', 'data/../favicon.svg', 'data/corridors.geojson'].map(path => store.get(path).then(() => 'found', (e: Error) => e.name)))
    expect(names).toEqual(['NotFoundError', 'NotFoundError', 'NotFoundError'])
  })
})

describe('/api/live', () => {
  const NOW = Date.parse('2026-12-27T15:20:00Z')
  const t0 = NOW / 1000 - 400
  /** A vehicle-positions snapshot at `ts`: [bus, route, report time, lat] each */
  const snapshot = (ts: number, buses: [string, string, number, number][]) => rt.FeedMessage.encode({
    header: { gtfsRealtimeVersion: '2.0', timestamp: ts },
    entity: buses.map(([id, route, t, lat]) => ({
      id,
      vehicle: { trip: { tripId: `${route}-1`, routeId: route, startTime: '10:00:00' }, position: { latitude: lat, longitude: -74.05 }, timestamp: t, vehicle: { id } },
    })),
  }).finish()
  const key = (ts: number) => `wal/vehicles/2026-12-27/${new Date(ts * 1000).toISOString().slice(11, 19).replaceAll(':', '')}Z-00000000.pb`
  const files = new Map<string, Uint8Array>()
  const add = (ts: number, buses: [string, string, number, number][]) => files.set(key(ts), snapshot(ts, buses))
  // Before the window; then bus 1 heading north, and bus 2 appearing
  add(t0, [['1', '87', t0 - 3, 40.69]])
  add(t0 + 120, [['1', '87', t0 + 117, 40.7]])
  add(t0 + 136, [['1', '87', t0 + 133, 40.701], ['2', '10', t0 + 134, 40.75]])
  add(t0 + 152, [['1', '87', t0 + 149, 40.702], ['2', '10', t0 + 150, 40.75]])
  const read: string[] = []
  const bucket = {
    async list({ prefix, startAfter }: { prefix: string, startAfter: string }) {
      return { objects: [...files.keys()].filter(k => k.startsWith(prefix) && k > startAfter).sort().map(key => ({ key })) }
    },
    async get(key: string) {
      read.push(key)
      const buf = files.get(key)
      return buf ? { arrayBuffer: async () => new Uint8Array(buf).buffer } : null
    },
  }
  const tracks = (buf: Uint8Array) => {
    const { from, vehicles, routes, offsets, times, positions } = decodeTracks(buf)
    return {
      from,
      tracks: vehicles.map((vehicle, i) => ({
        vehicle,
        route: routes[i],
        points: [...times.subarray(offsets[i], offsets[i + 1])].map((t, k) => [t, +positions[2 * (offsets[i] + k) + 1].toFixed(4)]),
      })),
    }
  }
  it('holds the last few minutes of movement, reading only snapshots it hasn\'t yet', async () => {
    expect(tracks(await liveTracks(bucket, NOW))).toEqual({
      from: NOW / 1000 - 300,
      tracks: [
        { vehicle: '1', route: '87', points: [[17, 40.7], [49, 40.702]] },
        { vehicle: '2', route: '10', points: [[34, 40.75], [50, 40.75]] },
      ],
    })
    expect(read).toEqual([key(t0 + 120), key(t0 + 136), key(t0 + 152)])
    add(t0 + 168, [['1', '87', t0 + 165, 40.703], ['2', '10', t0 + 166, 40.751]])
    read.length = 0
    expect(tracks(await liveTracks(bucket, NOW + 16_000))).toEqual({
      from: NOW / 1000 + 16 - 300,
      tracks: [
        { vehicle: '1', route: '87', points: [[1, 40.7], [49, 40.703]] },
        { vehicle: '2', route: '10', points: [[18, 40.75], [34, 40.75], [50, 40.751]] },
      ],
    })
    expect(read).toEqual([key(t0 + 168)])
  })
})

describe('/api/live along route shapes', () => {
  const NOW = Date.parse('2026-12-27T15:20:00Z')
  const from = NOW / 1000 - 300
  // Route 22 heads north up -74.05, then turns east at 40.7005
  const product = {
    shapes: { s1: encodePolyline([40.699, 40.7005, 40.7005], [-74.05, -74.05, -74.048]) },
    trips: { '22-1': 's1' },
  }
  const snapshot = (ts: number, lat: number, lon: number) => rt.FeedMessage.encode({
    header: { gtfsRealtimeVersion: '2.0', timestamp: ts },
    entity: [{ id: '9', vehicle: { trip: { tripId: '22-1', routeId: '22', startTime: '10:00:00' }, position: { latitude: lat, longitude: lon }, timestamp: ts, vehicle: { id: '9' } } }],
  }).finish()
  const objects = new Map<string, { body: Uint8Array, uploaded: Date }>([
    ['static/bus-g2/V1.zip', { body: new Uint8Array(), uploaded: new Date(NOW - 86_400_000) }],
    ['derived/shapes/v1/V1.json.gz', { body: gzipSync(JSON.stringify(product)), uploaded: new Date(NOW - 86_000_000) }],
    // Either side of the corner: a straight line between them cuts it
    [`wal/vehicles/2026-12-27/151520Z-22222222.pb`, { body: snapshot(from + 20, 40.6995, -74.05), uploaded: new Date(NOW) }],
    [`wal/vehicles/2026-12-27/151540Z-22222222.pb`, { body: snapshot(from + 40, 40.7005, -74.0494), uploaded: new Date(NOW) }],
  ])
  const listed: string[] = []
  const bucket = {
    async list({ prefix, startAfter }: { prefix: string, startAfter?: string }) {
      listed.push(prefix)
      const keys = [...objects.keys()].filter(k => k.startsWith(prefix) && (!startAfter || k > startAfter)).sort()
      return { objects: keys.map(key => ({ key, uploaded: objects.get(key)!.uploaded })), truncated: false }
    },
    async get(key: string) {
      const o = objects.get(key)
      return o ? { arrayBuffer: async () => new Uint8Array(o.body).buffer } : null
    },
  } as unknown as R2Bucket
  const points = (buf: Uint8Array) => {
    const { offsets, times, positions } = decodeTracks(buf)
    return [...times.subarray(offsets[0], offsets[1])].map((t, k) => [t, +positions[2 * k + 1].toFixed(4), +positions[2 * k].toFixed(4)])
  }
  it('follows the bus\'s route around the corner, listing versions only every few minutes', async () => {
    let clock = NOW
    const shapes = shapesStore(bucket, () => clock)
    expect(points(await liveTracks(bucket, NOW, shapes))).toEqual([[20, 40.6995, -74.05], [34, 40.7005, -74.05], [40, 40.7005, -74.0494]])
    expect(listed).toEqual(['wal/vehicles/', 'static/bus-g2/', 'derived/shapes/v1/'])
    listed.length = 0
    clock += 60_000
    await liveTracks(bucket, NOW, shapes)
    expect(listed).toEqual(['wal/vehicles/'])
    listed.length = 0
    clock += 5 * 60_000
    await liveTracks(bucket, NOW, shapes)
    expect(listed).toEqual(['wal/vehicles/', 'static/bus-g2/', 'derived/shapes/v1/'])
  })
})

describe('edge cache hits', () => {
  it('keep the cache-control they were made with, not the zone\'s four hours', async () => {
    const hit = new Response('{}', { headers: { 'cache-control': 'public, max-age=14400', 'x-cache-control': 'public, max-age=5', 'cf-cache-status': 'HIT', 'content-type': 'application/json' } })
    const out = fromCache(hit)
    expect([...out.headers].sort()).toEqual([
      ['cache-control', 'public, max-age=5'],
      ['content-type', 'application/json'],
      ['x-edge-cache', 'hit'],
    ])
    expect(await out.text()).toBe('{}')
  })

  it('are stored as made, not gzipped, and gzipped on the way out, as a miss is', async () => {
    const body = new Uint8Array([0x4e, 0x4a, 0x54, 0x54, 1, 2, 3])
    const made = new Response(body, { headers: { 'content-type': 'application/octet-stream', 'content-encoding': 'gzip', 'cache-control': 'public, max-age=5' } })
    const stored = forCache(made)
    expect([...stored.headers].sort()).toEqual([
      ['cache-control', 'public, max-age=5'],
      ['content-type', 'application/octet-stream'],
      ['x-cache-control', 'public, max-age=5'],
      ['x-content-encoding', 'gzip'],
    ])
    // The zone's Browser Cache TTL, as production's cache hands a hit back
    stored.headers.set('cache-control', 'public, max-age=14400')
    stored.headers.set('cf-cache-status', 'HIT')
    const out = fromCache(stored)
    expect([...out.headers].sort()).toEqual([
      ['cache-control', 'public, max-age=5'],
      ['content-encoding', 'gzip'],
      ['content-type', 'application/octet-stream'],
      ['x-edge-cache', 'hit'],
    ])
    expect(new Uint8Array(await out.arrayBuffer())).toEqual(body)
  })
})
