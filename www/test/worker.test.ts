import { describe, expect, it, vi } from 'vitest'

// `og.ts` draws the cards; these tests only need its titles
vi.mock('workers-og', () => ({ ImageResponse: Response }))
const { filesStore, mapView, ogMeta, scheduleResponse, serveAsset, siteData } = await import('../worker/index')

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
    expect(['/', '/?t=md&p=r', '/routes?r=87', '/routes?p=x', '/replay?t=261219T1800', '/data', '/data?p=k', '/files', '/files/wal/trips/', '/health?p=c', '/brt?b=central&p=o'].map(meta)).toEqual([
      { title: 'How often the bus comes — NJT data', image: '/og/index.png?v=v1' },
      { title: 'Where people ride — NJT data', image: '/og/index.png?t=md&v=v1' },
      { title: 'Every bus route, one line each — NJT data', image: '/og/index.png?v=v1' },
      { title: 'About the route map — NJT data', image: '/og/index.png?v=v1' },
      { title: 'Watch the buses — NJT data', image: '/og/index.png?v=v1' },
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
