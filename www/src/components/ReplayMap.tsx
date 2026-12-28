import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MapboxOverlay } from '@deck.gl/mapbox'
import { ScatterplotLayer } from '@deck.gl/layers'
import type { PickingInfo } from '@deck.gl/core'
import type { Map as MaplibreMap } from 'maplibre-gl'
import type { LLZ } from 'use-prms'
import { createMap } from '../lib/basemap'
import { focusToZoom } from '@rdub/deck-map'
import { PALETTES, type Mode, type Palette } from '../lib/palette'
import { type PathTrain, sameTrain, trainWhere } from '../lib/path'
import { type ColorBy, PARKED, SERVICES, serviceOf, SPEEDS, type Hour } from '../lib/replay'
import { OTHER_SERIES, routeHue, SERIES, seriesHues, seriesOf } from '../lib/routeHues'
import { headsAt, replayLayers, type Heads } from 'tk-replay'

const { max, min, round } = Math

type Rgb = [number, number, number]
const rgb = (hex: string): Rgb => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)) as Rgb

/** `24:10:00` → `12:10 AM` */
function tripStart(hms: string): string {
  const [h, m] = hms.split(':').map(Number)
  return `${h % 12 || 12}:${`${m}`.padStart(2, '0')} ${h % 24 < 12 ? 'AM' : 'PM'}`
}

/** Where one bus is, if it's on the road at `t` */
function find(hour: Hour, t: number, vehicle: string, hold: number) {
  const at = headsAt(hour, t, undefined, hold)
  const i = at.paths.subarray(0, at.count).findIndex(path => hour.vehicles[path] === vehicle)
  if (i < 0) return null
  return { track: at.paths[i], point: at.vertices[i], position: [at.positions[2 * i], at.positions[2 * i + 1]] as [number, number] }
}

/**
 * A hovered or clicked bus or trail (by vehicle, as track numbers change each hour, with its route) or PATH train (as it
 * was then). A hovered bus's route's trails brighten; a clicked one's route stands out, the rest faded; "Show only"
 * hides them
 */
type Picked = { pinned: boolean } & ({ vehicle: string, route: string, train?: never } | { train: PathTrain, vehicle?: never, route?: never })

/** Trails' alpha: dimmer than the buses, which stand out on them, but for a hovered or clicked bus's route */
const TRAIL = 80
/** Alphas of the other routes' trails and buses while one stands out */
const FADED_TRAIL = 24
const FADED_BUS = 45

/** The moment `t` (epoch seconds) of `hour`: each bus as a dot, trailing where it's been, and any PATH trains */
export function ReplayMap({ hour, t, trail, hold = 0, route, onRoute, trains, llz, onMove, mode, palette, colorBy = 'speed', movie, pixelRatio, onFrame, keepFocus = false }: {
  /** Null while loading */
  hour: Hour | null
  t: number
  /** Seconds */
  trail: number
  /** Seconds a bus stays where it last reported, until it reports again (`headsAt`); live only */
  hold?: number
  /** Show only this one */
  route: string | null
  onRoute: (route: string | null) => void
  /** PATH's trains at about `t` (`lib/path.ts`), drawn over the buses: null while loading, or none for a map without them */
  trains?: readonly PathTrain[] | null
  llz: LLZ
  onMove: (llz: LLZ) => void
  mode: Mode
  palette: Palette
  /** What the buses' colors show */
  colorBy?: ColorBy
  /** No controls, and the canvases keep their pixels, for screenshots and videos */
  movie: boolean
  /** Canvas pixels per CSS pixel, for a video's size; the screen's by default */
  pixelRatio?: number | undefined
  /** After each draw: the moment drawn (null with no hour), for movie mode (`useMovieSeek`), and the map */
  onFrame?: (t: number | null, map: MaplibreMap) => void
  /** Keep the map focused, so that a drag moves it even on a phone: e.g. while a video is framed on it */
  keepFocus?: boolean
}) {
  const container = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLElement>(null)
  const map = useRef<MaplibreMap | null>(null)
  const overlay = useRef<MapboxOverlay | null>(null)
  const setMode = useRef<ReturnType<typeof createMap>['setMode'] | null>(null)
  const heads = useRef<Heads>(undefined)
  // The moment the overlay's layers show, set with them
  const drawn = useRef<number | null>(null)
  const [focused, setFocused] = useState(false)
  const [picked, setPicked] = useState<Picked | null>(null)
  const lit = picked?.pinned ? picked.route ?? null : null
  const hot = picked?.route ?? null

  // Fixed when the map is made
  const withPath = useRef(trains !== undefined)
  const latest = useRef({ llz, mode, onMove, onFrame, keepFocus })
  // Fixed when the map is made
  const ratio = useRef(pixelRatio)
  useEffect(() => { latest.current = { llz, mode, onMove, onFrame, keepFocus } })
  const focus = useRef<ReturnType<typeof focusToZoom> | null>(null)

  useEffect(() => {
    const created = createMap({
      container: container.current!,
      llz: latest.current.llz,
      mode: latest.current.mode,
      minZoom: 7,
      interactive: !movie,
      pixelRatio: ratio.current,
      keepPixels: movie,
      credit: withPath.current ? 'Bus data: NJ TRANSIT · PATH: pa.hccs.dev' : undefined,
      // Quiet the streets a little, so that the buses stand out
      onStyle: (map, firstLabel) => map.addLayer({ id: 'quiet', type: 'background', paint: { 'background-color': PALETTES[latest.current.mode].fade, 'background-opacity': .3 } }, firstLabel),
      onMove: llz => latest.current.onMove(llz),
    })
    map.current = created.map
    setMode.current = created.setMode
    const deck = new MapboxOverlay({ interleaved: false, useDevicePixels: ratio.current ?? true, layers: [], pickingRadius: 8, onAfterRender: () => latest.current.onFrame?.(drawn.current, created.map) })
    created.map.addControl(deck)
    overlay.current = deck
    focus.current = movie ? null : focusToZoom(created.map, container.current!.parentElement!, setFocused)
    if (latest.current.keepFocus) focus.current?.hold(true)
    return () => {
      focus.current?.stop()
      focus.current = null
      setFocused(false)
      overlay.current = null
      map.current = null
      created.map.remove()
    }
  }, [movie])

  useEffect(() => { setMode.current?.(mode) }, [mode])
  useEffect(() => { focus.current?.hold(keepFocus) }, [keepFocus])

  const colors = useMemo(() => palette.speeds.map(rgb), [palette])
  // Each track's color when not by speed: its service's, or its route's
  const tracks = useMemo(() => {
    if (!hour || colorBy === 'speed') return null
    const byRoute = new Map<string, Rgb>()
    return hour.routes.map(route => {
      let color = byRoute.get(route)
      if (!color) byRoute.set(route, color = rgb(routeColor(palette, mode, route, colorBy)))
      return color
    })
  }, [hour, colorBy, palette, mode])
  // A point's color: by its speed, or its track's
  const colorOf = useCallback((track: number, point: number): Rgb => tracks ? tracks[track] : colors[hour!.bins[point]], [tracks, colors, hour])
  // Each point's trail color: other routes' hidden when one is picked, or faded while one stands out; a hovered or
  // clicked bus's route's bright. The same array while nothing here changes, as `replayLayers` rebuilds the trails'
  // buffers for a new one
  const pathColors = useMemo(() => {
    if (!hour) return null
    const { offsets, times, routes } = hour
    const color = new Uint8Array(4 * times.length)
    for (let i = 0; i < routes.length; i++) {
      const alpha = route !== null && routes[i] !== route ? 0
        : routes[i] === hot ? 255
        : lit !== null ? FADED_TRAIL
        : TRAIL
      for (let k = offsets[i]; k < offsets[i + 1]; k++) color.set([...colorOf(i, k), alpha], 4 * k)
    }
    return color
  }, [hour, route, lit, hot, colorOf])

  const pick = useCallback((info: PickingInfo, pinned: boolean): Picked | null => {
    if (info.index < 0) return null
    if (info.layer?.id === 'path-trains') return { train: info.object as PathTrain, pinned }
    if (!hour || !heads.current) return null
    // A trail's index is its track's
    const track = info.layer?.id === 'buses' ? heads.current.paths[info.index] : info.layer?.id === 'trails' ? info.index : null
    // Not another route's, hidden while one is picked
    if (track === null || (route !== null && hour.routes[track] !== route)) return null
    return { vehicle: hour.vehicles[track], route: hour.routes[track], pinned }
  }, [hour, route])
  const onHover = useCallback((info: PickingInfo) => setPicked(p => p?.pinned ? p : pick(info, false)), [pick])
  const onClick = useCallback((info: PickingInfo) => setPicked(pick(info, true)), [pick])

  useEffect(() => {
    if (!overlay.current) return
    const zoomed = (map.current?.getZoom() ?? 11) - 10
    const radius = max(2.5, min(9, 3.4 + zoomed))
    // The trains draw while the buses are still loading, or if they fail to
    const buses = hour && pathColors ? (() => {
      const at = heads.current = headsAt(hour, t, heads.current, hold)
      if (route !== null) {
        let n = 0
        for (let i = 0; i < at.count; i++) {
          if (hour.routes[at.paths[i]] !== route) continue
          at.paths[n] = at.paths[i]
          at.vertices[n] = at.vertices[i]
          at.positions.copyWithin(2 * n++, 2 * i, 2 * i + 2)
        }
        at.count = n
      }
      const color = new Uint8Array(4 * at.count)
      for (let i = 0; i < at.count; i++) {
        const bin = hour.bins[at.vertices[i]]
        const faded = lit !== null && hour.routes[at.paths[i]] !== lit
        color.set([...colorOf(at.paths[i], at.vertices[i]), faded ? (bin === PARKED ? FADED_BUS / 2 : FADED_BUS) : bin === PARKED ? 130 : 255], 4 * i)
      }
      return replayLayers({
        paths: hour, heads: at, t, trail, pathColors, headColors: color,
        width: max(2, min(7, 2.4 + zoomed * .8)), radius,
        // Faint while a route stands out, as the faded buses' rings would otherwise stay
        outline: { color: [...rgb(palette.surface), lit === null ? 255 : FADED_BUS], width: zoomed > 1 ? 1 : .5 },
        pickable: !movie, ids: { trails: 'trails', heads: 'buses' }, trailsProps: { pickable: !movie },
      })
    })() : []
    drawn.current = buses.length ? t : null
    overlay.current.setProps({
      onHover, onClick,
      layers: [
        ...buses,
        // Larger than the buses, and ringed in the text color rather than the background's: PATH's red, orange and
        // blue are close to the buses' speed colors
        trains && new ScatterplotLayer<PathTrain>({
          id: 'path-trains',
          data: trains,
          getPosition: train => [train.lon, train.lat],
          getFillColor: train => rgb(`#${train.colors[0]}`),
          radiusUnits: 'pixels',
          getRadius: radius + 3,
          stroked: true,
          lineWidthUnits: 'pixels',
          getLineWidth: 2,
          getLineColor: rgb(palette.ink),
          updateTriggers: { getLineColor: [palette] },
          pickable: !movie,
        }),
      ],
    })
  }, [hour, pathColors, t, trail, hold, route, lit, trains, colorOf, palette, llz, movie, onHover, onClick])

  // The picked bus's or train's card rides along with it
  const found = hour && picked?.vehicle !== undefined ? find(hour, t, picked.vehicle, hold) : null
  const train = picked?.train && trains ? sameTrain(trains, picked.train) : null
  const at = found?.position ?? (train && [train.lon, train.lat] as [number, number])
  useEffect(() => {
    const box = card.current
    if (!box || !at || !map.current) return
    const { x, y } = map.current.project(at)
    const { clientWidth, clientHeight } = container.current!
    box.hidden = x < 0 || y < 0 || x > clientWidth || y > clientHeight
    box.style.left = `${x + 16 + box.offsetWidth > clientWidth - 8 ? x - 16 - box.offsetWidth : x + 16}px`
    box.style.top = `${max(8, min(y - 24, clientHeight - box.offsetHeight - 8))}px`
  })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPicked(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const bin = found && hour ? hour.bins[found.point] : PARKED
  return <>
    <div className={focused ? 'bus-map focused' : 'bus-map'}>
      <div ref={container} className="canvas" role="application" aria-label="Map of moving buses" />
      {train && picked && (
        <aside ref={card} className={`segment-card bus-card${picked.pinned ? ' pinned' : ''}`}>
          <header>
            <h3>PATH</h3>
            {picked.pinned && <button type="button" className="close" aria-label="Close" onClick={() => setPicked(null)}>×</button>}
          </header>
          <div className="big">
            <i style={{ background: `#${train.colors[0]}` }} />
            <b>{train.name}</b>
          </div>
          <p>To {train.headsign}{trainWhere(train) && <><br />{trainWhere(train)}</>}</p>
        </aside>
      )}
      {found && hour && picked && (
        <aside ref={card} className={`segment-card bus-card${picked.pinned ? ' pinned' : ''}`}>
          <header>
            <h3>Route {hour.routes[found.track]}</h3>
            {picked.pinned && <button type="button" className="close" aria-label="Close" onClick={() => setPicked(null)}>×</button>}
          </header>
          {colorBy !== 'speed'
            ? <div className="big">
              <i style={{ background: routeColor(palette, mode, hour.routes[found.track], colorBy) }} />
              <b>{kindOf(hour.routes[found.track], colorBy)}</b>
            </div>
            : <div className="big">
              <i style={{ background: palette.speeds[bin] }} />
              <b>{speedText(bin, hour.speeds[found.point])}</b>
            </div>}
          <p>
            Bus {picked.vehicle}, on the {tripStart(hour.starts[found.track])} trip
            {colorBy !== 'speed' && <>: {speedText(bin, hour.speeds[found.point]).toLowerCase()}</>}
          </p>
          {picked.pinned && (
            <button type="button" className="more" onClick={() => onRoute(route === null ? hour.routes[found.track] : null)}>
              {route === null ? `Show only route ${hour.routes[found.track]}` : 'Show all routes'}
            </button>
          )}
        </aside>
      )}
    </div>
  </>
}

const speedText = (bin: number, mph: number) => bin === PARKED ? 'Waiting' : bin < SPEEDS.length ? `${round(mph)} mph` : ''

/** A route's color, by service or by route */
const routeColor = (palette: Palette, mode: Mode, route: string, colorBy: ColorBy) =>
  colorBy === 'route' ? routeHue(route, mode) : palette.services[serviceOf(route)]

/** A route's kind, in its card: its service, or its series when colored by route */
function kindOf(route: string, colorBy: ColorBy): string {
  const series = seriesOf(route)
  const label = colorBy === 'route' ? series === OTHER_SERIES ? 'Other routes' : SERIES[series].label : SERVICES[serviceOf(route)]
  return label.replace(/ \(.*/, '')
}

/** What the colors mean */
export function ColorKey({ palette, mode, colorBy = 'speed' }: { palette: Palette, mode: Mode, colorBy?: ColorBy }) {
  if (colorBy === 'speed') return (
    <div className="map-key">
      <b>Bus speed</b>
      <ul>
        {[...SPEEDS.map(s => s.label), 'Waiting'].map((label, i) => (
          <li key={label}><i className="swatch" style={{ background: palette.speeds[i] }} />{label}</li>
        ))}
      </ul>
    </div>
  )
  if (colorBy === 'service') return (
    <div className="map-key">
      <b>Service</b>
      <ul>
        {SERVICES.map((label, i) => <li key={label}><i className="swatch" style={{ background: palette.services[i] }} />{label}</li>)}
      </ul>
    </div>
  )
  // By route: each series' arc of hues
  return (
    <div className="map-key">
      <b>Route</b>
      <ul>
        {[...SERIES.map(s => s.label), 'Other routes'].map((label, i) => (
          <li key={label}>
            <span className="shades">{seriesHues(i, mode).map(color => <i key={color} className="swatch" style={{ background: color }} />)}</span>
            {label}
          </li>
        ))}
      </ul>
    </div>
  )
}
