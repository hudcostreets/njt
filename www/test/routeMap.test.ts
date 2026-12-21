import { describe, expect, it } from 'vitest'
import type { Position } from 'geojson'
import type { Corridors, RouteCounts, Segment } from '../src/lib/corridors'
import { canonical, colorRoutes, routeMap, safePair, streets, TRUNK } from '../src/lib/routeMap'

// About 85 m east-west and 111 m north-south per 0.001°
const LON = -74.05
const LAT = 40.74
const at = (dx: number, dy: number): Position => [LON + dx * .001, LAT + dy * .001]

const seg = (id: number, coords: Position[], routes: string[], { opp = null, street = `St ${id}`, stops = true }: { opp?: number | null, street?: string, stops?: boolean } = {}): Segment => ({
  type: 'Feature',
  id,
  geometry: { type: 'LineString', coordinates: coords },
  properties: {
    street, from: null, to: null, near: null, dir: '', in_county: true, opp, length_m: 300,
    routes: routes.map((route): RouteCounts => ({ route, to: `${route} terminal`, stops, am: 4 })),
  },
})

const corridors = (features: Segment[]): Corridors => ({
  type: 'FeatureCollection',
  features,
  metadata: {
    feed_version: 'test', service_day_label: 'test', bus_trips_in_county: 0, routes_in_county: 0, near_stop_m: 300, frequent_min: 15,
    periods: { am: { label: 'AM peak', start: 7, end: 9 }, md: { label: 'Midday', start: 9, end: 16 }, pm: { label: 'PM peak', start: 16, end: 19 }, ev: { label: 'Evening', start: 19, end: 22 } },
  },
})

const pieces = (data: Corridors, opts?: Parameters<typeof routeMap>[1]) =>
  routeMap(data, opts).pieces.features.map(({ properties: { route, street, u, w } }) => ({ route, street, u, w }))

describe('canonical', () => {
  it('keeps bearings from 67° up to 247°', () => {
    expect([0, 66, 67, 90, 180, 246, 247, 270].map(canonical)).toEqual([false, false, true, true, true, true, false, false])
  })
})

describe('streets', () => {
  it("merges a two-way street's directions into the one heading the drawn way, and reverses one-way streets heading the other", () => {
    const data = corridors([
      // Eastbound (90°): drawn
      seg(0, [at(0, 0), at(3, 0)], ['1'], { opp: 1 }),
      // Westbound: merged into 0, bringing its own route
      seg(1, [at(3, 0), at(0, 0)], ['1', '2'], { opp: 0 }),
      // One-way northbound (0°): drawn reversed
      seg(2, [at(5, 0), at(5, 3)], ['3']),
    ])
    expect(streets(data).map(({ id, members, coords, routes }) => ({ id, members, coords, routes: [...routes.keys()] }))).toEqual([
      { id: 0, members: [0, 1], coords: [at(0, 0), at(3, 0)], routes: ['1', '2'] },
      { id: 2, members: [2], coords: [at(5, 3), at(5, 0)], routes: ['3'] },
    ])
  })
})

describe('routeMap', () => {
  it('puts a route on the side of the street the rest of it lies on', () => {
    // Both run along an eastbound street; then "N" turns north (left), "S" south (right)
    const data = corridors([
      seg(0, [at(0, 0), at(3, 0)], ['N', 'S']),
      seg(1, [at(3, 0), at(3, 4)], ['N']),
      seg(2, [at(3, 0), at(3, -4)], ['S']),
    ])
    expect(pieces(data).filter(p => p.street === 0)).toEqual([
      { route: 'N', street: 0, u: -.5, w: 1 },
      { route: 'S', street: 0, u: .5, w: 1 },
    ])
  })

  it("bundles the tunnel's routes where enough share a street, and leaves them separate elsewhere", () => {
    const data = corridors([
      // The busiest segment names the tunnel routes: T1, T2, T3
      seg(0, [at(0, 0), at(3, 0)], ['T1', 'T2', 'T3']),
      seg(1, [at(3, 0), at(6, 0)], ['T1', 'T2', '9']),
      seg(2, [at(6, 0), at(9, 0)], ['T1', '9']),
    ])
    expect(pieces(data, { trunkMin: 2 })).toEqual([
      { route: TRUNK, street: 0, u: 0, w: 2.5 },
      { route: '9', street: 1, u: -1.25, w: 1 },
      { route: TRUNK, street: 1, u: .5, w: 2.5 },
      { route: '9', street: 2, u: -.5, w: 1 },
      { route: 'T1', street: 2, u: .5, w: 1 },
    ])
  })

  it('sizes lines by riders where known, summing both directions', () => {
    const data = corridors([
      seg(0, [at(0, 0), at(3, 0)], ['A', 'B'], { opp: 1 }),
      seg(1, [at(3, 0), at(0, 0)], ['A', 'B'], { opp: 0 }),
      seg(2, [at(3, 0), at(3, 4)], ['A']),
      seg(3, [at(3, 0), at(3, -4)], ['B']),
    ])
    const riders = new Map([['0|A', 100], ['1|A', 50], ['0|B', 300]])
    const m = routeMap(data, { ridersOf: (id, route) => riders.get(`${id}|${route}`) })
    expect(m.hasRiders).toBe(true)
    expect(m.pieces.features.filter(f => f.properties.street === 0).map(({ properties: { route, riders, ru, gi } }) => ({ route, riders, ru, gi }))).toEqual([
      { route: 'A', riders: 150, ru: -150, gi: -.5 },
      { route: 'B', riders: 300, ru: 75, gi: .5 },
    ])
  })
})

describe('colorRoutes', () => {
  it('gives neighbors colors that stay apart for color-blind viewers', () => {
    const data = corridors([seg(0, [at(0, 0), at(3, 0)], ['1', '2', '3', '4', '5', '6'])])
    const all = streets(data)
    const order = ['1', '2', '3', '4', '5', '6']
    const colors = colorRoutes(all, new Map([[0, order]]))
    const pairs = order.slice(1).map((r, i) => [colors.get(order[i])!, colors.get(r)!])
    expect(pairs.map(([a, b]) => a !== b && safePair(a, b))).toEqual([true, true, true, true, true])
    // Routes sharing the street, but not side by side, still differ
    expect(new Set(colors.values()).size).toBe(6)
  })
})
