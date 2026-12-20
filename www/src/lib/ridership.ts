/** Riders by stop (`../../../ridership/stops.geojson`, from `ridership.py build`). Only the 2025 release is used here:
 *  Jersey City stops. The file's 2019 release covers Newark-area routes, and must not be mixed in. DOM-free. */
import type { Feature, FeatureCollection, Point } from 'geojson'

export const SOURCE = 'jc-2025-04'

/** Average per day; null: no figures for that day type */
export interface StopProps {
  source: string
  stop_code: string
  name: string
  street: string
  at: string
  dir: string
  wk: number | null
  wk_on: number | null
  wk_off: number | null
  sat: number | null
  sun: number | null
  /** [ons, offs] */
  routes: { route: string, wk: [number, number] | null }[]
}
export type Stop = Feature<Point, StopProps> & { id: number }
export type Stops = Omit<FeatureCollection<Point, StopProps>, 'features'> & { features: Stop[] }

/** This release's stops, with the numeric ids MapLibre needs for filtering */
export const jerseyCity = (all: FeatureCollection<Point, StopProps>): Stops => ({
  ...all,
  features: all.features.filter(f => f.properties.source === SOURCE).map((f, i) => ({ ...f, id: i })),
})

const SMALL = new Set(['at', 'of', 'the', 'and'])
const ORDINAL = /^\d+(st|nd|rd|th)$/
const ABBREVIATIONS = new Set(['jfk', 'mlk', 'nj', 'ny'])
/** "BERGEN AVE AT ACADEMY ST" → "Bergen Ave at Academy St" */
export const titleCase = (s: string): string => s.toLowerCase().split(' ').map((w, i) =>
  ABBREVIATIONS.has(w) ? w.toUpperCase()
    : i > 0 && SMALL.has(w) || ORDINAL.test(w) ? w
    : w.replace(/^\(?./, c => c.toUpperCase())).join(' ')

/** A stop's cross street, without the file's notes: "GROVE ST (100' E )" → "Grove St" */
export const crossStreet = (at: string): string => titleCase(at.replace(/\s*\(.*$/, '').replace(/^TRANS\. CTR\. /, 'TRANSIT CENTER '))

/** Weekday ons + offs per street, most first, each with its busiest stop */
export function byStreet(stops: Stops): { street: string, riders: number, stops: number, busiest: Stop }[] {
  const streets = new Map<string, Stop[]>()
  for (const s of stops.features) {
    if (!s.properties.wk) continue
    const held = streets.get(s.properties.street)
    if (held) held.push(s)
    else streets.set(s.properties.street, [s])
  }
  return [...streets.entries()].map(([street, list]) => ({
    street,
    riders: list.reduce((sum, s) => sum + s.properties.wk!, 0),
    stops: list.length,
    busiest: list.reduce((a, b) => b.properties.wk! > a.properties.wk! ? b : a),
  })).sort((a, b) => b.riders - a.riders)
}
