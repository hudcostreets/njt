import { useEffect, useMemo, useRef, useState } from 'react'
import type * as maplibregl from 'maplibre-gl'
import type { DataDrivenPropertyValueSpecification, ExpressionSpecification, FilterSpecification } from 'maplibre-gl'
import type { FeatureCollection, Polygon } from 'geojson'
import type { LLZ } from 'use-prms'
import { createMap } from '../lib/basemap'
import { lineColor, lines, type Brt } from '../lib/brt'
import { BUCKETS, type Corridors } from '../lib/corridors'
import { focusToZoom } from '../lib/focusToZoom'
import type { Mode, Palette } from '../lib/palette'
import type { Stops } from '../lib/ridership'

/** What to draw under the draft lines */
export type Under = 'buses' | 'riders' | 'both' | 'none'

type NumberExpr = DataDrivenPropertyValueSpecification<number>
const atZoom = (make: (k: number) => ExpressionSpecification | number): NumberExpr =>
  ['interpolate', ['exponential', 1.4], ['zoom'], 10, make(.55), 13, make(1), 17, make(2.6)] as NumberExpr

// Today's service, as on the main map but midday only, thinner and faded
const headway: ExpressionSpecification = ['coalesce', ['get', 'md_hw_s'], 9999]
const step = (values: readonly unknown[]): ExpressionSpecification =>
  ['step', headway, values[0], ...BUCKETS.slice(0, -1).flatMap((b, i) => [b.max + .001, values[i + 1]])] as unknown as ExpressionSpecification
const busWidth = atZoom(k => step(BUCKETS.map(b => b.width * k * .7)))
const busOffset = atZoom(k => step(BUCKETS.map(b => b.width * k * .35 + .5)))

// Circle area is proportional to riders, as on the main map
const radius: NumberExpr = ['interpolate', ['exponential', 1.4], ['zoom'],
  10, ['max', 1.5, ['*', .16, ['sqrt', ['coalesce', ['get', 'wk'], 0]]]],
  13, ['max', 1.5, ['*', .4, ['sqrt', ['coalesce', ['get', 'wk'], 0]]]],
  17, ['max', 1.5, ['*', 1.3, ['sqrt', ['coalesce', ['get', 'wk'], 0]]]]]

const lineWidth = (extra: number): NumberExpr => ['interpolate', ['linear'], ['zoom'], 10, 3.2 + extra, 13, 5.5 + extra, 16, 9 + extra]
const isLine: FilterSpecification = ['==', ['get', 'kind'], 'line']
const isStation: FilterSpecification = ['==', ['get', 'kind'], 'station']
const lineId: ExpressionSpecification = ['coalesce', ['get', 'line'], ['get', 'id']]

interface Look { mode: Mode, palette: Palette, under: Under, selected: string | null, colors: ExpressionSpecification }

function addLayers(map: maplibregl.Map, { brt, corridors, stops, county }: Data, look: Look, label: string | undefined) {
  const { palette, colors } = look
  map.addSource('county', { type: 'geojson', data: {
    type: 'Feature',
    properties: {},
    geometry: { type: 'Polygon', coordinates: [[[-76, 39], [-72, 39], [-72, 42], [-76, 42], [-76, 39]], county.features[0].geometry.coordinates[0]] },
  } })
  map.addSource('service', { type: 'geojson', data: corridors, tolerance: .2 })
  map.addSource('riders', { type: 'geojson', data: stops })
  map.addSource('brt', { type: 'geojson', data: brt })
  map.addLayer({ id: 'outside', type: 'fill', source: 'county', paint: { 'fill-color': palette.fade, 'fill-opacity': .5, 'fill-antialias': false } }, label)
  map.addLayer({ id: 'county-line', type: 'line', source: 'county', paint: { 'line-color': palette.border, 'line-width': 1.2, 'line-opacity': .8 } }, label)
  map.addLayer({
    id: 'service', type: 'line', source: 'service', filter: ['>', ['coalesce', ['get', 'md_n_s'], 0], 0],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': step(palette.ramp), 'line-width': busWidth, 'line-offset': busOffset, 'line-opacity': .55 },
  }, label)
  map.addLayer({
    id: 'riders', type: 'circle', source: 'riders',
    layout: { 'circle-sort-key': ['-', 0, ['coalesce', ['get', 'wk'], 0]] },
    paint: { 'circle-color': palette.riders, 'circle-opacity': .5, 'circle-stroke-color': palette.surface, 'circle-stroke-width': .6, 'circle-radius': radius },
  }, label)
  map.addLayer({ id: 'brt-casing', type: 'line', source: 'brt', filter: isLine, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': palette.surface, 'line-width': lineWidth(3.5) } })
  map.addLayer({ id: 'brt-line', type: 'line', source: 'brt', filter: isLine, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': colors, 'line-width': lineWidth(0) } })
  map.addLayer({
    id: 'brt-stations', type: 'circle', source: 'brt', filter: isStation,
    paint: {
      'circle-color': palette.surface,
      'circle-stroke-color': colors,
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 2.6, 13, 4.5, 16, 7],
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 10, 1.4, 13, 2.2, 16, 3],
    },
  })
  const text = { 'text-color': colors, 'text-halo-color': palette.surface, 'text-halo-width': 2 }
  map.addLayer({
    id: 'brt-station-names', type: 'symbol', source: 'brt', filter: isStation, minzoom: 13.2,
    layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 11.5, 'text-anchor': 'left', 'text-offset': [.8, 0], 'text-max-width': 9, 'text-optional': true },
    paint: text,
  })
  map.addLayer({
    id: 'brt-names', type: 'symbol', source: 'brt', filter: isLine,
    layout: {
      'symbol-placement': 'line', 'symbol-spacing': 320, 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'],
      'text-size': ['interpolate', ['linear'], ['zoom'], 10, 12, 14, 15], 'text-offset': [0, -1.1], 'text-keep-upright': true,
    },
    paint: text,
  })
}

function draw(map: maplibregl.Map, { under, selected }: Look) {
  map.setLayoutProperty('service', 'visibility', under === 'buses' || under === 'both' ? 'visible' : 'none')
  map.setLayoutProperty('riders', 'visibility', under === 'riders' || under === 'both' ? 'visible' : 'none')
  // With a line picked, the others step back
  const on: ExpressionSpecification = selected === null ? ['literal', true] : ['==', lineId, selected]
  const fade = (dim: number): DataDrivenPropertyValueSpecification<number> => ['case', on, 1, dim]
  map.setPaintProperty('brt-line', 'line-opacity', fade(.28))
  map.setPaintProperty('brt-casing', 'line-opacity', fade(.2))
  map.setPaintProperty('brt-stations', 'circle-opacity', fade(.25))
  map.setPaintProperty('brt-stations', 'circle-stroke-opacity', fade(.25))
  map.setPaintProperty('brt-names', 'text-opacity', fade(.35))
  map.setPaintProperty('brt-station-names', 'text-opacity', fade(0))
  map.setLayoutProperty('brt-line', 'line-sort-key', ['case', on, 1, 0])
}

interface Data { brt: Brt, corridors: Corridors, stops: Stops, county: FeatureCollection<Polygon> }

export function BrtMap({ data, mode, palette, under, selected, onSelect, llz, onMove, fit }: {
  data: Data
  mode: Mode
  palette: Palette
  under: Under
  selected: string | null
  onSelect: (id: string) => void
  llz: LLZ
  onMove: (llz: LLZ) => void
  /** Fly to this line; a new object each time, so asking twice works */
  fit: { id: string } | null
}) {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const [focused, setFocused] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const colors = useMemo((): ExpressionSpecification =>
    ['match', lineId, ...lines(data.brt).flatMap(l => [l.properties.id, lineColor(l.properties.color, mode)]), palette.rare] as unknown as ExpressionSpecification,
  [data.brt, mode, palette])
  const look = useMemo((): Look => ({ mode, palette, under, selected, colors }), [mode, palette, under, selected, colors])
  const latest = useRef({ look, llz, onMove, onSelect })
  useEffect(() => { latest.current = { look, llz, onMove, onSelect } })

  const setMode = useRef<ReturnType<typeof createMap>['setMode'] | null>(null)
  useEffect(() => {
    const { llz, look } = latest.current
    const created = createMap({
      container: container.current!,
      llz,
      mode: look.mode,
      onStyle: (map, firstLabel) => {
        addLayers(map, data, latest.current.look, firstLabel)
        draw(map, latest.current.look)
      },
      onMove: llz => latest.current.onMove(llz),
    })
    const { map } = created
    mapRef.current = map
    setMode.current = created.setMode
    map.on('error', e => { if (!map.isStyleLoaded()) setFailed(e.error.message) })
    map.on('idle', () => setFailed(null))
    const hit = ({ x, y }: maplibregl.Point, r: number) => map.getLayer('brt-line')
      ? map.queryRenderedFeatures([[x - r, y - r], [x + r, y + r]], { layers: ['brt-line', 'brt-stations'] })[0]
      : undefined
    map.on('mousemove', e => { map.getCanvas().style.cursor = hit(e.point, 5) ? 'pointer' : '' })
    map.on('click', e => {
      const f = hit(e.point, 8)
      if (f) latest.current.onSelect(String(f.properties.line ?? f.properties.id))
    })
    const { stop: stopFocus } = focusToZoom(map, container.current!.parentElement!, setFocused)
    return () => {
      stopFocus()
      setFocused(false)
      mapRef.current = null
      map.remove()
    }
  }, [data])

  useEffect(() => {
    const map = mapRef.current
    // A new mode rebuilds the layers, via `onStyle`
    if (setMode.current?.(mode)) return
    if (!map?.getLayer('brt-line')) return
    for (const id of ['brt-line', 'brt-stations', 'brt-names', 'brt-station-names']) {
      map.setPaintProperty(id, id === 'brt-stations' ? 'circle-stroke-color' : id.endsWith('names') ? 'text-color' : 'line-color', colors)
    }
    draw(map, look)
  }, [look, mode, colors])

  useEffect(() => {
    const map = mapRef.current
    const line = fit && lines(data.brt).find(l => l.properties.id === fit.id)
    if (!map || !line) return
    const xs = line.geometry.coordinates.map(c => c[0])
    const ys = line.geometry.coordinates.map(c => c[1])
    map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], {
      padding: 40,
      maxZoom: 14,
      duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 700,
    })
  }, [fit, data.brt])

  return (
    <div className={focused ? 'bus-map brt-map focused' : 'bus-map brt-map'}>
      <div ref={container} className="canvas" role="application" aria-label="Map of draft BRT lines in Hudson County, over today's bus service and riders" />
      {failed && <p className="map-error" role="alert">The background map didn&rsquo;t load ({failed}).</p>}
    </div>
  )
}
