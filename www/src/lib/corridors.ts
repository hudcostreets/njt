/** The frequency map's data (`../../../corridors/corridors.geojson`, from `corridors.py build`). DOM-free. */
import type { Feature, FeatureCollection, LineString } from 'geojson'

export type Period = 'am' | 'md' | 'pm' | 'ev'
export const PERIODS: readonly Period[] = ['am', 'md', 'pm', 'ev']
export type ColorBy = 'headway' | 'mix' | 'speed'

export interface PeriodMeta { label: string, start: number, end: number }

export interface RouteCounts {
  route: string
  to: string
  /** Buses per period (`am`), and only those stopping nearby (`am_s`) */
  [count: string]: string | number
}

/** One route's share of a segment's riders on board */
export interface RiderRoute {
  route: string
  riders: number
  /** Buses a weekday, in April 2025 */
  trips: number
  /** The route passes through Jersey City, and riders riding straight through weren't counted */
  at_least?: true
}

export interface SegmentProps {
  street: string | null
  from: string | null
  to: string | null
  near: string | null
  dir: string
  in_county: boolean
  /** The same street's other direction, by feature id */
  opp: number | null
  routes: RouteCounts[]
  /** Average weekday riders on board, all day, from Jersey City's April 2025 stop counts (`corridors.py riders`). Only on segments those counts cover */
  riders?: number
  /** `riders` misses some route's riders riding straight through Jersey City, so it's a lower bound */
  riders_at_least?: boolean
  riders_routes?: RiderRoute[]
  /** Routes here in April 2025 whose riders weren't counted: a few of the buses, at most */
  riders_uncounted?: string[]
  /** `{period}_{measure}[_s]`: see `measure` */
  [key: string]: unknown
}

export type Segment = Feature<LineString, SegmentProps> & { id: number }

export interface CorridorsMeta {
  feed_version: string
  service_day_label: string
  bus_trips_in_county: number
  routes_in_county: number
  periods: Record<Period, PeriodMeta>
  near_stop_m: number
  frequent_min: number
  /** Where `riders` comes from; absent if `corridors.py riders` hasn't run */
  riders?: { source: string, schedule: string, service_day: string, routes: string[], uncounted_stops: string[], units: string }
  /** Where `{period}_mph` comes from; absent if `speeds.py build` hasn't run */
  speeds?: { source: string, days: string[], units: string, min_runs: number, passes: number }
}

export type Corridors = Omit<FeatureCollection<LineString, SegmentProps>, 'features'> & { features: Segment[], metadata: CorridorsMeta }

export interface View { period: Period, stopping: boolean }

interface Measures {
  /** Buses in the period */
  n: number
  /** Buses per hour */
  bph: number
  /** Minutes between buses, if evenly spaced; null without buses */
  hw: number | null
  /** The evenly spaced headway that would give the schedule's real average wait */
  shw: number | null
  /** The busiest route, and its share of the buses */
  top: string
  share: number
  mix: 'one' | 'dominant' | 'shared' | 'adds-up' | null
}

/** Average mph of the buses that passed in the period, stops included (`speeds.py`); null if too few did */
export const mph = (p: SegmentProps, period: Period): number | null => (p[`${period}_mph`] as number | null | undefined) ?? null
/** How many buses that average is from */
export const runs = (p: SegmentProps, period: Period): number => (p[`${period}_runs`] as number | undefined) ?? 0

export const key = (name: keyof Measures, { period, stopping }: View): string => `${period}_${name}${stopping ? '_s' : ''}`

export const measure = <K extends keyof Measures>(p: SegmentProps, name: K, view: View): Measures[K] =>
  p[key(name, view)] as Measures[K]

/** Headway buckets, most frequent first. Colors are in `palette.ts`. */
export const BUCKETS = [
  { max: 5, label: '5 min or better', short: '≤5 min', width: 6.5 },
  { max: 10, label: '5 to 10 min', short: '≤10', width: 5 },
  { max: 15, label: '10 to 15 min', short: '≤15', width: 3.6 },
  { max: 30, label: '15 to 30 min', short: '≤30', width: 2.3 },
  { max: Infinity, label: 'Over 30 min', short: '>30', width: 1.4 },
] as const

export const bucketIndex = (hw: number): number => BUCKETS.findIndex(b => hw <= b.max)

/** Line widths' scale `k` by zoom (1 at zoom 13), interpolated exponentially (base 1.4): the frequency map's and the
 *  route map's riders lines share it, so they agree */
export const ZOOM_SCALE: readonly (readonly [zoom: number, k: number])[] = [[10, .55], [13, 1], [17, 2.6]]
/** Riders lines: 1 px wide per this many weekday riders on board, times `k` */
export const RIDERS_PER_PX = 500
/** Riders lines are at least this many px wide, times `k` */
export const RIDERS_MIN_PX = 1.5

export const MIXES = [
  { ids: ['one', 'dominant'], label: 'One route runs ⅔ or more of the buses' },
  { ids: ['shared'], label: 'Shared; one route alone comes every 15 min' },
  { ids: ['adds-up'], label: 'Shared; 15 min or better only combined' },
] as const
export const RARE_LABEL = 'Over 15 min apart, even combined'

const clock = (h: number): string => String((h + 11) % 12 + 1)
export const hours = ({ start, end }: PeriodMeta): string => `${clock(start)}–${clock(end)} ${end <= 12 ? 'am' : 'pm'}`

/** Data is to 0.1 min, so seconds are only good to the nearest 5 */
export const minutes = (m: number | null): string =>
  m === null ? '–' : m < 1 ? `${Math.round(m * 12) * 5} sec` : `${m >= 10 ? Math.round(m) : m} min`
export const perHour = (n: number): string => `${n} ${n === 1 ? 'bus' : 'buses'} an hour`
/** "AM peak", but "midday" */
export const periodPhrase = ({ label }: PeriodMeta): string => label.endsWith('peak') ? label : label.toLowerCase()

export const titleOf = (p: SegmentProps): string => p.street ?? (p.near ? `Near ${p.near}` : 'Express road, no bus stops')
export const extent = (p: SegmentProps): string | null => !p.from ? null : p.from === p.to ? `At ${p.from}` : `${p.from} to ${p.to}`

/** Each street and direction at its busiest point in the county, busiest first, if a bus stops there at least every
 *  15 min. */
export function busiestStreets(data: Corridors, view: View, maxHeadway = 15): Segment[] {
  const best = new Map<string, Segment>()
  for (const f of data.features) {
    const p = f.properties
    const hw = measure(p, 'hw', view)
    if (!p.street || !p.in_county || !p[`${view.period}_n_s`] || hw === null || hw > maxHeadway) continue
    const id = `${p.street}|${p.dir}`
    const held = best.get(id)
    if (!held || measure(p, 'n', view) > measure(held.properties, 'n', view)) best.set(id, f)
  }
  return [...best.values()].sort((a, b) => measure(b.properties, 'n', view) - measure(a.properties, 'n', view))
}

export interface SlowStreet {
  street: string
  dir: string
  /** Average mph over the street's timed segments: their length over the time a bus takes on them */
  mph: number
  /** Length of those segments */
  meters: number
  /** Its slowest segment */
  slowest: Segment
}

/** Each street and direction in the county, averaged over the segments where a bus comes at least every
 *  `maxHeadway` minutes and has a speed, slowest first. Streets with less than `minMeters` of those are left out. */
export function slowestStreets(data: Corridors, view: View, maxHeadway = 15, minMeters = 800): SlowStreet[] {
  const streets = new Map<string, { meters: number, hours: number, slowest: Segment }>()
  for (const f of data.features) {
    const p = f.properties
    const v = mph(p, view.period)
    const hw = measure(p, 'hw', view)
    if (!p.street || !p.in_county || v === null || hw === null || hw > maxHeadway) continue
    const length = p.length_m as number
    const id = `${p.street}|${p.dir}`
    const held = streets.get(id)
    if (!held) streets.set(id, { meters: length, hours: length / v, slowest: f })
    else {
      held.meters += length
      held.hours += length / v
      if (v < mph(held.slowest.properties, view.period)!) held.slowest = f
    }
  }
  return [...streets.entries()]
    .filter(([, s]) => s.meters >= minMeters)
    .map(([id, s]) => {
      const [street, dir] = id.split('|')
      return { street, dir, mph: s.meters / s.hours, meters: s.meters, slowest: s.slowest }
    })
    .sort((a, b) => a.mph - b.mph)
}

/** "Dec 21–23, 2026" for a run of days; else how many, and the first and last ("3 weekdays, Dec 21 to Dec 28, 2026") */
export function daysText(days: readonly string[]): string {
  const at = (d: string) => new Date(`${d}T12:00:00Z`)
  const first = at(days[0]), last = at(days[days.length - 1])
  const md = (d: Date) => `${d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })} ${d.getUTCDate()}`
  const [y0, y1] = [first.getUTCFullYear(), last.getUTCFullYear()]
  if (days.length === 1) return `${md(first)}, ${y1}`
  const run = days.every((d, i) => i === 0 || at(d).getTime() - at(days[i - 1]).getTime() === 864e5)
  if (run && first.getUTCMonth() === last.getUTCMonth() && y0 === y1) return `${md(first)}–${last.getUTCDate()}, ${y1}`
  const span = `${md(first)}${y0 === y1 ? '' : `, ${y0}`} to ${md(last)}, ${y1}`
  return run ? span : `${days.length} weekdays, ${span}`
}

/** One decimal under 10 mph, whole numbers above */
export const mphText = (v: number | null): string => v === null ? '–' : `${v < 10 ? v.toFixed(1) : Math.round(v)} mph`

export function mixText(f: Segment, view: View, frequentMin: number): string {
  const top = measure(f.properties, 'top', view)
  const share = Math.round(measure(f.properties, 'share', view) * 100)
  const mix = measure(f.properties, 'mix', view)
  switch (mix) {
    case 'one': return `Only route ${top} runs here.`
    case 'dominant': return `Mostly one route: the ${top} runs ${share}% of these buses.`
    case 'adds-up': return `Frequent only when added up: no single route comes every ${frequentMin} min or better.`
    case 'shared': return `Several routes share it; the biggest, the ${top}, runs ${share}%.`
    default: throw new Error(`Unknown mix ${mix} on segment ${f.id}`)
  }
}
