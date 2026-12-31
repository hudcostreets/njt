/** What a map view shows: its area, and the routes with buses in it, for the color key */
import type { LLZ } from 'use-prms'
import type { Hour } from './replay'

const { atan, log, PI, sinh, tan } = Math

/** West, south, east, north */
export type Bounds = readonly [w: number, s: number, e: number, n: number]

/** MapLibre's world, at zoom 0, in CSS pixels */
const TILE = 512

/** The area a `width` by `height` map shows, centered on `llz` (Web Mercator, as MapLibre draws it, unrotated) */
export function boundsOf({ lat, lng, zoom }: LLZ, width: number, height: number): Bounds {
  const world = TILE * 2 ** zoom
  const x = (lng + 180) / 360 * world
  const y = (1 - log(tan(PI / 4 + lat * PI / 360)) / PI) / 2 * world
  const lngAt = (x: number) => x / world * 360 - 180
  const latAt = (y: number) => atan(sinh(PI * (1 - 2 * y / world))) * 180 / PI
  return [lngAt(x - width / 2), latAt(y + height / 2), lngAt(x + width / 2), latAt(y - height / 2)]
}

/** What `width` by `height` maps at `zoom` show, centered anywhere in `[w, s, e, n]`: e.g. along a followed bus's path */
export function boundsAround([w, s, e, n]: Bounds, zoom: number, width: number, height: number): Bounds {
  const [west, south] = boundsOf({ lat: s, lng: w, zoom }, width, height)
  const [, , east, north] = boundsOf({ lat: n, lng: e, zoom }, width, height)
  return [west, south, east, north]
}

/**
 * The routes with a bus inside `bounds` at some point in `hour`: between `from` and `to` (epoch seconds), when given,
 * and only `route`, when given
 */
export function routesIn(hour: Hour, [w, s, e, n]: Bounds, { from = -Infinity, to = Infinity, route = null }: {
  from?: number
  to?: number
  route?: string | null
} = {}): Set<string> {
  const { offsets, times, positions, routes } = hour
  const [t0, t1] = [from - hour.from, to - hour.from]
  const found = new Set<string>()
  for (let i = 0; i + 1 < offsets.length; i++) {
    const r = routes[i]
    if (found.has(r) || (route !== null && r !== route)) continue
    for (let k = offsets[i]; k < offsets[i + 1]; k++) {
      if (times[k] < t0 || times[k] > t1) continue
      const [x, y] = [positions[2 * k], positions[2 * k + 1]]
      if (x >= w && x <= e && y >= s && y <= n) {
        found.add(r)
        break
      }
    }
  }
  return found
}
