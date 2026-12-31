import { describe, expect, it } from 'vitest'
import { headsAt } from 'tk-replay'
import { pathBounds, tracksOf, vehicleAt, vehicleGap } from '../src/lib/follow'
import type { Hour } from '../src/lib/replay'

const FROM = 1_800_000_000

/** Tracks from points: seconds after `FROM`, longitude and latitude */
function hour(tracks: { vehicle: string, route: string, points: [t: number, lng: number, lat: number][] }[]): Hour {
  const offsets = new Uint32Array(tracks.length + 1)
  tracks.forEach(({ points }, i) => { offsets[i + 1] = offsets[i] + points.length })
  const n = offsets[tracks.length]
  const [times, positions] = [new Float32Array(n), new Float64Array(2 * n)]
  tracks.forEach(({ points }, i) => points.forEach(([t, lng, lat], k) => {
    times[offsets[i] + k] = t
    positions.set([lng, lat], 2 * (offsets[i] + k))
  }))
  return {
    from: FROM, vehicles: tracks.map(t => t.vehicle), routes: tracks.map(t => t.route), starts: tracks.map(() => '13:00:00'), trips: tracks.map(() => null),
    offsets, times, positions, speeds: new Float32Array(n), bins: new Uint8Array(n),
  }
}

/** Points every 10 seconds from `start`, heading east 0.001° each */
const east = (start: number, n: number, lng: number, lat: number): [number, number, number][] =>
  Array.from({ length: n }, (_, k) => [start + 10 * k, +(lng + 0.001 * k).toFixed(6), lat])

// Bus A runs route 166 until 30 s, is gone until 100 s, then runs route 163; B and C are on the road around it
const day = hour([
  { vehicle: 'B', route: '87', points: east(0, 3, -74.1, 40.6) },
  { vehicle: 'A', route: '166', points: east(0, 4, -74, 40.7) },
  { vehicle: 'A', route: '163', points: east(100, 4, -73.99, 40.71) },
  { vehicle: 'C', route: '1', points: east(50, 2, -74.2, 40.8) },
])

const rounded = (s: ReturnType<typeof vehicleAt>) => s && { ...s, position: s.position.map(x => +x.toFixed(6)) }

describe('tracksOf', () => {
  it('finds a vehicle\'s stretch of tracks', () => {
    expect([tracksOf(day, 'A'), tracksOf(day, 'B'), tracksOf(day, 'C'), tracksOf(day, 'D')]).toEqual([[1, 3], [0, 1], [3, 4], null])
  })
})

describe('vehicleAt', () => {
  it('puts a bus between the points either side of the moment', () => {
    expect(rounded(vehicleAt(day, 'A', FROM + 15))).toEqual({ track: 1, point: 4, position: [-73.9985, 40.7] })
  })

  it('follows a bus onto its next trip', () => {
    expect(rounded(vehicleAt(day, 'A', FROM + 110))).toEqual({ track: 2, point: 8, position: [-73.989, 40.71] })
  })

  it('has nothing for a bus between trips, before it starts, after it ends, or not in the hour', () => {
    expect([FROM + 60, FROM - 5, FROM + 131].map(t => vehicleAt(day, 'A', t))).toEqual([null, null, null])
    expect(vehicleAt(day, 'D', FROM + 15)).toEqual(null)
  })

  it('holds a bus at its last report for `hold` seconds, as live drawing does', () => {
    expect(rounded(vehicleAt(day, 'A', FROM + 40, 15))).toEqual({ track: 1, point: 6, position: [-73.997, 40.7] })
    expect(vehicleAt(day, 'A', FROM + 45, 15)).toEqual(null)
  })

  it('agrees with `headsAt`, which draws every bus', () => {
    for (const hold of [0, 15]) {
      for (const s of [-5, 0, 5, 15, 29.5, 30, 35, 44, 60, 100, 125, 130, 131, 140]) {
        const heads = headsAt(day, FROM + s, undefined, hold)
        for (const vehicle of ['A', 'B', 'C']) {
          const i = Array.from(heads.paths.subarray(0, heads.count)).findIndex(track => day.vehicles[track] === vehicle)
          expect(vehicleAt(day, vehicle, FROM + s, hold)).toEqual(i < 0 ? null : {
            track: heads.paths[i], point: heads.vertices[i], position: [heads.positions[2 * i], heads.positions[2 * i + 1]],
          })
        }
      }
    }
  })
})

describe('vehicleGap', () => {
  it('says when a bus was last on the road, and is next', () => {
    expect(vehicleGap(day, 'A', FROM + 60)).toEqual({ last: FROM + 30, next: FROM + 100 })
    expect(vehicleGap(day, 'A', FROM - 5)).toEqual({ last: null, next: FROM })
    expect(vehicleGap(day, 'A', FROM + 140)).toEqual({ last: FROM + 130, next: null })
    expect(vehicleGap(day, 'D', FROM + 60)).toEqual({ last: null, next: null })
  })
})

describe('pathBounds', () => {
  const round = (b: readonly number[] | null) => b && b.map(x => +x.toFixed(6))

  it('spans a bus\'s positions, across its trips', () => {
    expect(round(pathBounds(day, 'A'))).toEqual([-74, 40.7, -73.987, 40.71])
  })

  it('spans only those between two moments, when given', () => {
    expect(round(pathBounds(day, 'A', { from: FROM + 20, to: FROM + 105 }))).toEqual([-73.998, 40.7, -73.99, 40.71])
    expect(pathBounds(day, 'A', { from: FROM + 40, to: FROM + 90 })).toEqual(null)
    expect(pathBounds(day, 'D')).toEqual(null)
  })
})
