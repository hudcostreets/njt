/** Playing back an hour of bus movement (`../../../workers/lib/tracks.ts`): where each bus is, and how fast it's going */
import { meters, type DecodedTracks } from '../../../workers/lib/tracks'

const { max, min } = Math

/** Slowest first; mph */
export const SPEEDS = [
  { max: 6, label: 'Under 6 mph' },
  { max: 12, label: '6 to 12' },
  { max: 25, label: '12 to 25' },
  { max: Infinity, label: 'Over 25' },
] as const
/** Index after `SPEEDS`': waiting at a terminal, say */
export const PARKED = SPEEDS.length

const MPH = 2.23694
/** A report can be several seconds off, so speeds are averaged over this long */
const SPEED_WINDOW_S = 90
const PARKED_WINDOW_S = 300
const PARKED_M = 40

export interface Hour extends DecodedTracks {
  /** mph, at each point */
  speeds: Float32Array
  /** Index into `SPEEDS`, or `PARKED`, at each point */
  bins: Uint8Array
}

export const speedBin = (mph: number): number => SPEEDS.findIndex(s => mph < s.max)

/** Adds speeds to what `decodeTracks` returns */
export function withSpeeds(tracks: DecodedTracks): Hour {
  const { offsets, times, positions } = tracks
  const speeds = new Float32Array(times.length)
  const bins = new Uint8Array(times.length)
  const miles = new Float64Array(times.length)
  for (let i = 0; i + 1 < offsets.length; i++) {
    const [a, b] = [offsets[i], offsets[i + 1]]
    for (let k = a + 1; k < b; k++) {
      miles[k] = miles[k - 1] + meters([0, positions[2 * k - 1], positions[2 * k - 2]], [0, positions[2 * k + 1], positions[2 * k]])
    }
    /** Meters from the track's start by time `t`; `k` is a point at or before it */
    const along = (t: number, k: number): number => {
      while (k + 2 < b && times[k + 1] < t) k++
      const f = (t - times[k]) / (times[k + 1] - times[k])
      return miles[k] + max(0, min(1, f)) * (miles[k + 1] - miles[k])
    }
    // Trailing points, so that each window is found from the last one
    let slow = a
    let long = a
    for (let k = a; k < b; k++) {
      const moved = (window: number, from: number): [meters: number, seconds: number, from: number] => {
        const [t0, t1] = [max(times[a], times[k] - window / 2), min(times[b - 1], times[k] + window / 2)]
        while (from + 2 < b && times[from + 1] < t0) from++
        return [along(t1, from) - along(t0, from), t1 - t0, from]
      }
      const near = moved(SPEED_WINDOW_S, slow)
      slow = near[2]
      const far = moved(PARKED_WINDOW_S, long)
      long = far[2]
      speeds[k] = near[0] / near[1] * MPH
      bins[k] = far[0] < PARKED_M && far[1] >= PARKED_WINDOW_S / 2 ? PARKED : speedBin(speeds[k])
    }
  }
  return { ...tracks, speeds, bins }
}

export interface Heads {
  count: number
  /** Which track each bus is on, and the point it last passed; only the first `count` are current */
  tracks: Uint32Array
  points: Uint32Array
  /** lon, lat, lon, lat… */
  positions: Float64Array
}

/**
 * Where every bus is at `t` (epoch seconds). Writes into `heads` when given one for the same hour.
 *
 * `hold`: seconds a bus stays where it last reported, when it has no report after `t` yet. Live, the newest reports are
 * the end of every track, and a bus that misses one would otherwise vanish until the next.
 */
export function headsAt(hour: Hour, t: number, heads?: Heads, hold = 0): Heads {
  const { from, offsets, times, positions } = hour
  const n = offsets.length - 1
  const out = heads?.tracks.length === n ? heads : { count: 0, tracks: new Uint32Array(n), points: new Uint32Array(n), positions: new Float64Array(2 * n) }
  const s = t - from
  let count = 0
  for (let i = 0; i < n; i++) {
    let lo = offsets[i]
    let hi = offsets[i + 1] - 1
    if (s < times[lo]) continue
    if (s >= times[hi]) {
      // A track that runs on to the next trip's first point ends where that one starts, so isn't held
      if (s - times[hi] >= hold || (i + 1 < n && hour.vehicles[i + 1] === hour.vehicles[i] && s >= times[offsets[i + 1]])) continue
      out.tracks[count] = i
      out.points[count] = hi
      out.positions[2 * count] = positions[2 * hi]
      out.positions[2 * count + 1] = positions[2 * hi + 1]
      count++
      continue
    }
    while (hi - lo > 1) {
      const mid = (lo + hi) >>> 1
      if (times[mid] <= s) lo = mid
      else hi = mid
    }
    const f = (s - times[lo]) / (times[hi] - times[lo])
    out.tracks[count] = i
    out.points[count] = lo
    out.positions[2 * count] = positions[2 * lo] + f * (positions[2 * hi] - positions[2 * lo])
    out.positions[2 * count + 1] = positions[2 * lo + 1] + f * (positions[2 * hi + 1] - positions[2 * lo + 1])
    count++
  }
  out.count = count
  return out
}

/** The newest report in `hour` (epoch seconds); null if it has none */
export function newest({ from, offsets, times }: Hour): number | null {
  let last = -Infinity
  for (let i = 1; i < offsets.length; i++) if (offsets[i] > offsets[i - 1]) last = max(last, times[offsets[i] - 1])
  return last === -Infinity ? null : from + last
}

/** What `/api/tracks` returns */
export interface TracksIndex {
  hours: {
    /** Epoch seconds */
    start: number
    /** Average buses on the road in each five minutes; null where nothing was captured */
    buses: (number | null)[]
  }[]
}

export const HOUR_S = 3600
export const BIN_S = 300
export const hourOf = (t: number): number => Math.floor(t / HOUR_S) * HOUR_S

/** The counts, by the start of their five minutes */
export function coverage({ hours }: TracksIndex): Map<number, number> {
  return new Map(hours.flatMap(({ start, buses }) => buses.flatMap((n, i): [number, number][] => n === null ? [] : [[start + i * BIN_S, n]])))
}

/** `t`, or if nothing was captured then, when capture next resumes; null if it doesn't */
export function nextCovered(covered: Map<number, number>, t: number): number | null {
  if (covered.has(Math.floor(t / BIN_S) * BIN_S)) return t
  // `Map`s keep insertion order, and the index is in time order
  for (const start of covered.keys()) if (start > t) return start
  return null
}

/** Where to start: 7am on the newest day that has an hour or more of data after it, or that day's first data */
export function defaultStart(covered: Map<number, number>, dayStart: (t: number) => number): number | null {
  const starts = [...covered.keys()]
  if (!starts.length) return null
  const last = starts[starts.length - 1]
  const morning = dayStart(last) + 7 * HOUR_S
  return nextCovered(covered, last >= morning + HOUR_S ? morning : max(starts[0], morning - 24 * HOUR_S))
}
