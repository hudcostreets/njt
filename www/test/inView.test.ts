import { describe, expect, it } from 'vitest'
import type { Heads } from 'tk-replay'
import { headings } from '../src/lib/headings'
import { boundsAround, boundsOf, routesIn } from '../src/lib/inView'
import { PARKED, type Hour } from '../src/lib/replay'

const FROM = 1_800_000_000

/** Tracks from points: seconds after `FROM`, longitude and latitude */
function hour(tracks: { route: string, points: [t: number, lng: number, lat: number][], parked?: boolean }[]): Hour {
  const offsets = new Uint32Array(tracks.length + 1)
  tracks.forEach(({ points }, i) => { offsets[i + 1] = offsets[i] + points.length })
  const n = offsets[tracks.length]
  const [times, positions, bins] = [new Float32Array(n), new Float64Array(2 * n), new Uint8Array(n)]
  tracks.forEach(({ points, parked }, i) => points.forEach(([t, lng, lat], k) => {
    times[offsets[i] + k] = t
    positions.set([lng, lat], 2 * (offsets[i] + k))
    bins[offsets[i] + k] = parked ? PARKED : 0
  }))
  return {
    from: FROM, vehicles: tracks.map((_, i) => `${i}`), routes: tracks.map(t => t.route), starts: tracks.map(() => '08:00:00'), trips: tracks.map(() => null),
    offsets, times, positions, speeds: new Float32Array(n), bins,
  }
}

const round = (bounds: readonly number[]) => bounds.map(x => +x.toFixed(4))

describe('boundsOf', () => {
  it('spans the map\'s pixels at its zoom, in Web Mercator', () => {
    // At zoom 0, MapLibre's world is 512 pixels across: 256 of them are half of it
    expect(round(boundsOf({ lat: 0, lng: 0, zoom: 0 }, 256, 256))).toEqual([-90, -66.5133, 90, 66.5133])
    // Zoom 12's world is 512 × 2¹² pixels across, so 400 of them are 0.0687° of longitude; 300, at 40.72°N, 0.039° of latitude
    expect(round(boundsOf({ lat: 40.72, lng: -74.05, zoom: 12 }, 400, 300))).toEqual([-74.0843, 40.7005, -74.0157, 40.7395])
  })
})

describe('boundsAround', () => {
  it('spans the views centered anywhere in an area: as far as one at its corners reaches', () => {
    // Centered at one point, the one view
    expect(round(boundsAround([-74.05, 40.72, -74.05, 40.72], 12, 400, 300))).toEqual([-74.0843, 40.7005, -74.0157, 40.7395])
    // Half of 400 pixels is 0.0343° of longitude either side; 150 pixels, 0.0195° of latitude, at 40.7°N and at 40.75°N
    expect(round(boundsAround([-74.1, 40.7, -74.0, 40.75], 12, 400, 300))).toEqual([-74.1343, 40.6805, -73.9657, 40.7695])
  })
})

describe('routesIn', () => {
  const two = hour([
    { route: '1', points: [[0, -74.1, 40.7], [60, -74.0, 40.7]] },
    { route: '87', points: [[0, -74.3, 40.9], [60, -74.2, 40.9]] },
    { route: '1', points: [[1800, -74.3, 40.9]] },
  ])
  const box = [-74.25, 40.6, -73.95, 40.8] as const

  it('finds the routes with a bus inside the bounds', () => {
    expect([...routesIn(two, box)]).toEqual(['1'])
    expect([...routesIn(two, [-74.4, 40.6, -73.95, 41] as const)]).toEqual(['1', '87'])
  })

  it('only between `from` and `to`, and only `route`', () => {
    expect([...routesIn(two, box, { from: FROM + 61 })]).toEqual([])
    expect([...routesIn(two, [-74.4, 40.85, -74.25, 41] as const, { from: FROM + 61 })]).toEqual(['1'])
    expect([...routesIn(two, [-74.4, 40.6, -73.95, 41] as const, { route: '87' })]).toEqual(['87'])
  })
})

describe('headings', () => {
  /** Heads: each on a track, past a vertex */
  const heads = (at: [path: number, vertex: number][]): Heads => ({
    count: at.length,
    paths: Uint32Array.from(at, ([p]) => p),
    vertices: Uint32Array.from(at, ([, v]) => v),
    positions: new Float64Array(2 * at.length),
  })
  const degrees = (out: Float32Array) => Array.from(out, x => Number.isNaN(x) ? null : +x.toFixed(1))
  // About 85 m a point: east, then north
  const turning = hour([{ route: '1', points: [[0, -74, 40.7], [15, -73.999, 40.7], [30, -73.998, 40.7], [45, -73.998, 40.70077]] }])

  it('points along the stretch the bus is on', () => {
    expect(degrees(headings(turning, heads([[0, 0], [0, 1], [0, 2]])))).toEqual([0, 0, 90])
  })

  it('at a track\'s end, by how the bus got there', () => {
    expect(degrees(headings(turning, heads([[0, 3]])))).toEqual([90])
  })

  it('standing still, by how it got there; or where it goes, at its track\'s start; or none, parked', () => {
    // Points a meter apart don't count: back to where it moved from
    const stopped = hour([{ route: '1', points: [[0, -74, 40.7], [15, -74, 40.701], [30, -74, 40.70101], [45, -74, 40.70102]] }])
    expect(degrees(headings(stopped, heads([[0, 2]])))).toEqual([90])
    // Starting still, then west
    const starting = hour([{ route: '1', points: [[0, -74, 40.7], [15, -74, 40.70001], [30, -74.001, 40.7]] }])
    expect(degrees(headings(starting, heads([[0, 0]])))).toEqual([180])
    const parked = hour([{ route: '1', points: [[0, -74, 40.7], [15, -73.999, 40.7]], parked: true }])
    expect(degrees(headings(parked, heads([[0, 0]])))).toEqual([null])
    const still = hour([{ route: '1', points: [[0, -74, 40.7], [15, -74, 40.70001]] }])
    expect(degrees(headings(still, heads([[0, 1]])))).toEqual([null])
  })
})
