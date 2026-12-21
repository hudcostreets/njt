import { describe, expect, it } from 'vitest'
import type { Position } from 'geojson'
import type { Corridors, RouteCounts, Segment, SegmentProps } from '../src/lib/corridors'
import { canonical, colorRoutes, routeMap, safePair, streets, TRUNK } from '../src/lib/routeMap'

// About 85 m east-west and 111 m north-south per 0.001°
const LON = -74.05
const LAT = 40.74
const at = (dx: number, dy: number): Position => [LON + dx * .001, LAT + dy * .001]

const seg = (
  id: number,
  coords: Position[],
  routes: string[],
  { opp = null, street = `St ${id}`, stops = true, ...rest }: { opp?: number | null, street?: string, stops?: boolean } & Partial<SegmentProps> = {},
): Segment => ({
  type: 'Feature',
  id,
  geometry: { type: 'LineString', coordinates: coords },
  properties: {
    street, from: null, to: null, near: null, dir: '', in_county: true, opp, length_m: 300,
    routes: routes.map((route): RouteCounts => ({ route, to: `${route} terminal`, stops, am: 4 })),
    ...rest,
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

  it('sizes lines by riders where counted, summing both directions, and thin elsewhere', () => {
    const data = corridors([
      // A two-way street with counts: B's riders one way, A's both ways (a lower bound the other way)
      seg(0, [at(0, 0), at(3, 0)], ['A', 'B'], {
        opp: 1, riders: 4000, riders_routes: [{ route: 'A', riders: 1000, trips: 50 }, { route: 'B', riders: 3000, trips: 80 }],
      }),
      seg(1, [at(3, 0), at(0, 0)], ['A', 'B'], {
        opp: 0, riders: 500, riders_at_least: true, riders_routes: [{ route: 'A', riders: 500, trips: 50, at_least: true }, { route: 'B', riders: 0, trips: 80, at_least: true }],
      }),
      // Then A turns north and B south, on streets without counts
      seg(2, [at(3, 0), at(3, 4)], ['A']),
      seg(3, [at(3, 0), at(3, -4)], ['B']),
    ])
    const m = routeMap(data)
    const round = (x: number) => Math.round(x * 1000) / 1000
    expect(m.hasRiders).toBe(true)
    expect(m.pieces.features.map(({ properties: p }) => ({
      route: p.route, street: p.street, counted: p.counted, riders: p.riders, atLeast: p.atLeast,
      rw10: round(p.rw10), ro10: round(p.ro10), rw13: round(p.rw13), ro13: round(p.ro13),
    }))).toEqual([
      // At zoom 13, 500 riders a px: A 3 px, B 6 px, .8 px apart, centered on the street
      { route: 'A', street: 0, counted: true, riders: 1500, atLeast: true, rw10: 1.65, ro10: -1.87, rw13: 3, ro13: -3.4 },
      { route: 'B', street: 0, counted: true, riders: 3000, atLeast: true, rw10: 3.3, ro10: 1.045, rw13: 6, ro13: 1.9 },
      { route: 'A', street: 2, counted: false, riders: undefined, atLeast: undefined, rw10: .825, ro10: 0, rw13: 1.5, ro13: 0 },
      { route: 'B', street: 3, counted: false, riders: undefined, atLeast: undefined, rw10: .825, ro10: 0, rw13: 1.5, ro13: 0 },
    ])
    expect(['A', 'B'].map(r => m.routes.get(r)!.busiest)).toEqual([
      { name: 'St 0', riders: 1500, atLeast: true },
      { name: 'St 0', riders: 3000, atLeast: true },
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
