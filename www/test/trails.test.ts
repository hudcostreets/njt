import { describe, expect, it } from 'vitest'
import type { Hour } from '../src/lib/replay'
import { someTrails, trailsAt, type Trails } from '../src/lib/trails'

const FROM = 1_800_000_000

/** Tracks heading east at a steady speed, a point every `step` seconds: 0.001° of longitude per point */
function hour(tracks: { vehicle: string, route?: string, start: number, points: number, step?: number, mph: number }[]): Hour {
  const offsets = new Uint32Array(tracks.length + 1)
  tracks.forEach(({ points }, i) => { offsets[i + 1] = offsets[i] + points })
  const n = offsets[tracks.length]
  const [times, positions, speeds] = [new Float32Array(n), new Float64Array(2 * n), new Float32Array(n)]
  tracks.forEach(({ start, points, step = 10, mph }, i) => {
    for (let k = 0; k < points; k++) {
      const p = offsets[i] + k
      times[p] = start + step * k
      positions.set([0.001 * (start / step + k), 40], 2 * p)
      speeds[p] = mph
    }
  })
  return {
    from: FROM, vehicles: tracks.map(t => t.vehicle), routes: tracks.map(t => t.route ?? '1'), starts: tracks.map(() => '08:00:00'), trips: tracks.map(() => null),
    offsets, times, positions, speeds, bins: new Uint8Array(n),
  }
}

/** Each trail: its track, and each point's longitude, how far along it is, and the point its color comes from */
const view = ({ starts, positions, along, points, tracks }: Trails) => Array.from(tracks, (track, i) => ({
  track,
  points: Array.from({ length: starts[i + 1] - starts[i] }, (_, j) => {
    const p = starts[i] + j
    return [+positions[2 * p].toFixed(9), +along[p].toFixed(6), points[p]]
  }),
}))

describe('trails', () => {
  // At 12 mph, `REF_MPH`, every span gives the same trail: 30 seconds, back from the bus at 45 s to 15 s
  const steady = hour([{ vehicle: 'A', start: 0, points: 7, mph: 12 }])
  const thirty = [{ track: 0, points: [[0.0045, 0, 4], [0.004, 0.166667, 4], [0.003, 0.5, 3], [0.002, 0.833333, 2], [0.0015, 1, 1]] }]

  it('runs back from the bus for its seconds, at the reference speed, in any span', () => {
    for (const span of ['time', 'mid', 'distance'] as const) {
      expect(view(trailsAt(steady, FROM + 45, { seconds: 30, span }))).toEqual(thirty)
    }
  })

  it('shortens a faster bus\'s trail in time: in proportion to its speed by distance, by its square root between', () => {
    // Twice as fast by distance, or four times as fast between, ages a trail twice as fast: 15 seconds of it
    const fifteen = [{ track: 0, points: [[0.0045, 0, 4], [0.004, 0.333333, 4], [0.003, 1, 3]] }]
    expect(view(trailsAt(hour([{ vehicle: 'A', start: 0, points: 7, mph: 24 }]), FROM + 45, { seconds: 30, span: 'distance' }))).toEqual(fifteen)
    expect(view(trailsAt(hour([{ vehicle: 'A', start: 0, points: 7, mph: 48 }]), FROM + 45, { seconds: 30, span: 'mid' }))).toEqual(fifteen)
    // By time, speed doesn't matter
    expect(view(trailsAt(hour([{ vehicle: 'A', start: 0, points: 7, mph: 48 }]), FROM + 45, { seconds: 30, span: 'time' }))).toEqual(thirty)
  })

  it('goes on along the same bus\'s earlier track, the gap between them counting as time', () => {
    // Track 0 ends at 20 s and track 1 starts at 30. Going twice `REF_MPH`, by distance, a trail ages twice as fast but
    // through the gap as by time: back from 45 s, 30 s of trail along track 1, 10 s of gap, then 20 s along track 0
    const two = hour([{ vehicle: 'A', start: 0, points: 3, mph: 24 }, { vehicle: 'A', start: 30, points: 4, mph: 24 }])
    expect(view(trailsAt(two, FROM + 45, { seconds: 60, span: 'distance' }))).toEqual([
      { track: 1, points: [[0.0045, 0, 4], [0.004, 0.166667, 4], [0.003, 0.5, 3]] },
      { track: 0, points: [[0.002, 0.666667, 2], [0.001, 1, 1]] },
    ])
    // Another bus's earlier track is its own, gone 25 s, as by time; and the later one's trail fades out by its start
    const other = hour([{ vehicle: 'A', start: 0, points: 3, mph: 24 }, { vehicle: 'B', start: 30, points: 4, mph: 24 }])
    expect(view(trailsAt(other, FROM + 45, { seconds: 60, span: 'distance' }))).toEqual([
      { track: 1, points: [[0.0045, 0, 4], [0.004, 0.333333, 4], [0.003, 1, 3]] },
      { track: 0, points: [[0.002, 0.416667, 2], [0.001, 0.75, 1], [0.00025, 1, 0]] },
    ])
  })

  it('fades out by its end, however short it\'s cut: by its track\'s start, or by what a track file holds', () => {
    // A bus that started reporting 15 s ago, with a minute of trail to go
    expect(view(trailsAt(hour([{ vehicle: 'A', start: 30, points: 4, mph: 12 }]), FROM + 45, { seconds: 60, span: 'time' }))).toEqual([
      { track: 0, points: [[0.0045, 0, 1], [0.004, 0.333333, 1], [0.003, 1, 0]] },
    ])
    // Ten minutes of trail, but no further back than five (`MAX_TRAIL_S`): from 950 s to 650
    expect(view(trailsAt(hour([{ vehicle: 'A', start: 0, points: 11, step: 100, mph: 12 }]), FROM + 950, { seconds: 600, span: 'time' }))).toEqual([
      { track: 0, points: [[0.0095, 0, 9], [0.009, 0.166667, 9], [0.008, 0.5, 8], [0.007, 0.833333, 7], [0.0065, 1, 6]] },
    ])
  })

  it('keeps only the tracks asked for, alone or after the fact', () => {
    const routes = hour([{ vehicle: 'A', route: '1', start: 0, points: 7, mph: 12 }, { vehicle: 'B', route: '2', start: 0, points: 7, mph: 12 }])
    const both = trailsAt(routes, FROM + 45, { seconds: 30, span: 'time' })
    expect(view(both).map(t => t.track)).toEqual([1, 0])
    // The same positions, the second track's points
    const two = [{ track: 1, points: thirty[0].points.map(([lon, along, point]) => [lon, along, point + 7]) }]
    expect(view(trailsAt(routes, FROM + 45, { seconds: 30, span: 'time', keep: i => routes.routes[i] === '2' }))).toEqual(two)
    expect(view(someTrails(both, i => routes.routes[i] === '2'))).toEqual(two)
  })
})
