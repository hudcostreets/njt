/** DRAFT BRT lines (`brt/lines.geojson`, from `brt.py build`). DOM-free. */
import type { Feature, FeatureCollection, LineString, Point } from 'geojson'
import type { Mode } from './palette'
import type { Period, PeriodMeta } from './corridors'

/** Stopping buses an hour along a line in one direction, length-weighted over the corridor segments on it */
export interface PeriodService { avg: number, p10: number, p90: number, max: number }
export type DirService = { coverage: number } & Record<Period, PeriodService>

export interface LineProps {
  kind: 'line'
  id: string
  name: string
  color: Slot
  why: string
  pieces: { route: string, direction: number, shape_id: string, trips: number }[]
  from: string
  to: string
  streets: string[]
  length_m: number
  /** `fwd`: the direction the line is drawn in; `back`: the other. Null: no corridor segment that way. */
  service: { fwd: DirService | null, back: DirService | null }
  /** Routes on the corridor segments along the line, and the share of its length each runs */
  routes: { route: string, name: string, share: number, md_bph: number }[]
  /** Routes that run at least `main_share` of it: the ones its riders are counted on */
  main_routes: string[]
  /** Jersey City only: weekday ons + offs of `main_routes` at stops on the line; `jc_m`, the stretch they're on */
  riders: { wk: number, all_routes_wk: number, stops: number, jc_m: number }
  stations: number
  /** Midday stopping buses an hour in each `profile_step_m`, each direction */
  profile: { fwd: number | null, back: number | null }[]
}

export interface StationProps {
  kind: 'station'
  line: string
  index: number
  name: string
  stop_codes: string[]
  /** Weekday ons + offs on all routes, where counted (Jersey City) */
  riders: number | null
  buses: number
  all_buses: number
  at_m: number
}

export interface AlsoStreet {
  street: string
  note: string
  md_bph: number
  md_bph_max: number
  length_m: number
  /** Null: no stop counts on it (outside Jersey City) */
  jc_riders_wk: number | null
}

export interface BrtMeta {
  draft: true
  feed_version: string
  service_day: string
  service_day_label: string
  periods: Record<Period, PeriodMeta>
  riders_source: string
  near_m: number
  spacing_mi: [number, number]
  main_share: number
  profile_step_m: number
  also: AlsoStreet[]
}

/** Where the page loads the lines from: one file, outside the bundle, under the page's own path, so that the page
 *  and its data can be gated (or moved) together. `vite.config.ts` serves and emits it. */
export const BRT_DATA = '/brt/lines.geojson'

export type Line = Feature<LineString, LineProps>
export type Station = Feature<Point, StationProps>
export type Brt = Omit<FeatureCollection<LineString | Point, LineProps | StationProps>, 'features'> & {
  features: (Line | Station)[]
  metadata: BrtMeta
}

export const lines = (brt: Brt): Line[] => brt.features.filter((f): f is Line => f.properties.kind === 'line')

/** The dataviz skill's categorical hues, each stepped for its mode's surface */
export const SLOTS = {
  blue: { light: '#257de0', dark: '#338ced' },
  orange: { light: '#f47230', dark: '#e76624' },
  aqua: { light: '#00b894', dark: '#00a888' },
  green: { light: '#008a17', dark: '#0aac23' },
  violet: { light: '#6a4ce2', dark: '#9887ef' },
  red: { light: '#ec4647', dark: '#eb6263' },
} as const
export type Slot = keyof typeof SLOTS
export const lineColor = (slot: Slot, mode: Mode): string => SLOTS[slot][mode]

const M_PER_MI = 1609.344
export const miles = (m: number, digits = 1): string => `${(m / M_PER_MI).toFixed(digits)} mi`
export const thousands = (n: number): string => n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)

/** "6–11" from a period's 10th-90th percentiles over both directions, rounded */
export function typicalRange(service: LineProps['service'], period: Period): string | null {
  const dirs = [service.fwd, service.back].filter(d => d !== null)
  if (!dirs.length) return null
  const lo = Math.round(Math.min(...dirs.map(d => d[period].p10)))
  const hi = Math.round(Math.max(...dirs.map(d => d[period].p90)))
  return lo === hi ? String(lo) : `${lo}–${hi}`
}
