import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MapboxOverlay } from '@deck.gl/mapbox'
import { IconLayer, ScatterplotLayer } from '@deck.gl/layers'
import type { PickingInfo } from '@deck.gl/core'
import { Event as MapEvent, LngLat, type MapLibreEvent, type Map as MaplibreMap } from 'maplibre-gl'
import type { LLZ } from 'use-prms'
import { createMap } from '../lib/basemap'
import { busAtlas, BUS_ICONS, iconSize } from '../lib/busIcons'
import { headings } from '../lib/headings'
import { focusToZoom } from '@rdub/deck-map'
import { PALETTES, type Mode, type Palette } from '../lib/palette'
import { type PathTrain, sameTrain, trainWhere } from '../lib/path'
import { type BusColors, type BusShape, type ColorBy, keyed, MAP_STYLE, type MapStyle, PARKED, schemes, type TrailColors, SERVICES, serviceOf, SPEEDS, speedText, type Hour } from '../lib/replay'
import { OTHER_SERIES, routeHue, SERIES, seriesHues, seriesOf } from '../lib/routeHues'
import { headsAt, type Heads } from 'tk-replay'
import { FADES, someTrails, trailsAt, type TrailFade, type Trails, type TrailSpan } from '../lib/trails'
import { LitTrailLayer, OVER_TRAILS, TRAIL_DEPTH, TrailLayer } from '../lib/trailLayer'

const { max, min } = Math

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
 * was then). A bus's route is spotlit while it's hovered or clicked: the rest fade
 */
type Picked = { vehicle: string, route: string, train?: never } | { train: PathTrain, vehicle?: never, route?: never }
const samePick = (a: Picked, b: Picked) => a.vehicle !== undefined ? a.vehicle === b.vehicle : !!b.train && sameTrain([b.train], a.train) !== null

/**
 * How far trails' colors go from the map's background to their own: under the buses, which stand out on them; and
 * while a route is spotlit, the other routes'. The spotlit route's trails are drawn again over the rest, wider, in their
 * own colors, and its buses over the rest, which fade to `FADED_BUS`'s alpha. Along its length, a trail fades out
 * (`TrailFade`), and where trails run together, about the newest draws (`TrailLayer`)
 */
const TRAIL = .65
const FADED_TRAIL = .13
const FADED_BUS = 40
const LIT_WIDTH = 1.8
/** Plain buses: white on a dark map, black on a light one */
const PLAIN: Record<Mode, Rgb> = { dark: [255, 255, 255], light: [17, 17, 24] }

/** The followed bus's ring: this far outside its dot, and this wide (pixels) */
const RING_GAP = 4
const RING_WIDTH = 2
/** How long the camera takes to glide to a bus, when following it starts or it reappears */
const GLIDE_MS = 600
const eased = (k: number) => 1 - (1 - k) ** 3
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** The bus the map follows: its vehicle, and where it is at the moment shown, or null while it's off the road */
export interface Follow {
  vehicle: string
  at: readonly [lng: number, lat: number] | null
}

/** Each trail point's color, `mix` of the way from `under` to its own, and its alpha by how far along its trail it is */
function paint(trails: Trails, colorOf: (track: number, point: number) => Rgb, under: Rgb, mix: number, fade: (x: number) => number): Uint8Array {
  const { starts, points, along, tracks } = trails
  const colors = new Uint8Array(4 * points.length)
  for (let i = 0; i < tracks.length; i++) {
    for (let p = starts[i]; p < starts[i + 1]; p++) {
      const color = colorOf(tracks[i], points[p])
      for (let c = 0; c < 3; c++) colors[4 * p + c] = under[c] + (color[c] - under[c]) * mix
      colors[4 * p + 3] = 255 * fade(along[p])
    }
  }
  return colors
}

/** A point's color by `colorBy`: by its speed, or its track's service or route; null for none */
function colorer(hour: Hour | null, colorBy: ColorBy | null, palette: Palette, mode: Mode, speeds: Rgb[]): ((track: number, point: number) => Rgb) | null {
  if (!hour || !colorBy) return null
  if (colorBy === 'speed') return (_, point) => speeds[hour.bins[point]]
  const byRoute = new Map<string, Rgb>()
  const tracks = hour.routes.map(route => {
    let color = byRoute.get(route)
    if (!color) byRoute.set(route, color = rgb(routeColor(palette, mode, route, colorBy)))
    return color
  })
  return track => tracks[track]
}

/** deck.gl's binary `PathLayer` data for `trails`, with each one's track, for picking */
const pathData = (trails: Trails, colors: Uint8Array) => ({
  length: trails.tracks.length,
  startIndices: trails.starts,
  tracks: trails.tracks,
  attributes: {
    getPath: { value: trails.positions, size: 2 },
    getColor: { value: colors, size: 4, normalized: true },
  },
})

/** The moment `t` (epoch seconds) of `hour`: each bus as a dot, trailing where it's been, and any PATH trains */
export function ReplayMap({ hour, t, trail, hold = 0, route, onRoute, trains, llz, onMove, follow = null, onFollow, mode, palette, busColors = MAP_STYLE.busColors, busShape = MAP_STYLE.busShape, trailColors = MAP_STYLE.trailColors, trailSpan = MAP_STYLE.trailSpan, trailFade = MAP_STYLE.trailFade, movie, pixelRatio, onFrame, onCredits, keepFocus = false }: {
  /** Null while loading */
  hour: Hour | null
  t: number
  /** Seconds, for a bus going `REF_MPH` (`trailSpan`) */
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
  /**
   * The bus the camera keeps centered, at the zoom the viewer picks, ringed. While it's off the road, the camera holds
   * where it last was
   */
  follow?: Follow | null
  /** Following a bus, from its card's button, or not, as when the map is dragged. Without it, buses can't be followed */
  onFollow?: (vehicle: string | null) => void
  mode: Mode
  palette: Palette
  /** What the buses' colors show, or plain */
  busColors?: BusColors
  /** Dots, or pointing where they're heading */
  busShape?: BusShape
  /** What the trails' colors show: the buses', another's, gray, or no trails */
  trailColors?: TrailColors
  /** What a trail's length measures: time, distance, or between */
  trailSpan?: TrailSpan
  /** How a trail fades along its length */
  trailFade?: TrailFade
  /** No controls, and the canvases keep their pixels, for screenshots and videos */
  movie: boolean
  /** Canvas pixels per CSS pixel, for a video's size; the screen's by default */
  pixelRatio?: number | undefined
  /** After each draw: the moment drawn (null with no hour), for movie mode (`useMovieSeek`), and the map */
  onFrame?: (t: number | null, map: MaplibreMap) => void
  /** The map's credits, as text, as they change: for movie mode, which shows them itself (`MovieFoot`) */
  onCredits?: (text: string) => void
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
  const [pinned, setPinned] = useState<Picked | null>(null)
  const [hovered, setHovered] = useState<Picked | null>(null)
  // The card shows the hovered bus or train, else the clicked one
  const picked = hovered ?? pinned
  const cardPinned = pinned !== null && (hovered === null || samePick(hovered, pinned))
  // The route spotlit: not one hidden by showing only another
  const spot = picked?.route !== undefined && (route === null || picked.route === route) ? picked.route : null

  // Fixed when the map is made
  const withPath = useRef(trains !== undefined)
  const latest = useRef({ llz, mode, onMove, onFollow, onFrame, onCredits, keepFocus })
  // Fixed when the map is made
  const ratio = useRef(pixelRatio)
  useEffect(() => { latest.current = { llz, mode, onMove, onFollow, onFrame, onCredits, keepFocus } })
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
    // After the credits control's own listeners, which update it
    let credits = ''
    const readCredits = () => {
      const text = container.current?.querySelector('.maplibregl-ctrl-attrib-inner')?.textContent ?? ''
      if (text !== credits) latest.current.onCredits?.(credits = text)
    }
    for (const event of ['styledata', 'sourcedata', 'idle'] as const) created.map.on(event, readCredits)
    const deck = new MapboxOverlay({ interleaved: false, useDevicePixels: ratio.current ?? true, layers: [], pickingRadius: 12, onAfterRender: () => latest.current.onFrame?.(drawn.current, created.map) })
    created.map.addControl(deck)
    // For checks that pick from the page (`pickObject`), or watch the camera, in a dev build
    if (import.meta.env.DEV) Object.assign(window, { replayDeck: deck, replayMap: created.map })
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

  // Following a bus: where it is (held while it's off the road), whether it's off the road, and a glide there from
  // wherever the camera was, when following starts from its card or it reappears
  const vehicle = follow?.vehicle ?? null
  const [lng, lat] = follow?.at ?? [NaN, NaN]
  const tracking = useRef(false)
  const target = useRef<[number, number] | null>(null)
  const gone = useRef(true)
  const glide = useRef<{ from: [number, number], start: number } | null>(null)
  const glideFrame = useRef(0)
  const glideNext = useRef(false)
  const settle = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(settle.current), [])
  /** Where the camera centers: on the bus, or partway there while gliding */
  const aim = useCallback((): [number, number] | null => {
    const to = target.current
    const g = glide.current
    if (!to || !g) return to
    const k = eased(min(1, (performance.now() - g.start) / GLIDE_MS))
    return [g.from[0] + k * (to[0] - g.from[0]), g.from[1] + k * (to[1] - g.from[1])]
  }, [])
  // Each frame, the camera moves to the bus. Not with `jumpTo`, which stops the map's handlers, cancelling any gesture
  // under way, so that while it played the map couldn't be zoomed, or dragged away from the bus: rather, the center of
  // its transform (a public field, if a low-level one), then a `move`, on which MapLibre redraws, with its tiles, and
  // deck follows
  const recenter = useCallback((m: MaplibreMap) => {
    const at = aim()
    if (!at) return
    m.transform.setCenter(new LngLat(...at))
    m.fire(new MapEvent('move'))
    if (movie) return
    // The URL's view, once the camera settles, as after a drag: not every frame
    clearTimeout(settle.current)
    settle.current = setTimeout(() => {
      const { lng, lat } = m.getCenter()
      latest.current.onMove({ lat, lng, zoom: m.getZoom() })
    }, 400)
  }, [aim, movie])
  useEffect(() => {
    const m = map.current
    if (!m || vehicle === null) return
    tracking.current = true
    target.current = null
    gone.current = true
    // A zoom (by gesture, button or double click), as it goes, centers on the bus too, rather than drifting off it until
    // its next step. Dragging the map lets go of it; two fingers moving together don't, as they pinch to zoom
    m.transformCameraUpdate = () => {
      const at = aim()
      return at ? { center: new LngLat(...at) } : {}
    }
    const release = () => {
      tracking.current = false
      glide.current = null
      glideNext.current = false
      cancelAnimationFrame(glideFrame.current)
      m.transformCameraUpdate = null
    }
    const onDrag = ({ originalEvent: e }: MapLibreEvent<MouseEvent | TouchEvent | undefined>) => {
      if (e && 'touches' in e && e.touches.length > 1) return
      release()
      latest.current.onFollow?.(null)
    }
    m.on('dragstart', onDrag)
    return () => {
      m.off('dragstart', onDrag)
      release()
    }
  }, [vehicle, movie, aim])
  useEffect(() => {
    const m = map.current
    if (!m || !tracking.current) return
    if (Number.isNaN(lng)) {
      gone.current = true
      return
    }
    // Gliding when following starts from the card, or the bus reappears; not in a video, which cuts, nor from a link,
    // which starts on the bus
    const back = gone.current && (glideNext.current || target.current !== null)
    target.current = [lng, lat]
    gone.current = false
    glideNext.current = false
    if (back && !movie && !reducedMotion()) {
      const { lng, lat } = m.getCenter()
      glide.current = { from: [lng, lat], start: performance.now() }
      cancelAnimationFrame(glideFrame.current)
      // Frame by frame, whether or not the replay is playing
      glideFrame.current = requestAnimationFrame(function step() {
        if (glide.current && performance.now() - glide.current.start >= GLIDE_MS) glide.current = null
        recenter(m)
        if (glide.current) glideFrame.current = requestAnimationFrame(step)
      })
    } else if (!glide.current) recenter(m)
  }, [vehicle, lng, lat, movie, recenter])

  // The buses' and trails' colors: a point's, by its speed, or its track's
  const { bus, trail: trailBy } = schemes({ busColors, trailColors })
  const speeds = useMemo(() => palette.speeds.map(rgb), [palette])
  const busColorBy = useMemo(() => colorer(hour, bus, palette, mode, speeds), [hour, bus, palette, mode, speeds])
  const trailColorBy = useMemo(
    () => trailBy === bus ? busColorBy : colorer(hour, trailBy === 'gray' || trailBy === 'off' ? null : trailBy, palette, mode, speeds),
    [trailBy, bus, busColorBy, hour, palette, mode, speeds],
  )
  const ink = useMemo(() => rgb(palette.ink), [palette])
  const busColorOf = useMemo(() => busColorBy ?? (() => PLAIN[mode]), [busColorBy, mode])
  const trailColorOf = useMemo(() => trailColorBy ?? (() => ink), [trailColorBy, ink])
  // What a bus's card shows beside its route: its kind (by service or route), or its speed
  const cardBy: ColorBy = bus ?? (trailBy === 'gray' || trailBy === 'off' ? 'speed' : trailBy)
  const surface = useMemo(() => rgb(palette.surface), [palette])

  const pick = useCallback((info: PickingInfo): Picked | null => {
    if (info.index < 0) return null
    if (info.layer?.id === 'path-trains') return { train: info.object as PathTrain }
    if (!hour || !heads.current) return null
    const track = info.layer?.id === 'buses' ? heads.current.paths[info.index]
      : info.layer?.id === 'trails' ? (info.layer.props.data as ReturnType<typeof pathData>).tracks[info.index]
      : null
    if (track === null) return null
    return { vehicle: hour.vehicles[track], route: hour.routes[track] }
  }, [hour])
  const onHover = useCallback((info: PickingInfo) => setHovered(pick(info)), [pick])
  const onClick = useCallback((info: PickingInfo) => setPinned(pick(info)), [pick])

  useEffect(() => {
    if (!overlay.current) return
    const zoomed = (map.current?.getZoom() ?? 11) - 10
    const radius = max(2.5, min(9, 3.4 + zoomed))
    // The trains draw while the buses are still loading, or if they fail to
    const buses = hour ? (() => {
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
      // The spotlit route's buses, drawn again over the rest
      const lits: number[] = []
      for (let i = 0; i < at.count; i++) {
        const bin = hour.bins[at.vertices[i]]
        const faded = spot !== null && hour.routes[at.paths[i]] !== spot
        if (spot !== null && !faded) lits.push(i)
        color.set([...busColorOf(at.paths[i], at.vertices[i]), faded ? (bin === PARKED ? FADED_BUS / 2 : FADED_BUS) : bin === PARKED ? 130 : 255], 4 * i)
      }
      const width = max(2, min(7, 2.4 + zoomed * .8))
      const ring = zoomed > 1 ? 1 : .5
      // The trails: every bus's, or with only one route shown, its buses'; and the spotlit route's, drawn again over them
      const fade = FADES[trailFade]
      const trails = trailBy === 'off' ? null : trailsAt(hour, t, { seconds: trail, span: trailSpan, keep: route === null ? undefined : i => hour.routes[i] === route })
      const lit = trails && spot !== null ? someTrails(trails, i => hour.routes[i] === spot) : null
      const trailProps = { _pathType: 'open', positionFormat: 'XY', widthUnits: 'pixels', capRounded: true, jointRounded: true, parameters: TRAIL_DEPTH } as const
      // Each bus: a dot, or an arrow pointing where it's heading (a dot if it isn't going anywhere), ringed in the
      // background's color. An arrow's ring is a layer under it
      const angles = busShape === 'arrow' ? headings(hour, at) : null
      const marks = (id: string, which: number[] | null, colors: Uint8Array, outline: number, pickable = false) => {
        const n = colors.length / 4
        const positions = new Float64Array(2 * n)
        for (let j = 0; j < n; j++) {
          const i = which ? which[j] : j
          positions[2 * j] = at.positions[2 * i]
          positions[2 * j + 1] = at.positions[2 * i + 1]
        }
        const position = { getPosition: { value: positions, size: 2 } }
        if (!angles) return [new ScatterplotLayer({
          id,
          data: { length: n, attributes: { ...position, getFillColor: { value: colors, size: 4, normalized: true } } } as never,
          positionFormat: 'XY',
          radiusUnits: 'pixels',
          getRadius: radius,
          stroked: true,
          lineWidthUnits: 'pixels',
          getLineWidth: ring,
          getLineColor: [...surface, outline],
          updateTriggers: { getLineColor: [surface.join(), outline] },
          pickable,
          parameters: OVER_TRAILS,
        })]
        const turned = new Float32Array(n)
        const icons: ('dot' | 'arrow')[] = []
        for (let j = 0; j < n; j++) {
          const angle = angles[which ? which[j] : j]
          const still = Number.isNaN(angle)
          turned[j] = still ? 0 : angle
          icons.push(still ? 'dot' : 'arrow')
        }
        const icon = (name: string, layer: string, color: object, pick: boolean) => new IconLayer({
          id: layer,
          data: { length: n, attributes: { ...position, getAngle: { value: turned, size: 1 }, ...color } } as never,
          positionFormat: 'XY',
          iconAtlas: busAtlas() as never,
          iconMapping: BUS_ICONS,
          getIcon: (_: unknown, { index }: { index: number }) => `${icons[index]}${name}`,
          getSize: iconSize(radius),
          sizeUnits: 'pixels',
          pickable: pick,
          parameters: OVER_TRAILS,
        })
        return [
          icon('-ring', `${id}-rings`, { getColor: [...surface, outline] }, false),
          icon('', id, { getColor: { value: colors, size: 4, normalized: true } }, pickable),
        ]
      }
      const litColors = new Uint8Array(4 * lits.length)
      lits.forEach((i, j) => litColors.set(color.subarray(4 * i, 4 * i + 4), 4 * j))
      return [
        trails && new TrailLayer({
          ...trailProps,
          id: 'trails',
          data: pathData(trails, paint(trails, trailColorOf, surface, spot === null ? TRAIL : FADED_TRAIL, fade)) as never,
          getWidth: width,
          pickable: !movie,
        }),
        lit && new LitTrailLayer({
          ...trailProps,
          id: 'lit-trails',
          data: pathData(lit, paint(lit, trailColorOf, surface, 1, fade)) as never,
          getWidth: min(12, width * LIT_WIDTH),
        }),
        // Copies of the positions: `heads`' arrays are rewritten by the next `headsAt`, perhaps before deck draws this
        // frame. Their rings are faint while a route is spotlit, as the faded buses' would otherwise stay
        ...marks('buses', null, color, spot === null ? 255 : FADED_BUS, !movie),
        ...lits.length > 0 ? marks('lit-buses', lits, litColors, 255) : [],
      ]
    })() : []
    drawn.current = hour ? t : null
    // The followed bus, ringed in the text's color, as the label naming it is
    const ring = hour && !Number.isNaN(lng) ? new ScatterplotLayer<readonly [number, number]>({
      id: 'followed',
      data: [[lng, lat]],
      getPosition: p => [p[0], p[1]],
      radiusUnits: 'pixels',
      getRadius: radius + RING_GAP,
      filled: false,
      stroked: true,
      lineWidthUnits: 'pixels',
      getLineWidth: RING_WIDTH,
      getLineColor: ink,
      parameters: OVER_TRAILS,
    }) : null
    overlay.current.setProps({
      onHover, onClick,
      layers: [
        ...buses,
        ring,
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
          parameters: OVER_TRAILS,
        }),
      ],
    })
  }, [hour, t, trail, trailSpan, trailFade, trailBy, trailColorOf, surface, spot, hold, route, trains, busColorOf, busShape, palette, llz, movie, onHover, onClick, lng, lat, ink])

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
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setPinned(null)
      setHovered(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const bin = found && hour ? hour.bins[found.point] : PARKED
  return <>
    <div className={focused ? 'bus-map focused' : 'bus-map'}>
      <div ref={container} className="canvas" role="application" aria-label="Map of moving buses" />
      {train && picked && (
        <aside ref={card} className={`segment-card bus-card${cardPinned ? ' pinned' : ''}`}>
          <header>
            <h3>PATH</h3>
            {cardPinned && <button type="button" className="close" aria-label="Close" onClick={() => { setPinned(null); setHovered(null) }}>×</button>}
          </header>
          <div className="big">
            <i style={{ background: `#${train.colors[0]}` }} />
            <b>{train.name}</b>
          </div>
          <p>To {train.headsign}{trainWhere(train) && <><br />{trainWhere(train)}</>}</p>
        </aside>
      )}
      {found && hour && picked && (
        <aside ref={card} className={`segment-card bus-card${cardPinned ? ' pinned' : ''}`}>
          <header>
            <h3>Route {hour.routes[found.track]}</h3>
            {cardPinned && <button type="button" className="close" aria-label="Close" onClick={() => { setPinned(null); setHovered(null) }}>×</button>}
          </header>
          {cardBy !== 'speed'
            ? <div className="big">
              <i style={{ background: routeColor(palette, mode, hour.routes[found.track], cardBy) }} />
              <b>{kindOf(hour.routes[found.track], cardBy)}</b>
            </div>
            : <div className="big">
              <i style={{ background: palette.speeds[bin] }} />
              <b>{speedText(bin, hour.speeds[found.point])}</b>
            </div>}
          <p>
            Bus {picked.vehicle}, on the {tripStart(hour.starts[found.track])} trip
            {cardBy !== 'speed' && <>: {speedText(bin, hour.speeds[found.point]).toLowerCase()}</>}
          </p>
          {cardPinned && (
            <button type="button" className="more" onClick={() => onRoute(route === null ? hour.routes[found.track] : null)}>
              {route === null ? `Show only route ${hour.routes[found.track]}` : 'Show all routes'}
            </button>
          )}
          {cardPinned && onFollow && (
            <button type="button" className="more" onClick={() => {
              const on = vehicle !== hour.vehicles[found.track]
              glideNext.current = on
              onFollow(on ? hour.vehicles[found.track] : null)
              // The bus is ringed, and named over the map, while it's followed
              setPinned(null)
              setHovered(null)
            }}>
              {vehicle === hour.vehicles[found.track] ? 'Stop following' : `Follow bus ${hour.vehicles[found.track]}`}
            </button>
          )}
        </aside>
      )}
    </div>
  </>
}

/** A route's color, by service or by route */
const routeColor = (palette: Palette, mode: Mode, route: string, colorBy: ColorBy) =>
  colorBy === 'route' ? routeHue(route, mode) : palette.services[serviceOf(route)]

/** A route's kind, in its card: its service, or its series when colored by route */
function kindOf(route: string, colorBy: ColorBy): string {
  const series = seriesOf(route)
  const label = colorBy === 'route' ? series === OTHER_SERIES ? 'Other routes' : SERIES[series].label : SERVICES[serviceOf(route)]
  return label.replace(/ \(.*/, '')
}

/** A key's title, for what it colors: buses and trails alike, or one of them */
const TITLES: Record<ColorBy, string> = { speed: 'Speed', service: 'Service', route: 'Route' }
const titleOf = (colorBy: ColorBy, of: 'buses' | 'trails' | null) =>
  of ? `${of === 'buses' ? 'Buses' : 'Trails'}: ${TITLES[colorBy].toLowerCase()}` : colorBy === 'speed' ? 'Bus speed' : TITLES[colorBy]

/**
 * What the colors mean: the buses', and the trails' if they're colored by something else (`keyed`). By service or
 * route, only those of `routes`, when given: those in view
 */
export function ColorKeys({ style, routes, ...props }: { style: Pick<MapStyle, 'busColors' | 'trailColors'>, palette: Palette, mode: Mode, routes?: ReadonlySet<string> | null }) {
  return <>{keyed(style).map(({ colorBy, of }) => <ColorKey key={colorBy} {...props} colorBy={colorBy} of={of} routes={routes} />)}</>
}

/** What `colorBy`'s colors mean */
export function ColorKey({ palette, mode, colorBy = 'speed', of = null, routes = null }: {
  palette: Palette
  mode: Mode
  colorBy?: ColorBy
  of?: 'buses' | 'trails' | null
  routes?: ReadonlySet<string> | null
}) {
  const title = <b>{titleOf(colorBy, of)}</b>
  if (colorBy === 'speed') return (
    <div className="map-key">
      {title}
      <ul>
        {[...SPEEDS.map(s => s.label), 'Waiting'].map((label, i) => (
          <li key={label}><i className="swatch" style={{ background: palette.speeds[i] }} />{label}</li>
        ))}
      </ul>
    </div>
  )
  const shown = routes && new Set([...routes].map(colorBy === 'service' ? serviceOf : seriesOf))
  if (colorBy === 'service') return (
    <div className="map-key">
      {title}
      <ul>
        {SERVICES.map((label, i) => !shown || shown.has(i) ? <li key={label}><i className="swatch" style={{ background: palette.services[i] }} />{label}</li> : null)}
      </ul>
    </div>
  )
  // By route: each series' arc of hues, as one chip
  return (
    <div className="map-key">
      {title}
      <ul>
        {[...SERIES.map(s => s.key), 'Other'].map((label, i) => !shown || shown.has(i) ? (
          <li key={label}>
            <i className="swatch arc" style={{ background: `linear-gradient(to right, ${seriesHues(i, mode).join(', ')})` }} />
            {label}
          </li>
        ) : null)}
      </ul>
    </div>
  )
}
