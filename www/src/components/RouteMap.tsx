import { useEffect, useMemo, useRef, useState } from 'react'
import type * as maplibregl from 'maplibre-gl'
import type { DataDrivenPropertyValueSpecification, ExpressionSpecification, FilterSpecification } from 'maplibre-gl'
import type { FeatureCollection, Polygon } from 'geojson'
import type { LLZ } from 'use-prms'
import { createMap } from '../lib/basemap'
import { focusToZoom } from '../lib/focusToZoom'
import type { Mode, Palette } from '../lib/palette'
import { ZOOM_SCALE } from '../lib/corridors'
import { LABEL_PX, N_COLORS, TRUNK, ZOOMS, type PieceProps, type RouteMapData } from '../lib/routeMap'
import { RouteCard } from './RouteCard'

const { max, min } = Math

/** Side by side, or each on the street's line (overlapping) */
export type Layout = 'side' | 'overlap'
/** Every route the same width, or by riders on board */
export type Width = 'same' | 'riders'

interface Look { layout: Layout, width: Width, palette: Palette, route: string | null }

type Expr = ExpressionSpecification
type NumberExpr = DataDrivenPropertyValueSpecification<number>
const LINES = ['routes', 'routes-express']

// Every route the same width: `ZOOMS`' widths, interpolated linearly
const byZoom = (make: (z: typeof ZOOMS[number]) => unknown): Expr =>
  ['interpolate', ['linear'], ['zoom'], ...ZOOMS.flatMap(z => [z.zoom, make(z)])] as unknown as Expr
// By riders: widths and offsets `routeMap` worked out at each of the frequency map's zooms, interpolated as it does
const byScale = (make: (zoom: number) => unknown): Expr =>
  ['interpolate', ['exponential', 1.4], ['zoom'], ...ZOOM_SCALE.flatMap(([zoom]) => [zoom, make(zoom)])] as unknown as Expr

const lineWidth = ({ width }: Look, extra = 0): NumberExpr => width === 'riders'
  ? byScale(zoom => ['+', extra, ['get', `rw${zoom}`]])
  : byZoom(z => ['+', extra, ['-', ['*', ['get', 'w'], z.width + z.gap], z.gap]])
const lineOffset = ({ layout, width }: Look): NumberExpr => layout === 'overlap' ? 0
  : width === 'riders' ? byScale(zoom => ['get', `ro${zoom}`]) : byZoom(z => ['*', ['get', 'u'], z.width + z.gap])
type OffsetExpr = DataDrivenPropertyValueSpecification<[number, number]>
const labelOffset = ({ layout, width }: Look): OffsetExpr => layout === 'overlap' ? ['literal', [0, 0]] as unknown as OffsetExpr
  : width === 'riders'
    ? byScale(zoom => ['array', 'number', 2, ['get', `r${zoom}`]]) as unknown as OffsetExpr
    : byZoom(z => ['array', 'number', 2, ['get', `o${z.zoom}`]]) as unknown as OffsetExpr

/** A route's color, by its `color` slot (-1: the trunk) */
const colorOf = (colors: readonly string[], trunk: string): Expr =>
  ['match', ['get', 'color'], ...Array.from({ length: N_COLORS }, (_, i) => [i, colors[i]]).flat(), trunk] as unknown as Expr
const dimmed = (route: string | null, on: NumberExpr, off: number): NumberExpr => route === null ? on : ['case', ['==', ['get', 'route'], route], on, off] as NumberExpr
// By riders, streets without counts are faded
const shown = ({ width }: Look): NumberExpr => width === 'riders' ? ['case', ['get', 'counted'], 1, .4] as NumberExpr : 1

function draw(map: maplibregl.Map, look: Look) {
  const { palette, route } = look
  for (const id of LINES) {
    map.setPaintProperty(id, 'line-width', lineWidth(look))
    map.setPaintProperty(id, 'line-offset', lineOffset(look))
    map.setPaintProperty(id, 'line-color', colorOf(palette.routes, palette.trunk))
    map.setPaintProperty(id, 'line-opacity', dimmed(route, shown(look), .16))
    // Overlapping, the thinnest on top, so that it shows
    map.setLayoutProperty(id, 'line-sort-key', look.width === 'riders' ? ['-', 0, ['coalesce', ['get', 'riders'], 0]] : ['-', 0, ['get', 'w']])
  }
  map.setPaintProperty('routes-casing', 'line-width', lineWidth(look, 2))
  map.setPaintProperty('routes-casing', 'line-offset', lineOffset(look))
  map.setPaintProperty('routes-casing', 'line-opacity', dimmed(route, .9, .1))
  map.setLayoutProperty('route-labels', 'text-offset', labelOffset(look))
  map.setPaintProperty('route-labels', 'text-color', colorOf(palette.routeInk, palette.trunkInk))
  map.setPaintProperty('route-labels', 'text-halo-color', colorOf(palette.routes, palette.trunk))
  map.setPaintProperty('route-labels', 'text-opacity', dimmed(route, 1, .15))
}

function addLayers(map: maplibregl.Map, data: RouteMapData, county: FeatureCollection<Polygon>, palette: Palette, label: string | undefined) {
  map.addSource('county', { type: 'geojson', data: {
    type: 'Feature',
    properties: {},
    geometry: { type: 'Polygon', coordinates: [[[-76, 39], [-72, 39], [-72, 42], [-76, 42], [-76, 39]], county.features[0].geometry.coordinates[0]] },
  } })
  map.addSource('pieces', { type: 'geojson', data: data.pieces, tolerance: .2 })
  map.addSource('route-labels', { type: 'geojson', data: data.labels })
  map.addLayer({ id: 'outside', type: 'fill', source: 'county', paint: { 'fill-color': palette.fade, 'fill-opacity': .5, 'fill-antialias': false } }, label)
  map.addLayer({ id: 'county-line', type: 'line', source: 'county', paint: { 'line-color': palette.border, 'line-width': 1.2, 'line-opacity': .8 } }, label)
  // One band under each street's lines, so the gaps between them read as gaps. Dashes: passing without stopping (the
  // trunk stays solid, as one line for routes that do both)
  map.addLayer({ id: 'routes-casing', type: 'line', source: 'pieces', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': palette.fade } }, label)
  map.addLayer({ id: 'routes-express', type: 'line', source: 'pieces', filter: ['all', ['!', ['get', 'stops']], ['!=', ['get', 'route'], TRUNK]] as FilterSpecification, layout: { 'line-join': 'round' }, paint: { 'line-dasharray': [2.2, 1.1] } }, label)
  map.addLayer({ id: 'routes', type: 'line', source: 'pieces', filter: ['any', ['get', 'stops'], ['==', ['get', 'route'], TRUNK]] as FilterSpecification, layout: { 'line-cap': 'round', 'line-join': 'round' } }, label)
  // Route numbers: shields in the route's color, on its line
  map.addLayer({ id: 'route-labels', type: 'symbol', source: 'route-labels', minzoom: 12, layout: {
    'text-field': ['get', 'text'],
    'text-font': ['Noto Sans Bold'],
    'text-size': LABEL_PX,
    'text-padding': 1,
    'symbol-sort-key': ['get', 'rank'],
    'text-rotation-alignment': 'viewport',
  }, paint: { 'text-halo-width': 2.4 } })
}

/** The street under the pointer, as `RouteCard` describes it */
export type Here = Pick<PieceProps, 'name' | 'counted' | 'riders' | 'atLeast'>
/** What's under the pointer, or pinned by a click */
interface Hovered { route: string, here: Here | null, point: { x: number, y: number } }
interface Picked extends Hovered { pinned: boolean }

export function RouteMap({ data, county, layout, width, mode, palette, llz, onMove, route, onRoute }: {
  data: RouteMapData
  county: FeatureCollection<Polygon>
  layout: Layout
  width: Width
  mode: Mode
  palette: Palette
  llz: LLZ
  onMove: (llz: LLZ) => void
  /** Pinned in the URL */
  route: string | null
  onRoute: (route: string | null) => void
}) {
  const container = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const [hover, setHover] = useState<Hovered | null>(null)
  const [focused, setFocused] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)

  const picked: Picked | null = route !== null && data.routes.has(route)
    ? { route, here: hover?.route === route ? hover.here : null, point: hover?.route === route ? hover.point : { x: 16, y: 16 }, pinned: true }
    : hover && { ...hover, pinned: false }
  const look = useMemo((): Look => ({ layout, width, palette, route: picked?.route ?? null }), [layout, width, palette, picked?.route])
  const latest = useRef({ look, mode, llz, onMove, onRoute, pinned: route !== null })
  useEffect(() => { latest.current = { look, mode, llz, onMove, onRoute, pinned: route !== null } })

  const setMode = useRef<ReturnType<typeof createMap>['setMode'] | null>(null)
  useEffect(() => {
    const { llz, mode } = latest.current
    const created = createMap({
      container: container.current!,
      llz,
      mode,
      onStyle: (map, firstLabel) => {
        addLayers(map, data, county, latest.current.look.palette, firstLabel)
        draw(map, latest.current.look)
      },
      onMove: llz => latest.current.onMove(llz),
    })
    const { map } = created
    mapRef.current = map
    setMode.current = created.setMode
    map.on('error', e => { if (!map.isStyleLoaded()) setFailed(e.error.message) })
    map.on('idle', () => setFailed(null))

    // The nearest route to the pointer, searching outward, and the street it's on (if the pointer is on its line)
    const find = ({ x, y }: maplibregl.Point, reach: number[]): Omit<Hovered, 'point'> | null => {
      if (!map.getLayer('routes')) return null
      for (const r of reach) {
        const hits = map.queryRenderedFeatures([[x - r, y - r], [x + r, y + r]], { layers: [...LINES, 'route-labels'] })
        if (!hits.length) continue
        const route = String(hits[0].properties.route)
        const line = hits.find(h => h.layer.id !== 'route-labels' && h.properties.route === route)
        const here = line ? line.properties as PieceProps : null
        return { route, here: here && { name: here.name, counted: here.counted, riders: here.riders, atLeast: here.atLeast } }
      }
      return null
    }
    map.on('mousemove', e => {
      const hit = find(e.point, [1, 3, 6])
      map.getCanvas().style.cursor = hit ? 'pointer' : ''
      setHover(hit && { ...hit, point: e.point })
    })
    map.on('mouseout', () => setHover(null))
    map.on('click', e => {
      const hit = find(e.point, [1, 3, 6, 12])
      if (hit) setHover({ ...hit, point: e.point })
      latest.current.onRoute(hit?.route ?? null)
    })
    const { stop: stopFocus } = focusToZoom(map, container.current!.parentElement!, setFocused)
    return () => {
      stopFocus()
      setFocused(false)
      mapRef.current = null
      map.remove()
    }
  }, [data, county])

  useEffect(() => {
    if (setMode.current?.(mode)) return
    const map = mapRef.current
    if (map?.getLayer('route-labels')) draw(map, look)
  }, [look, mode])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') latest.current.onRoute(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Beside the pointer, on whichever side has room
  const px = picked?.point.x
  const py = picked?.point.y
  useEffect(() => {
    const box = card.current
    const frame = container.current
    if (!box || !frame || px === undefined || py === undefined) return
    const left = px + 18 + box.offsetWidth > frame.clientWidth - 8 ? px - 18 - box.offsetWidth : px + 18
    box.style.left = `${max(8, left)}px`
    box.style.top = `${max(8, min(py - 24, frame.clientHeight - box.offsetHeight - 8))}px`
  }, [px, py, picked?.route])

  const info = picked ? data.routes.get(picked.route) : undefined
  return (
    <div className={focused ? 'bus-map focused' : 'bus-map'}>
      <div ref={container} className="canvas" role="application" aria-label="Map of every bus route in Hudson County, side by side" />
      {failed && <p className="map-error" role="alert">The background map didn&rsquo;t load ({failed}).</p>}
      {picked && info && (
        <aside ref={card} className={`segment-card${picked.pinned ? ' pinned' : ''}`} aria-live="polite">
          <RouteCard info={info} here={picked.here} width={width} palette={palette} pinned={picked.pinned} onClose={() => onRoute(null)} trunk={picked.route === TRUNK} />
        </aside>
      )}
    </div>
  )
}
