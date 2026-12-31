/** Playing back an hour of bus movement (`../../../workers/lib/tracks.ts`): where each bus is, and how fast it's going */
import { meters, type DecodedTracks } from '../../../workers/lib/tracks'
import { SPEEDS, speedBin } from './speeds'
import type { TrailFade, TrailSpan } from './trails'

export { SPEEDS, speedBin }

const { max, min, round } = Math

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

/** What `/api/tracks` returns */
export interface TracksIndex {
  hours: {
    /** Epoch seconds */
    start: number
    /** Average buses on the road in each five minutes; null where nothing was captured, or not yet */
    buses: (number | null)[]
    /** While the hour is still going: its newest positions' time, epoch seconds. Its file grows every five minutes. */
    until?: number
    /** The builder's revision the file was made with (`njt-tracks`' `TRACKS_REV`); a rebuild with a newer one changes it */
    rev?: number
  }[]
}

export const HOUR_S = 3600
export const BIN_S = 300

/** What the buses' colors show: their speed, their kind of service (`SERVICES`), or their route (`routeHues.ts`) */
export type ColorBy = 'speed' | 'service' | 'route'
export const COLOR_BYS: readonly ColorBy[] = ['speed', 'service', 'route']

/** What the buses' colors show, or none: plain, white on a dark map and black on a light one */
export type BusColors = ColorBy | 'plain'
export const BUS_COLORS: readonly BusColors[] = [...COLOR_BYS, 'plain']

/** What the trails' colors show: the same as the buses' (gray, under plain buses), another `ColorBy`, none (gray), or no trails */
export type TrailColors = 'buses' | ColorBy | 'gray' | 'off'
export const TRAIL_COLORS: readonly TrailColors[] = ['buses', ...COLOR_BYS, 'gray', 'off']

/** How a bus is drawn: a dot, or a dot with a point toward where it's heading */
export type BusShape = 'dot' | 'arrow'
export const BUS_SHAPES: readonly BusShape[] = ['dot', 'arrow']

/**
 * How long trails are, for a bus going `REF_MPH` (`trails.ts`): `auto` scales with the replay's speed, so that they
 * cover about a second and a half on screen; otherwise minutes, up to the five a track file holds before its hour
 * (`LEAD_S`). Faster and slower buses' trails are longer and shorter, by `TrailSpan`
 */
export const TRAIL_LENGTHS = ['auto', '1', '2', '3', '5'] as const
export type TrailLength = typeof TRAIL_LENGTHS[number]

/** How the replay draws its buses and trails (`c`, `bs`, `tr`, `tl`, `ts` and `tf` in its URL) */
export interface MapStyle {
  busColors: BusColors
  busShape: BusShape
  trailColors: TrailColors
  trailLength: TrailLength
  trailSpan: TrailSpan
  trailFade: TrailFade
}
/** Each knob's default, left out of URLs */
export const MAP_STYLE: MapStyle = { busColors: 'speed', busShape: 'dot', trailColors: 'buses', trailLength: 'auto', trailSpan: 'mid', trailFade: 'even' }

/** What a style colors the buses and the trails by: null for plain buses; `gray` or `off` (no trails) for trails */
export function schemes({ busColors, trailColors }: Pick<MapStyle, 'busColors' | 'trailColors'>): { bus: ColorBy | null, trail: ColorBy | 'gray' | 'off' } {
  const bus = busColors === 'plain' ? null : busColors
  return { bus, trail: trailColors === 'buses' ? bus ?? 'gray' : trailColors }
}

/** The color schemes a style shows, each once, for its keys: the buses', then the trails' */
export function keyed(style: Pick<MapStyle, 'busColors' | 'trailColors'>): { colorBy: ColorBy, of: 'buses' | 'trails' | null }[] {
  const { bus, trail } = schemes(style)
  const trailBy = trail === 'gray' || trail === 'off' ? null : trail
  if (bus && trailBy && bus !== trailBy) return [{ colorBy: bus, of: 'buses' }, { colorBy: trailBy, of: 'trails' }]
  const one = bus ?? trailBy
  return one ? [{ colorBy: one, of: null }] : []
}

/**
 * Kinds of service, as NJ TRANSIT numbers its routes: the 100s run to New York, 1–99 are local routes around Newark and
 * Jersey City (with Newark's GO buses), and the rest serve other parts of the state. Three, as more hues than that can't
 * all be told apart on a map (`palette.services`); `routeHues.ts`' `SERIES` splits them finer
 */
export const SERVICES = ['To New York (100s)', 'Local (1–99)', 'Other routes'] as const
export function serviceOf(route: string): number {
  const m = route.match(/^(?:go)?(\d+)$/i)
  if (!m) return 2
  const n = Number(m[1])
  return n >= 100 && n < 200 ? 0 : n < 100 ? 1 : 2
}

/** Where a hover or click on the timeline lands, by default: on the quarter hour */
export const SNAP_S = 15 * 60
/**
 * The time `frac` of the way along a timeline from `start` to `end` (epoch seconds), snapped to the quarter hour, or with
 * `exact` (holding Alt) to the minute; at most `end`'s last minute
 */
export function scrubTime(frac: number, start: number, end: number, exact = false): number {
  const step = exact ? 60 : SNAP_S
  return min(end - 60, start + round(max(0, min(1, frac)) * (end - start) / step) * step)
}
export const hourOf = (t: number): number => Math.floor(t / HOUR_S) * HOUR_S

/** A bus's speed, as its card and label put it: `12 mph`, or `Waiting` */
export const speedText = (bin: number, mph: number): string => bin === PARKED ? 'Waiting' : bin < SPEEDS.length ? `${round(mph)} mph` : ''

/** The counts, by the start of their five minutes */
export function coverage({ hours }: TracksIndex): Map<number, number> {
  return new Map(hours.flatMap(({ start, buses }) => buses.flatMap((n, i): [number, number][] => n === null ? [] : [[start + i * BIN_S, n]])))
}

/** Hours still going, by their start: when each one's file was last added to (`until`) */
/**
 * Each hour's version, for its URL: while it's still going, its newest positions' time; after, the revision it was built
 * with. A cache then never serves an hour's older file, whether it grew or was rebuilt.
 */
export const versions = ({ hours }: TracksIndex): Map<number, string> =>
  new Map(hours.flatMap(({ start, until, rev }): [number, string][] =>
    until !== undefined ? [[start, `${until}`]] : rev !== undefined ? [[start, `r${rev}`]] : []))

/** The end of everything there is to replay, epoch seconds: the end of the newest five minutes; null for nothing */
export function newestCovered(covered: Map<number, number>): number | null {
  let last: number | null = null
  for (const start of covered.keys()) last = start
  return last === null ? null : last + BIN_S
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
