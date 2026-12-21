/** The route map's layout: one line per route, side by side where routes share a street, as on a subway map (and on
 *  bikejc's bike-bus map, whose offsets were set by hand). Built from the frequency map's segments (`corridors.ts`).
 *  DOM-free.
 *
 *  1. **One line per street.** The segments are directed; each direction of a two-way street is merged into the one
 *     drawn, and a one-way street is drawn on its own.
 *  2. **One drawing direction.** `line-offset` is to the right of the direction a line is drawn in, so every street is
 *     drawn heading between `BOUNDARY_DEG` and 180° past it. Along a street that stays inside that range, "right" stays
 *     on the same side, and routes keep their places.
 *  3. **Slots.** On each street, routes are ordered across it by which side of it the rest of the route lies on, so
 *     that a route turning off to the left already runs on the left.
 *  4. **The Lincoln Tunnel trunk.** Where `TRUNK_MIN` or more of the routes through the tunnel share a street, they're
 *     one line.
 *  5. **Colors.** Eight colors for about 100 routes: routes side by side get colors that stay apart for color-blind
 *     viewers too (`SAFE_PAIRS`), and routes sharing a street differ where possible. Route numbers on the lines carry
 *     identity; color only separates neighbors.
 *  6. **Width by riders.** Each line's riders on board, both directions together, from `riders_routes` (Jersey City's
 *     counts), at the frequency map's scale (`RIDERS_PER_PX`), so the two maps agree. Streets without counts get
 *     hairlines. */
import type { Feature, FeatureCollection, LineString, Point, Position } from 'geojson'
import { PERIODS, RIDERS_MIN_PX, RIDERS_PER_PX, ZOOM_SCALE, type Corridors, type Period, type RouteCounts, type Segment } from './corridors'

const { cos, hypot, max, PI } = Math

/** Streets are drawn heading from this bearing to 180° past it. 67° is the county's rarest street bearing (measured on
 *  the corridors: 6 km of street within 5° of it), so few streets wobble across it and swap their routes' sides. */
export const BOUNDARY_DEG = 67

/** Where this many Lincoln Tunnel routes share a street, they're one line. Measured: 14 or more on the helix, its
 *  approaches and 30th/31st St in Union City; 6 or fewer anywhere else. */
export const TRUNK_MIN = 10
export const TRUNK = 'NYC'
/** The trunk's line, in route widths */
export const TRUNK_WIDTH = 2.5

/** Pairs of `ROUTE_COLORS` slots that pass the dataviz validator's all-pairs color-blind (ΔE ≥ 8) and normal-vision
 *  (ΔE ≥ 15) floors in both themes (`--pairs all`, on `#ffffff` and `#1a1a2e`). Only these sit side by side, where
 *  the coloring can manage it. */
const SAFE_PAIRS: readonly [number, number][] = [
  [0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [0, 7], [1, 2], [1, 6], [2, 3], [2, 6], [3, 4], [3, 6], [4, 5], [4, 6], [5, 6], [6, 7],
]
export const N_COLORS = 8
const SAFE = new Set(SAFE_PAIRS.map(([a, b]) => a * N_COLORS + b))
export const safePair = (a: number, b: number): boolean => SAFE.has(Math.min(a, b) * N_COLORS + Math.max(a, b))

const LAT0 = 40.74
const M_PER_DEG_LAT = 111_045
const M_PER_DEG_LON = 111_320 * cos(LAT0 * PI / 180)
/** Local meters: x east, y north. Mercator is conformal, so directions here are directions on screen. */
const xy = ([lon, lat]: Position): [number, number] => [lon * M_PER_DEG_LON, lat * M_PER_DEG_LAT]

const bearingOf = (coords: Position[]): number => {
  const [x0, y0] = xy(coords[0])
  const [x1, y1] = xy(coords[coords.length - 1])
  return (Math.atan2(x1 - x0, y1 - y0) * 180 / PI + 360) % 360
}
/** Heading from `BOUNDARY_DEG` up to 180° past it */
export const canonical = (bearing: number): boolean => (bearing - BOUNDARY_DEG + 360) % 360 < 180

const lengthOf = (coords: Position[]): number => {
  let m = 0
  for (let i = 1; i < coords.length; i++) {
    const [ax, ay] = xy(coords[i - 1])
    const [bx, by] = xy(coords[i])
    m += hypot(bx - ax, by - ay)
  }
  return m
}

/** The point `f` of the way along, and the unit direction of the piece of line it's on (local meters) */
function along(coords: Position[], f: number): { at: Position, dir: [number, number] } {
  const target = lengthOf(coords) * f
  let m = 0
  for (let i = 1; i < coords.length; i++) {
    const [ax, ay] = xy(coords[i - 1])
    const [bx, by] = xy(coords[i])
    const d = hypot(bx - ax, by - ay)
    if (d === 0) continue
    if (m + d >= target || i === coords.length - 1) {
      const t = Math.min(1, (target - m) / d)
      const [lon0, lat0] = coords[i - 1]
      const [lon1, lat1] = coords[i]
      return { at: [lon0 + (lon1 - lon0) * t, lat0 + (lat1 - lat0) * t], dir: [(bx - ax) / d, (by - ay) / d] }
    }
    m += d
  }
  return { at: coords[0], dir: [1, 0] }
}

export const routeKey = (route: string): [number, string] => {
  const n = parseInt(route, 10)
  return [Number.isNaN(n) ? Infinity : n, route]
}
export const byRoute = (a: string, b: string): number => {
  const [na, sa] = routeKey(a)
  const [nb, sb] = routeKey(b)
  return na - nb || sa.localeCompare(sb)
}

/** A street as drawn: one or both directions' segments, merged */
export interface Street {
  /** The drawn segment's id */
  id: number
  /** Heading from `BOUNDARY_DEG` up to 180° past it */
  coords: Position[]
  /** Every segment merged into it (its own first) */
  members: number[]
  name: string | null
  inCounty: boolean
  length: number
  /** Each route's entries in the merged segments */
  routes: Map<string, RouteCounts[]>
}

/** Merge each two-way street's directions into one line, drawn in the canonical direction. */
export function streets(data: Corridors): Street[] {
  const byId = new Map(data.features.map(f => [f.id, f]))
  const isCanonical = new Map(data.features.map(f => [f.id, canonical(bearingOf(f.geometry.coordinates))]))
  // A segment heading the other way merges into its opposite, if that one is drawn
  const mergesInto = (f: Segment): number | null => {
    const opp = f.properties.opp
    return !isCanonical.get(f.id) && opp !== null && byId.has(opp) && isCanonical.get(opp) ? opp : null
  }
  const out = new Map<number, Street>()
  for (const f of data.features) {
    if (mergesInto(f) !== null) continue
    const coords = isCanonical.get(f.id) ? f.geometry.coordinates : [...f.geometry.coordinates].reverse()
    out.set(f.id, {
      id: f.id,
      coords,
      members: [f.id],
      name: f.properties.street,
      inCounty: f.properties.in_county,
      length: f.properties.length_m as number,
      routes: new Map(),
    })
  }
  for (const f of data.features) {
    const into = mergesInto(f) ?? f.id
    const street = out.get(into)!
    if (into !== f.id) street.members.push(f.id)
    for (const r of f.properties.routes) {
      const held = street.routes.get(r.route)
      if (held) held.push(r)
      else street.routes.set(r.route, [r])
    }
    street.name ??= f.properties.street
  }
  return [...out.values()]
}

/** The routes through the Lincoln Tunnel: those on the busiest segment, Port Authority's westbound approach */
export function tunnelRoutes(data: Corridors): Set<string> {
  const busiest = data.features.reduce((a, b) => b.properties.routes.length > a.properties.routes.length ? b : a)
  return new Set(busiest.properties.routes.map(r => r.route))
}

export interface PieceProps {
  /** A route, or `TRUNK` */
  route: string
  street: number
  name: string | null
  /** Any of its buses stop along here */
  stops: boolean
  /** Its slot's center across the street, in route widths (plus gaps) from the line: negative is left of the drawn
   *  direction, positive right */
  u: number
  /** Its slot's width, in route widths: 1, or `TRUNK_WIDTH` */
  w: number
  /** `ROUTE_COLORS` slot; -1 for the trunk */
  color: number
  /** How many lines share the street */
  n: number
  /** The street has rider counts (Jersey City's) */
  counted: boolean
  /** Weekday riders on board, both directions, where `counted` (0: none counted for this route) */
  riders?: number
  /** `riders` misses some: riders riding straight through Jersey City, or a direction without counts */
  atLeast?: true
  /** Sized by riders: width and offset (px) at each `ZOOM_SCALE` zoom, `rw13`, `ro13`, … */
  [byRiders: `rw${number}` | `ro${number}`]: number
}

export interface LabelProps {
  route: string
  text: string
  color: number
  /** Longer streets' labels win collisions */
  rank: number
  /** `text-offset` (ems) by zoom: for lines side by side, at each `ZOOMS` zoom (`o11` … `o17`), and sized by riders,
   *  at each `ZOOM_SCALE` zoom (`r10` …) */
  [offset: string]: unknown
}

export interface RouteInfo {
  route: string
  /** Where its buses say they're going, from its entries in the county */
  to: string[]
  /** Its streets in the county, most used first */
  streets: string[]
  /** Buses an hour each way at its busiest point in the county, by period */
  bph: Record<Period, number>
  /** For the trunk: the routes in it */
  members?: string[]
  /** `ROUTE_COLORS` slot; -1 for the trunk, and routes only ever drawn in it */
  color: number
  /** Its busiest street with rider counts */
  busiest?: { name: string | null, riders: number, atLeast: boolean }
}

export interface RouteMapData {
  pieces: FeatureCollection<LineString, PieceProps>
  labels: FeatureCollection<Point, LabelProps>
  routes: Map<string, RouteInfo>
  /** Most lines on one street */
  most: { n: number, name: string | null }
  hasRiders: boolean
}

/** Line width and gap (px) by zoom: the layer's paint expressions and the labels' offsets share them */
export const ZOOMS: readonly { zoom: number, width: number, gap: number }[] = [
  { zoom: 11, width: 1.4, gap: .5 },
  { zoom: 13, width: 2.4, gap: .8 },
  { zoom: 15, width: 3.6, gap: 1.2 },
  { zoom: 17, width: 5.5, gap: 1.6 },
]
/** Sized by riders, the gap between lines (px, times `ZOOM_SCALE`'s `k`) */
export const RIDERS_GAP_PX = .8
export const LABEL_PX = 10.5

/** Weekday riders on board each route, by segment id: `corridors.py riders`'s, for Jersey City */
function ridersBySegment(data: Corridors): Map<number, Map<string, { riders: number, atLeast: boolean }>> {
  const out = new Map<number, Map<string, { riders: number, atLeast: boolean }>>()
  for (const f of data.features) {
    if (f.properties.riders === undefined) continue
    out.set(f.id, new Map((f.properties.riders_routes ?? []).map(r => [r.route, { riders: r.riders, atLeast: !!r.at_least }])))
  }
  return out
}

const sum = (xs: Iterable<number>): number => { let s = 0; for (const x of xs) s += x; return s }

export function routeMap(data: Corridors, { trunkMin = TRUNK_MIN }: { trunkMin?: number } = {}): RouteMapData {
  const all = streets(data)
  const tunnel = tunnelRoutes(data)
  const hours = Object.fromEntries(PERIODS.map(p => [p, data.metadata.periods[p].end - data.metadata.periods[p].start])) as Record<Period, number>

  // Lines on each street: routes, with the tunnel's bundled where enough of them share it
  const lines = new Map<number, string[]>()
  for (const s of all) {
    const routes = [...s.routes.keys()]
    const inTunnel = routes.filter(r => tunnel.has(r))
    lines.set(s.id, inTunnel.length >= trunkMin ? [...routes.filter(r => !tunnel.has(r)), TRUNK] : routes)
  }
  const membersOf = (s: Street, line: string): string[] => line === TRUNK ? [...s.routes.keys()].filter(r => tunnel.has(r)) : [line]

  // Where each line is, on the whole: the length-weighted middle of its streets
  const middles = new Map<string, { x: number, y: number, m: number }>()
  for (const s of all) {
    const [x, y] = xy(along(s.coords, .5).at)
    for (const line of lines.get(s.id)!) {
      const held = middles.get(line) ?? { x: 0, y: 0, m: 0 }
      middles.set(line, { x: held.x + x * s.length, y: held.y + y * s.length, m: held.m + s.length })
    }
  }

  // Order each street's lines left to right (of the drawn direction), by which side of it the rest of each line lies
  const ordered = new Map<number, string[]>()
  for (const s of all) {
    const { at, dir: [dx, dy] } = along(s.coords, .5)
    const [mx, my] = xy(at)
    // Right of heading (dx, dy), with y north
    const side = (line: string): number => {
      const c = middles.get(line)!
      return (c.x / c.m - mx) * dy - (c.y / c.m - my) * dx
    }
    ordered.set(s.id, [...lines.get(s.id)!].sort((a, b) => side(a) - side(b) || byRoute(a, b)))
  }

  const colors = colorRoutes(all, ordered)

  const counts = ridersBySegment(data)
  const busiest = new Map<string, NonNullable<RouteInfo['busiest']>>()
  const pieces: Feature<LineString, PieceProps>[] = []
  const labels: Feature<Point, LabelProps>[] = []
  let most = { n: 0, name: null as string | null }
  for (const s of all) {
    const order = ordered.get(s.id)!
    if (s.inCounty && order.length > most.n) most = { n: order.length, name: s.name }
    const widths = order.map(line => line === TRUNK ? TRUNK_WIDTH : 1)
    const total = sum(widths)
    // Riders on board, both directions, where either has counts. A direction without them makes it a lower bound
    const counted = s.members.some(id => counts.has(id))
    const riders = order.map(line => {
      let n = 0
      let atLeast = s.members.some(id => !counts.has(id))
      for (const id of s.members) {
        for (const r of membersOf(s, line)) {
          const c = counts.get(id)?.get(r)
          if (c) { n += c.riders; atLeast ||= c.atLeast }
        }
      }
      return { n, atLeast }
    })
    // Sized by riders, at each zoom: thin where nothing was counted
    const sized = ZOOM_SCALE.map(([zoom, k]) => {
      const ws = riders.map(({ n }) => counted ? max(RIDERS_MIN_PX * k, k * n / RIDERS_PER_PX) : RIDERS_MIN_PX * k)
      const gap = RIDERS_GAP_PX * k
      let at = -(sum(ws) + gap * (ws.length - 1)) / 2
      const centers = ws.map(w => { const c = at + w / 2; at += w + gap; return c })
      return { zoom, ws, centers }
    })
    let start = 0
    order.forEach((line, i) => {
      const w = widths[i]
      const u = start + w / 2 - total / 2
      start += w
      const stops = membersOf(s, line).some(m => s.routes.get(m)!.some(e => e.stops))
      const { n, atLeast } = riders[i]
      if (counted && line !== TRUNK && n > (busiest.get(line)?.riders ?? -1)) busiest.set(line, { name: s.name, riders: n, atLeast })
      pieces.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: s.coords },
        properties: {
          route: line, street: s.id, name: s.name, stops, u, w, color: line === TRUNK ? -1 : colors.get(line)!, n: order.length, counted,
          ...counted ? { riders: n } : {},
          ...counted && atLeast ? { atLeast: true as const } : {},
          ...Object.fromEntries(sized.flatMap(({ zoom, ws, centers }) => [[`rw${zoom}`, ws[i]], [`ro${zoom}`, centers[i]]])),
        },
      })
      // A label per line on longer streets, staggered along it so neighbors' don't collide
      if (s.length < 200) return
      const { at, dir: [dx, dy] } = along(s.coords, (i + 1) / (order.length + 1))
      // Right of the drawn direction, on screen (y down)
      const [nx, ny] = [dy, dx]
      const offsets: Record<string, [number, number]> = {}
      for (const { zoom, width, gap } of ZOOMS) {
        const px = u * (width + gap)
        offsets[`o${zoom}`] = [nx * px / LABEL_PX, ny * px / LABEL_PX]
      }
      for (const { zoom, centers } of sized) offsets[`r${zoom}`] = [nx * centers[i] / LABEL_PX, ny * centers[i] / LABEL_PX]
      labels.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: at },
        properties: {
          route: line,
          text: line === TRUNK ? `Lincoln Tunnel\n${membersOf(s, line).length} routes` : line,
          color: line === TRUNK ? -1 : colors.get(line)!,
          rank: -s.length,
          ...offsets,
        },
      })
    })
  }

  return {
    pieces: { type: 'FeatureCollection', features: pieces },
    labels: { type: 'FeatureCollection', features: labels },
    routes: routeInfo(data, all, tunnel, colors, hours, busiest),
    most,
    hasRiders: counts.size > 0,
  }
}

/** Color each route so that neighbors (side by side on a street) are a `safePair`, and routes sharing a street differ,
 *  weighted by how far they run together. Greedy, busiest routes first, then a few passes of recoloring each route
 *  given the rest. Deterministic. */
export function colorRoutes(all: Street[], ordered: Map<number, string[]>): Map<string, number> {
  const neighbors = new Map<string, Map<string, number>>()
  const sharing = new Map<string, Map<string, number>>()
  const add = (to: Map<string, Map<string, number>>, a: string, b: string, m: number) => {
    for (const [x, y] of [[a, b], [b, a]]) {
      const held = to.get(x) ?? new Map<string, number>()
      held.set(y, (held.get(y) ?? 0) + m)
      to.set(x, held)
    }
  }
  const weight = new Map<string, number>()
  for (const s of all) {
    const order = ordered.get(s.id)!.filter(r => r !== TRUNK)
    for (const r of order) weight.set(r, (weight.get(r) ?? 0) + s.length)
    for (let i = 0; i < order.length; i++) {
      for (let j = i + 1; j < order.length; j++) add(j === i + 1 ? neighbors : sharing, order[i], order[j], s.length)
    }
  }
  const routes = [...weight.keys()].sort((a, b) => weight.get(b)! - weight.get(a)! || byRoute(a, b))
  const colors = new Map<string, number>()
  const used = new Array<number>(N_COLORS).fill(0)
  const cost = (r: string, c: number): number => {
    let total = 0
    for (const [s, m] of neighbors.get(r) ?? []) {
      const sc = colors.get(s)
      if (sc === undefined) continue
      total += m * (sc === c ? 10 : safePair(sc, c) ? 0 : 3)
    }
    for (const [s, m] of sharing.get(r) ?? []) if (colors.get(s) === c) total += m
    return total
  }
  const best = (r: string): number => {
    let pick = 0
    let pickCost = Infinity
    for (let c = 0; c < N_COLORS; c++) {
      const k = cost(r, c)
      if (k < pickCost || (k === pickCost && used[c] < used[pick])) [pick, pickCost] = [c, k]
    }
    return pick
  }
  for (const r of routes) {
    const c = best(r)
    colors.set(r, c)
    used[c]++
  }
  for (let pass = 0; pass < 8; pass++) {
    let changed = false
    for (const r of routes) {
      const was = colors.get(r)!
      colors.delete(r)
      used[was]--
      const c = cost(r, was) <= cost(r, best(r)) ? was : best(r)
      colors.set(r, c)
      used[c]++
      if (c !== was) changed = true
    }
    if (!changed) break
  }
  return colors
}

function routeInfo(
  data: Corridors,
  all: Street[],
  tunnel: Set<string>,
  colors: Map<string, number>,
  hours: Record<Period, number>,
  busiest: Map<string, NonNullable<RouteInfo['busiest']>>,
): Map<string, RouteInfo> {
  const info = new Map<string, { to: Set<string>, streets: Map<string, number>, bph: Record<Period, number> }>()
  const of = (route: string) => {
    let held = info.get(route)
    if (!held) info.set(route, held = { to: new Set(), streets: new Map(), bph: { am: 0, md: 0, pm: 0, ev: 0 } })
    return held
  }
  for (const f of data.features) {
    if (!f.properties.in_county) continue
    for (const r of f.properties.routes) {
      const held = of(r.route)
      held.to.add(r.to)
      for (const p of PERIODS) held.bph[p] = max(held.bph[p], (Number(r[p]) || 0) / hours[p])
    }
  }
  for (const s of all) {
    if (!s.inCounty || !s.name) continue
    for (const route of s.routes.keys()) {
      const held = of(route)
      held.streets.set(s.name, (held.streets.get(s.name) ?? 0) + s.length)
    }
  }
  const out = new Map<string, RouteInfo>()
  for (const [route, { to, streets, bph }] of info) {
    out.set(route, {
      route,
      to: [...to].sort(),
      streets: [...streets].sort((a, b) => b[1] - a[1]).map(([name]) => name),
      bph,
      // -1: only ever drawn in the trunk
      color: colors.get(route) ?? -1,
      busiest: busiest.get(route),
    })
  }
  // The trunk: every tunnel route's buses together, at Port Authority
  const members = [...tunnel].sort(byRoute)
  const approach = data.features.reduce((a, b) => b.properties.routes.length > a.properties.routes.length ? b : a)
  out.set(TRUNK, {
    route: TRUNK,
    to: ['New York (Port Authority Bus Terminal)'],
    streets: ['Lincoln Tunnel and its approaches', '30th and 31st Streets, Union City'],
    bph: Object.fromEntries(PERIODS.map(p => [p, sum(approach.properties.routes.map(r => (Number(r[p]) || 0) / hours[p]))])) as Record<Period, number>,
    members,
    color: -1,
  })
  return out
}
