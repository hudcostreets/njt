/**
 * Following one bus (`/replay`'s `f`): where it is at a moment, across its trips. A vehicle's tracks in an hour are
 * consecutive and in time order (as `headsAt` and `trailsAt` rely on), so finding it means finding its stretch of
 * tracks, then where it is along them. An hour's file also holds the minutes either side of it (`LEAD_S`, `TAIL_S`), so
 * the hour a moment is in is the only one it needs; the vehicle's id is what carries over from one hour to the next.
 */
import { headsAt } from 'tk-replay'
import type { Bounds } from './inView'
import type { Hour } from './replay'

const { max, min } = Math

/** `vehicle`'s tracks in `hour`, `[first, end)`; null if it has none */
export function tracksOf({ vehicles }: Pick<Hour, 'vehicles'>, vehicle: string): [first: number, end: number] | null {
  const first = vehicles.indexOf(vehicle)
  if (first < 0) return null
  let end = first + 1
  while (end < vehicles.length && vehicles[end] === vehicle) end++
  return [first, end]
}

/** Where a bus is */
export interface Sighting {
  /** The track it's on (its route and trip), and the point it last passed (its speed) */
  track: number
  point: number
  position: [lng: number, lat: number]
}

/**
 * Where `vehicle` is at `t` (epoch seconds), exactly as the map draws it (`headsAt`, with its `hold`); null if it isn't
 * on the road then. Should two of its tracks overlap, the later one: its newer trip
 */
export function vehicleAt(hour: Hour, vehicle: string, t: number, hold = 0): Sighting | null {
  const range = tracksOf(hour, vehicle)
  if (!range) return null
  const [first, end] = range
  // Its tracks alone: `offsets` index into the whole hour's points
  const at = headsAt({ ...hour, offsets: hour.offsets.subarray(first, end + 1), vehicles: hour.vehicles.slice(first, end) }, t, undefined, hold)
  if (!at.count) return null
  const i = at.count - 1
  return { track: first + at.paths[i], point: at.vertices[i], position: [at.positions[2 * i], at.positions[2 * i + 1]] }
}

/**
 * When `vehicle` was last on the road, up to `t`, and is next on it after `t`, in `hour`: epoch seconds, or null for
 * neither. For saying how long it's been gone, while it is
 */
export function vehicleGap(hour: Hour, vehicle: string, t: number): { last: number | null, next: number | null } {
  const { from, offsets, times } = hour
  const range = tracksOf(hour, vehicle)
  let [last, next] = [-Infinity, Infinity]
  if (range) {
    const s = t - from
    for (let i = range[0]; i < range[1]; i++) {
      const [a, b] = [offsets[i], offsets[i + 1] - 1]
      if (b < a) continue
      if (times[a] > s) next = min(next, times[a])
      else last = max(last, min(times[b], s))
    }
  }
  return { last: last === -Infinity ? null : from + last, next: next === Infinity ? null : from + next }
}

/** The area `vehicle`'s positions in `hour` cover, between `from` and `to` (epoch seconds) when given; null for none */
export function pathBounds(hour: Hour, vehicle: string, { from = -Infinity, to = Infinity }: { from?: number, to?: number } = {}): Bounds | null {
  const { offsets, times, positions } = hour
  const range = tracksOf(hour, vehicle)
  if (!range) return null
  const [s0, s1] = [from - hour.from, to - hour.from]
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity]
  for (let k = offsets[range[0]]; k < offsets[range[1]]; k++) {
    if (times[k] < s0 || times[k] > s1) continue
    const [x, y] = [positions[2 * k], positions[2 * k + 1]]
    ;[w, s, e, n] = [min(w, x), min(s, y), max(e, x), max(n, y)]
  }
  return w === Infinity ? null : [w, s, e, n]
}
