import { describe, expect, it, vi } from 'vitest'

// `og.ts` draws the cards; these tests only need its titles
vi.mock('workers-og', () => ({ ImageResponse: Response }))
const { mapView, ogMeta } = await import('../worker/index')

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
    expect(['/', '/?t=md&p=r', '/routes?r=87', '/routes?p=x', '/replay?t=261219T1800', '/files', '/files/wal/trips/', '/health?p=c', '/brt?b=central&p=o'].map(meta)).toEqual([
      { title: 'How often the bus comes — NJT data', image: '/og/index.png?v=v1' },
      { title: 'Where people ride — NJT data', image: '/og/index.png?t=md&v=v1' },
      { title: 'Every bus route, one line each — NJT data', image: '/og/index.png?v=v1' },
      { title: 'About the route map — NJT data', image: '/og/index.png?v=v1' },
      { title: 'Watch the buses — NJT data', image: '/og/index.png?v=v1' },
      { title: 'Raw data — NJT data', image: '/og/index.png?v=v1' },
      { title: 'wal/trips — NJT data', image: '/og/index.png?v=v1' },
      { title: 'Minutes captured, hour by hour — NJT data', image: '/og/health.png?v=v1' },
      { title: 'DRAFT: BRT lines for discussion — NJT data', image: '/og/index.png?v=v1', noindex: true },
    ])
  })
})
