import { describe, expect, it } from 'vitest'
import { daysText, mphText, slowestStreets, type Corridors, type Segment, type SegmentProps } from '../src/lib/corridors'

const view = { period: 'am', stopping: false } as const

/** A segment with an AM headway and speed; the rest of its properties are only what `slowestStreets` reads */
const seg = (id: number, street: string | null, length_m: number, am_mph: number | null, more: Partial<SegmentProps> = {}): Segment => ({
  type: 'Feature',
  id,
  geometry: { type: 'LineString', coordinates: [[0, 0], [0, 1]] },
  properties: { street, dir: 'Northbound', from: null, to: null, near: null, in_county: true, opp: null, routes: [], am_hw: 5, length_m, am_mph, ...more },
})

const corridors = (features: Segment[]) => ({ type: 'FeatureCollection', features, metadata: {} }) as unknown as Corridors

describe('slowestStreets', () => {
  it('averages each street by time over its length, and ranks the slowest first', () => {
    const slow = slowestStreets(corridors([
      // 600 m at 4 mph takes three times as long as 600 m at 12 mph: 6 mph in all, not the 8 of a plain average
      seg(0, 'Bergenline Ave', 600, 4),
      seg(1, 'Bergenline Ave', 600, 12),
      seg(2, 'JFK Blvd', 900, 9),
      seg(3, 'JFK Blvd', 900, 7, { dir: 'Southbound' }),
    ]), view)
    expect(slow.map(s => [s.street, s.dir, +s.mph.toFixed(6), s.meters, s.slowest.id])).toEqual([
      ['Bergenline Ave', 'Northbound', 6, 1200, 0],
      ['JFK Blvd', 'Southbound', 7, 900, 3],
      ['JFK Blvd', 'Northbound', 9, 900, 2],
    ])
  })
  it('leaves out short streets, infrequent or untimed stretches, unnamed roads and the world outside the county', () => {
    const slow = slowestStreets(corridors([
      seg(0, 'Short St', 700, 3),
      seg(1, 'Rare Ave', 900, 3, { am_hw: 20 }),
      seg(2, 'Untimed Ave', 900, null),
      seg(3, null, 900, 3),
      seg(4, 'Away Ave', 900, 3, { in_county: false }),
      seg(5, 'Main St', 400, 5),
      seg(6, 'Main St', 400, 5),
      seg(7, 'Main St', 400, 2, { am_hw: 30 }),
    ]), view)
    expect(slow.map(s => [s.street, +s.mph.toFixed(6), s.meters])).toEqual([['Main St', 5, 800]])
  })
})

describe('daysText', () => {
  it('runs consecutive days together, and counts the rest', () => {
    expect([
      daysText(['2026-12-21', '2026-12-22', '2026-12-23']),
      daysText(['2026-12-23']),
      daysText(['2026-12-21', '2026-12-22', '2026-12-28']),
      daysText(['2026-12-31', '2027-01-01']),
      daysText(['2026-12-23', '2027-01-05']),
    ]).toEqual([
      'Dec 21–23, 2026',
      'Dec 23, 2026',
      '3 weekdays, Dec 21 to Dec 28, 2026',
      'Dec 31, 2026 to Jan 1, 2027',
      '2 weekdays, Dec 23, 2026 to Jan 5, 2027',
    ])
  })
})

describe('mphText', () => {
  it('has a decimal under 10 mph', () => {
    expect([null, 2.94, 9.96, 12.4].map(mphText)).toEqual(['–', '2.9 mph', '10.0 mph', '12 mph'])
  })
})
