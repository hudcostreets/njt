import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type * as maplibregl from 'maplibre-gl'
import type { DataDrivenPropertyValueSpecification, ExpressionSpecification, FilterSpecification } from 'maplibre-gl'
import type { FeatureCollection, Polygon } from 'geojson'
import type { LLZ } from 'use-prms'
import { BUCKETS, key, MIXES, RIDERS_MIN_PX, RIDERS_PER_PX, ZOOM_SCALE, type ColorBy, type Corridors, type Segment, type View } from '../lib/corridors'
import { createMap } from '../lib/basemap'
import { SPEEDS } from '../lib/speeds'
import { focusToZoom } from '@rdub/deck-map'
import type { Mode, Palette } from '../lib/palette'
import type { Stop, Stops } from '../lib/ridership'
import { SegmentCard } from './SegmentCard'
import { StopCard } from './StopCard'

const LINES = ['bus', 'bus-express']
const { max, min } = Math

/** Which layers to draw */
export type Show = 'buses' | 'riders' | 'both'

interface Look { view: View, colorBy: ColorBy, palette: Palette, frequentMin: number, show: Show }

type NumberExpr = DataDrivenPropertyValueSpecification<number>

// Layer styling for the current period, count and colors
const headway = (view: View): ExpressionSpecification => ['coalesce', ['get', key('hw', view)], 9999]
const step = (view: View, values: readonly unknown[]): ExpressionSpecification =>
  ['step', headway(view), values[0], ...BUCKETS.slice(0, -1).flatMap((b, i) => [b.max + .001, values[i + 1]])] as unknown as ExpressionSpecification
const atZoom = (make: (k: number) => ExpressionSpecification): NumberExpr =>
  ['interpolate', ['exponential', 1.4], ['zoom'], ...ZOOM_SCALE.flatMap(([zoom, k]) => [zoom, make(k)])] as unknown as NumberExpr
const width = (view: View, extra = 0) => atZoom(k => step(view, BUCKETS.map(b => b.width * k + extra)))
// Each direction sits to the right of the street's centerline, as traffic does
const offset = (view: View) => atZoom(k => step(view, BUCKETS.map(b => b.width * k / 2 + .6)))
// Average speed, slowest first; segments without one (too few buses timed) are gray
const speedColor = ({ view, palette }: Look): ExpressionSpecification =>
  ['step', ['coalesce', ['get', `${view.period}_mph`], -1], palette.rare,
    0, palette.speeds[0], ...SPEEDS.slice(0, -1).flatMap((s, i) => [s.max, palette.speeds[i + 1]])] as unknown as ExpressionSpecification
const color = (look: Look): ExpressionSpecification => {
  const { view, colorBy, palette, frequentMin } = look
  if (colorBy === 'speed') return speedColor(look)
  return colorBy === 'mix'
    ? ['case', ['>', headway(view), frequentMin], palette.rare,
      ['match', ['get', key('mix', view)], ...MIXES.flatMap((m, i) => [[...m.ids], palette.mix[i]]), palette.rare]] as unknown as ExpressionSpecification
    : step(view, palette.ramp)
}

// Riders on board: width is proportional to riders, down to a hairline; each direction sits right of the centerline, as the buses do
const ridersPx = (k: number): ExpressionSpecification => ['max', RIDERS_MIN_PX * k, ['*', k / RIDERS_PER_PX, ['get', 'riders']]]
const ridersWidth = (extra = 0) => atZoom(k => ['+', extra, ridersPx(k)])
const ridersOffset = atZoom(k => ['+', .6, ['/', ridersPx(k), 2]])

function draw(map: maplibregl.Map, look: Look) {
  const { view, show } = look
  for (const id of [...LINES, 'bus-casing', 'bus-arrows']) map.setLayoutProperty(id, 'visibility', show === 'riders' ? 'none' : 'visible')
  map.setLayoutProperty('riders', 'visibility', show === 'riders' ? 'visible' : 'none')
  if (map.getLayer('stops')) map.setLayoutProperty('stops', 'visibility', show === 'buses' ? 'none' : 'visible')
  const running: FilterSpecification = ['>', ['get', key('n', view)], 0]
  const stops = (op: '>' | '=='): FilterSpecification => [op, ['get', `${view.period}_n_s`], 0] as FilterSpecification
  map.setFilter('bus', ['all', running, stops('>')] as FilterSpecification)
  map.setFilter('bus-express', ['all', running, stops('==')] as FilterSpecification)
  map.setFilter('bus-arrows', ['all', running, ['<=', headway(view), 15]] as FilterSpecification)
  for (const layer of LINES) {
    map.setPaintProperty(layer, 'line-color', color(look))
    map.setPaintProperty(layer, 'line-width', width(view))
    map.setPaintProperty(layer, 'line-offset', offset(view))
    map.setLayoutProperty(layer, 'line-sort-key', ['get', key('n', view)])
  }
  map.setFilter('bus-casing', running)
  map.setPaintProperty('bus-casing', 'line-width', width(view, 2.4))
  map.setPaintProperty('bus-casing', 'line-offset', offset(view))
  map.setPaintProperty('bus-hover', 'line-width', show === 'riders' ? ridersWidth(7) : width(view, 7))
  map.setPaintProperty('bus-hover', 'line-offset', show === 'riders' ? ridersOffset : offset(view))
  map.setLayoutProperty('bus-arrows', 'icon-offset', step(view, BUCKETS.map(b => ['literal', [0, b.width * .9 + .8]])))
}

function arrowImage(stroke: string): ImageData {
  const ctx = new OffscreenCanvas(20, 20).getContext('2d')!
  ctx.strokeStyle = stroke
  ctx.lineWidth = 3.4
  ctx.lineCap = ctx.lineJoin = 'round'
  ctx.stroke(new Path2D('M6 3 L14 10 L6 17'))
  return ctx.getImageData(0, 0, 20, 20)
}

function addLayers(map: maplibregl.Map, data: Corridors, county: FeatureCollection<Polygon>, palette: Palette, label: string | undefined) {
  // Fade everything outside the county
  map.addSource('county', { type: 'geojson', data: {
    type: 'Feature',
    properties: {},
    geometry: { type: 'Polygon', coordinates: [[[-76, 39], [-72, 39], [-72, 42], [-76, 42], [-76, 39]], county.features[0].geometry.coordinates[0]] },
  } })
  map.addSource('bus', { type: 'geojson', data, tolerance: .2 })
  map.addImage('bus-arrow', arrowImage(palette.surface), { pixelRatio: 2 })
  map.addLayer({ id: 'outside', type: 'fill', source: 'county', paint: { 'fill-color': palette.fade, 'fill-opacity': .5, 'fill-antialias': false } }, label)
  map.addLayer({ id: 'county-line', type: 'line', source: 'county', paint: { 'line-color': palette.border, 'line-width': 1.2, 'line-opacity': .8 } }, label)
  // Sets the buses apart from the roads they're on
  map.addLayer({ id: 'bus-casing', type: 'line', source: 'bus', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': palette.fade, 'line-opacity': .8 } }, label)
  map.addLayer({ id: 'bus-hover', type: 'line', source: 'bus', filter: ['==', ['id'], -1], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': palette.hover } }, label)
  map.addLayer({ id: 'riders', type: 'line', source: 'bus', filter: ['has', 'riders'], layout: { 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['get', 'riders'] }, paint: {
    'line-color': palette.ridersLine,
    'line-width': ridersWidth(),
    'line-offset': ridersOffset,
  } }, label)
  map.addLayer({ id: 'bus-express', type: 'line', source: 'bus', layout: { 'line-join': 'round' }, paint: { 'line-dasharray': [2.2, 1.1] } }, label)
  map.addLayer({ id: 'bus', type: 'line', source: 'bus', layout: { 'line-cap': 'round', 'line-join': 'round' } }, label)
  map.addLayer({ id: 'bus-arrows', type: 'symbol', source: 'bus', minzoom: 14, layout: {
    'symbol-placement': 'line',
    'symbol-spacing': 90,
    'icon-image': 'bus-arrow',
    'icon-size': ['interpolate', ['linear'], ['zoom'], 14, .8, 17, 1.6],
    'icon-rotation-alignment': 'map',
    'icon-allow-overlap': true,
    'icon-ignore-placement': true,
  } }, label)
}

// Circle area is proportional to riders
const radius = (extra = 0): NumberExpr => {
  const at = (k: number): ExpressionSpecification => ['+', extra, ['max', 1.5, ['*', k, ['sqrt', ['coalesce', ['get', 'wk'], 0]]]]]
  return ['interpolate', ['exponential', 1.4], ['zoom'], 10, at(.16), 13, at(.4), 17, at(1.3)]
}

function addStops(map: maplibregl.Map, stops: Stops, palette: Palette) {
  map.addSource('stops', { type: 'geojson', data: stops })
  map.addLayer({ id: 'stops-hover', type: 'circle', source: 'stops', filter: ['==', ['id'], -1], paint: { 'circle-color': palette.hover, 'circle-radius': radius(4) } })
  map.addLayer({ id: 'stops', type: 'circle', source: 'stops',
    // Small circles on top, so big ones can't hide them
    layout: { 'circle-sort-key': ['-', 0, ['coalesce', ['get', 'wk'], 0]] },
    paint: { 'circle-color': palette.riders, 'circle-opacity': .85, 'circle-stroke-color': palette.surface, 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 11, .4, 13, 1], 'circle-radius': radius() },
  })
}

/** What's under the pointer (`point`: px within the map), or pinned by a click */
interface Picked { kind: 'segment' | 'stop', id: number, point: { x: number, y: number }, pinned: boolean }

export function BusMap({ data, stops, county, view, colorBy, show, mode, palette, llz, onMove, focus }: {
  data: Corridors
  /** Null until loaded */
  stops: Stops | null
  county: FeatureCollection<Polygon>
  view: View
  colorBy: ColorBy
  show: Show
  mode: Mode
  palette: Palette
  llz: LLZ
  onMove: (llz: LLZ) => void
  /** Fly to and pin this; a new object each time, so asking twice works */
  focus: { segment: Segment } | { stop: Stop } | null
}) {
  const container = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const [picked, setPicked] = useState<Picked | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [focused, setFocused] = useState(false)
  const byId = useMemo(() => new Map(data.features.map(f => [f.id, f])), [data])

  // What the map's own callbacks need, without rebuilding the map when it changes
  const look = useMemo((): Look => ({ view, colorBy, palette, frequentMin: data.metadata.frequent_min, show }), [view, colorBy, palette, data, show])
  const latest = useRef({ look, mode, llz, onMove, stops, pinned: false })
  useEffect(() => { latest.current = { look, mode, llz, onMove, stops, pinned: !!picked?.pinned } })

  const setMode = useRef<ReturnType<typeof createMap>['setMode'] | null>(null)
  useEffect(() => {
    const { llz, mode } = latest.current
    const created = createMap({
      container: container.current!,
      llz,
      mode,
      onStyle: (map, firstLabel) => {
        const { look, stops } = latest.current
        addLayers(map, data, county, look.palette, firstLabel)
        if (stops) addStops(map, stops, look.palette)
        draw(map, look)
      },
      onMove: llz => latest.current.onMove(llz),
    })
    const { map } = created
    mapRef.current = map
    setMode.current = created.setMode
    map.on('error', e => { if (!map.isStyleLoaded()) setFailed(e.error.message) })
    map.on('idle', () => setFailed(null))

    // The nearest line to the pointer, searching outward
    const find = ({ x, y }: maplibregl.Point, reach: number[]): Pick<Picked, 'kind' | 'id'> | null => {
      if (!map.getLayer('bus')) return null
      const layers = [...map.getLayer('stops') ? ['stops'] : [], ...LINES, 'riders']
      for (const r of reach) {
        const hits = map.queryRenderedFeatures([[x - r, y - r], [x + r, y + r]], { layers })
        const hit = hits.find(h => h.layer.id === 'stops') ?? hits[0]
        if (hit) return { kind: hit.layer.id === 'stops' ? 'stop' : 'segment', id: Number(hit.id) }
      }
      return null
    }
    map.on('mousemove', e => {
      const { pinned } = latest.current
      const hit = find(e.point, pinned ? [2, 6] : [1, 4, 8])
      map.getCanvas().style.cursor = hit ? 'pointer' : ''
      if (!pinned) setPicked(hit && { ...hit, point: e.point, pinned: false })
    })
    map.on('mouseout', () => { if (!latest.current.pinned) setPicked(null) })
    map.on('click', e => {
      const hit = find(e.point, [1, 4, 8, 14])
      setPicked(hit && { ...hit, point: e.point, pinned: true })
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
    const map = mapRef.current
    // A new mode rebuilds the layers, via `onStyle`
    if (setMode.current?.(mode)) return
    if (map?.getLayer('bus-arrows')) draw(map, look)
  }, [look, mode])

  useEffect(() => {
    const map = mapRef.current
    if (!stops || !map?.getLayer('bus') || map.getLayer('stops')) return
    addStops(map, stops, latest.current.look.palette)
    draw(map, latest.current.look)
  }, [stops])

  const segmentId = picked?.kind === 'segment' ? picked.id : -1
  const stopId = picked?.kind === 'stop' ? picked.id : -1
  useEffect(() => {
    const map = mapRef.current
    if (map?.getLayer('bus-hover')) map.setFilter('bus-hover', ['==', ['id'], segmentId])
    if (map?.getLayer('stops-hover')) map.setFilter('stops-hover', ['==', ['id'], stopId])
  }, [segmentId, stopId])

  useEffect(() => {
    const map = mapRef.current
    if (!focus || !map) return
    const [kind, feature] = 'stop' in focus ? ['stop' as const, focus.stop] : ['segment' as const, focus.segment]
    const { geometry } = feature
    map.easeTo({
      center: (geometry.type === 'Point' ? geometry.coordinates : geometry.coordinates[geometry.coordinates.length >> 1]) as [number, number],
      zoom: max(map.getZoom(), 14.5),
      duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 600,
    })
    // Beside the map's middle, where it's flying to
    const { clientWidth, clientHeight } = map.getContainer()
    setPicked({ kind, id: feature.id, point: { x: clientWidth / 2, y: clientHeight / 2 }, pinned: true })
  }, [focus])

  const close = useCallback(() => setPicked(null), [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])

  // Beside the pointer, on whichever side has room (a phone's stylesheet docks it at the bottom instead)
  useEffect(() => {
    const box = card.current
    const frame = container.current
    if (!box || !frame || !picked) return
    const { x, y } = picked.point
    const left = x + 18 + box.offsetWidth > frame.clientWidth - 8 ? x - 18 - box.offsetWidth : x + 18
    box.style.left = `${max(8, left)}px`
    box.style.top = `${max(8, min(y - 24, frame.clientHeight - box.offsetHeight - 8))}px`
  }, [picked, view])

  const segment = picked?.kind === 'segment' ? byId.get(picked.id) : undefined
  const stop = picked?.kind === 'stop' ? stops?.features[picked.id] : undefined
  return (
    <div className={focused ? 'bus-map focused' : 'bus-map'}>
      <div ref={container} className="canvas" role="application" aria-label="Map of bus frequency in Hudson County" />
      {failed && <p className="map-error" role="alert">The background map didn&rsquo;t load ({failed}).</p>}
      {picked && (segment || stop) && (
        <aside ref={card} className={`segment-card${picked.pinned ? ' pinned' : ''}`} aria-live="polite">
          {stop && <StopCard stop={stop} pinned={picked.pinned} onClose={close} />}
          {segment && (
            <SegmentCard
              segment={segment}
              opposite={segment.properties.opp === null ? null : byId.get(segment.properties.opp) ?? null}
              meta={data.metadata}
              view={view}
              palette={palette}
              show={show}
              colorBy={colorBy}
              pinned={picked.pinned}
              onClose={close}
            />
          )}
        </aside>
      )}
    </div>
  )
}
