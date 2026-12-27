/** The background map: OpenFreeMap's vector styles, recolored so that streets, water, parks and rail show behind the
 *  bus layers. (Its `dark` style is near-black on black, and shows rail only when zoomed in.) */
import * as maplibregl from 'maplibre-gl'
import type { ExpressionSpecification, FilterSpecification, Map, StyleSpecification } from 'maplibre-gl'
import type { LLZ } from 'use-prms'
import 'maplibre-gl/dist/maplibre-gl.css'
import { FOCUS_TO_ZOOM } from './focusToZoom'
import { PALETTES, type Mode } from './palette'

const STYLES: Record<Mode, string> = {
  light: 'https://tiles.openfreemap.org/styles/positron',
  dark: 'https://tiles.openfreemap.org/styles/dark',
}

const LABELS: Record<Mode, { label: string, halo: string }> = {
  light: { label: '#333333', halo: '#ffffff' },
  dark: { label: '#d8dae8', halo: '#1d1f30' },
}

/** By layer id, in the `dark` style */
const DARK: Record<string, string> = {
  background: '#31354c',
  water: '#142842',
  waterway: '#142842',
  landuse_residential: '#353950',
  landuse_park: '#2b4d45',
  landcover_wood: '#2b4d45',
  building: '#3c415c',
  'aeroway-area': '#343850',
  'aeroway-runway': '#4a4f6d',
  'aeroway-runway-casing': '#343850',
  'aeroway-taxiway': '#4a4f6d',
  road_area_pier: '#31354c',
  road_pier: '#31354c',
  highway_path: '#3b3f58',
  highway_minor: '#424763',
  highway_major_subtle: '#50567a',
  highway_major_casing: '#24273a',
  highway_major_inner: '#50567a',
  highway_motorway_casing: '#24273a',
  highway_motorway_inner: '#646b92',
  boundary_state: '#8d93b5',
}

const isRail: FilterSpecification = ['in', ['get', 'class'], ['literal', ['rail', 'transit']]]
/** Not yards and sidings */
const isMainline: FilterSpecification = ['!', ['has', 'service']]

/** Returns the id of the first label layer: put lines and fills
 *  before it, so that names stay readable. */
function tuneBasemap(map: Map, mode: Mode): string | undefined {
  const { layers } = map.getStyle() as StyleSpecification
  const { label, halo } = LABELS[mode]
  const { rail } = PALETTES[mode]
  if (mode === 'dark') {
    for (const { id, type } of layers) {
      const color = DARK[id]
      if (!color) continue
      map.setPaintProperty(id, type === 'background' ? 'background-color' : type === 'fill' ? 'fill-color' : 'line-color', color)
      // A pattern would win over the color
      if (type === 'fill') map.setPaintProperty(id, 'fill-pattern', undefined)
    }
    for (const { id, type } of layers) {
      if (type !== 'symbol') continue
      const street = /^highway.name/.test(id)
      map.setPaintProperty(id, 'text-color', id === 'water_name' ? '#7d9cc7' : street ? label : '#b9bed6')
      map.setPaintProperty(id, 'text-halo-color', halo)
      map.setPaintProperty(id, 'text-halo-width', 1.4)
      map.setPaintProperty(id, 'text-halo-blur', 0)
    }
  }
  for (const { id } of layers.filter(l => l.type === 'symbol' && /^highway.name/.test(l.id))) {
    map.setPaintProperty(id, 'text-color', label)
    map.setPaintProperty(id, 'text-halo-color', halo)
    map.setPaintProperty(id, 'text-halo-width', 2)
  }

  // The styles draw rail only from zoom 13 or 16, and faintly
  for (const { id } of layers.filter(l => l.id.startsWith('railway'))) map.setLayoutProperty(id, 'visibility', 'none')
  // `dark` draws water names under its roads, which would put the data layers there too: raise every name above every
  // line and fill. (One-way arrows are icons, and stay with their roads.)
  const labels = layers.filter(l => l.type === 'symbol' && l.layout?.['text-field'] !== undefined)
  for (const { id } of labels) map.moveLayer(id)
  const firstLabel = labels[0]?.id
  const railWidth = (k: number): ExpressionSpecification => ['interpolate', ['exponential', 1.4], ['zoom'], 10, 1.1 * k, 13, 1.7 * k, 17, 4 * k]
  const common = { type: 'line', source: 'openmaptiles', 'source-layer': 'transportation', filter: ['all', isRail, isMainline] as FilterSpecification } as const
  map.addLayer({ ...common, id: 'rail', paint: { 'line-color': rail, 'line-opacity': .9, 'line-width': railWidth(1) } }, firstLabel)
  // Crossties, as on a paper map
  map.addLayer({ ...common, id: 'rail-ties', minzoom: 12, paint: { 'line-color': rail, 'line-opacity': .75, 'line-width': railWidth(3.4), 'line-dasharray': [.25, 2.2] } }, firstLabel)
  map.addLayer({
    id: 'rail-stations', type: 'symbol', source: 'openmaptiles', 'source-layer': 'poi', minzoom: 12.5,
    filter: ['all', ['==', ['get', 'class'], 'railway'], ['in', ['get', 'subclass'], ['literal', ['station', 'halt', 'subway']]]],
    layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-anchor': 'top', 'text-offset': [0, .4], 'text-max-width': 8 },
    paint: { 'text-color': rail, 'text-halo-color': halo, 'text-halo-width': 1.6 },
  })
  return firstLabel
}

/** A map of the county, with this site's controls.
 *  @param onStyle Called when the background is ready for data layers, now and after each `setMode` */
export function createMap({ container, llz: { lat, lng, zoom }, mode, minZoom = 9, interactive = true, credit = 'Bus data: NJ TRANSIT', pixelRatio, keepPixels = false, onStyle, onMove }: {
  container: HTMLElement
  llz: LLZ
  mode: Mode
  minZoom?: number
  interactive?: boolean
  /** Where the data on top comes from, beside the basemap's credits */
  credit?: string
  /** Canvas pixels per CSS pixel; the screen's by default */
  pixelRatio?: number | undefined
  /** The canvas keeps its pixels after each frame is shown, so that another canvas can copy them (videos) */
  keepPixels?: boolean
  onStyle: (map: Map, firstLabel: string | undefined) => void
  onMove: (llz: LLZ) => void
}): {
  map: Map
  /** Returns whether it changed. If so, data layers are gone until `onStyle`. */
  setMode: (mode: Mode) => boolean
} {
  const map = new maplibregl.Map({
    container,
    style: STYLES[mode],
    center: [lng, lat],
    zoom,
    minZoom,
    maxZoom: 17,
    dragRotate: false,
    ...interactive ? FOCUS_TO_ZOOM : { interactive },
    attributionControl: false,
    ...pixelRatio ? { pixelRatio } : {},
    ...keepPixels ? { canvasContextAttributes: { preserveDrawingBuffer: true } } : {},
  })
  map.touchZoomRotate.disableRotation()
  map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: credit }))
  if (interactive) foldCredits(map)
  if (interactive) {
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
    map.addControl(new maplibregl.FullscreenControl({ container: container.parentElement! }), 'top-right')
  }
  map.on('style.load', () => onStyle(map, tuneBasemap(map, mode)))
  map.on('moveend', () => {
    const { lat, lng } = map.getCenter()
    onMove({ lat, lng, zoom: map.getZoom() })
  })
  return {
    map,
    setMode: next => {
      if (next === mode) return false
      mode = next
      map.setStyle(STYLES[mode], { diff: false })
      return true
    },
  }
}

/** The credits fold into their (i) button five seconds after the map comes into view, or once it's moved or clicked: as
 *  OpenStreetMap's attribution guidelines allow, the button showing them again. A map that isn't interactive (movie
 *  mode, for videos) keeps them showing. */
function foldCredits(map: Map) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const fold = () => {
    // Not there until the style loads and the control goes compact
    const credits = map.getContainer().querySelector('.maplibregl-ctrl-attrib.maplibregl-compact-show')
    if (!credits) {
      timer = setTimeout(fold, 1000)
      return
    }
    credits.classList.remove('maplibregl-compact-show')
    stop()
  }
  const seen = new IntersectionObserver(([entry]) => {
    if (entry?.isIntersecting && timer === undefined) timer = setTimeout(fold, 5000)
  })
  seen.observe(map.getContainer())
  // Moved by someone, rather than by the page
  const onMove = (e: { originalEvent?: unknown }) => { if (e.originalEvent) fold() }
  map.on('movestart', onMove)
  map.on('click', fold)
  function stop() {
    clearTimeout(timer)
    seen.disconnect()
    map.off('movestart', onMove)
    map.off('click', fold)
  }
  map.once('remove', stop)
}

