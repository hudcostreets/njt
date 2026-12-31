/** What a downloaded video of `/replay` covers, how it's framed, and the movie-mode page that draws it. DOM-free. */
import { llzParam, type LLZ } from 'use-prms'
import { dayEnd, encodeEt, etDay } from './et'
import type { Mode } from './palette'
import { nearestRate, rateParam } from './rates'
import { BIN_S, MAP_STYLE, type MapStyle } from './replay'

const { abs, ceil, exp, floor, log, log2, max, min, round } = Math

export type Dims = { width: number, height: number }

/** A video's shape, as its width to its height */
export const SHAPES = {
  square: { label: 'Square', aspect: [1, 1] },
  wide: { label: 'Wide', aspect: [16, 9] },
  tall: { label: 'Tall', aspect: [9, 16] },
} as const
export type Shape = keyof typeof SHAPES

/** A video's short side, in pixels: how sharp it is, and how big a file. Its layout is the frame's, whichever this is */
export const RESOLUTIONS = [540, 720, 1080] as const
export type Resolution = typeof RESOLUTIONS[number]

/** A video's pixels */
export function videoSize(shape: Shape, short: Resolution): Dims {
  const [w, h] = SHAPES[shape].aspect
  return w < h ? { width: short, height: short * h / w } : { width: short * w / h, height: short }
}

/** The shape nearest a box's: the default for framing a video on it */
export function nearestShape({ width, height }: Dims): Shape {
  const off = (s: Shape) => abs(log(SHAPES[s].aspect[0] / SHAPES[s].aspect[1]) - log(width / height))
  return (Object.keys(SHAPES) as Shape[]).reduce((a, b) => off(b) < off(a) ? b : a)
}

/** The movie page's least short side, CSS px: a smaller frame is drawn this size, so its clock and key don't crowd it */
export const MIN_PAGE = 360

export type Framing = {
  /** On the map, CSS px: the shape, as large as fits with a margin, and centered, so that the map's center is the video's */
  frame: Dims & { left: number, top: number }
  /** The movie page that draws the video: the frame's size (or `MIN_PAGE`), in whole CSS px, so it lays out the same */
  page: Dims
  /** The frame's size over the page's: about 1, or less where the page is held to `MIN_PAGE` */
  scale: number
}

/** Framing a video of `shape` on a map `box` (CSS px) */
export function framing(box: Dims, shape: Shape, margin = 16): Framing {
  const [aw, ah] = SHAPES[shape].aspect
  // In units of the aspect, so that both of the page's sides are whole pixels
  const fit = min((box.width - 2 * margin) / aw, (box.height - 2 * margin) / ah)
  const n = max(ceil(MIN_PAGE / min(aw, ah)), round(fit))
  const [width, height] = [aw * fit, ah * fit]
  return {
    frame: { width, height, left: (box.width - width) / 2, top: (box.height - height) / 2 },
    page: { width: aw * n, height: ah * n },
    scale: fit / n,
  }
}

/** The view the movie page needs to show what the frame does: the same center, zoomed in as much as the page is larger */
export const frameView = ({ lat, lng, zoom }: LLZ, scale: number): LLZ => ({ lat, lng, zoom: zoom - log2(scale) })

/**
 * How many bytes a video comes to, at most: the bitrate mediabunny aims for at `tk-movie`'s quality (`'high'`), in
 * H.264. A phone's hardware encoder hits it (22.9 MB for 1080 × 1920 × 30 s); desktop Chrome encodes at a fixed quality,
 * and a dark map comes to about half. Browsers that record WebM (VP9) need about 0.6 of it.
 */
export function videoBytes({ width, height }: Dims, seconds: number): number {
  const bitrate = 3e6 * (width * height / (1920 * 1080)) ** 0.95 * 0.3 * exp(2.5538 * 0.75)
  return bitrate * seconds / 8
}

/** `6.1 MB`, `23 MB` */
export const mb = (bytes: number): string => `${+(bytes / 1e6).toPrecision(2)}\u00a0MB`

/** How much of the day, in seconds; `day`: to its end */
export const RANGES = { '30m': 1800, '1h': 3600, '3h': 10800, day: Infinity } as const
export type Range = keyof typeof RANGES

/** Seconds of video */
export const LENGTHS = { 15: 15, 30: 30, 60: 60 } as const
export type Length = keyof typeof LENGTHS

export const FPS = 30

/** The moment shown, to the minute, as the movie page's URL has it */
export const clipStart = (t: number): number => floor(t / 60) * 60

/** Where a clip from `from` ends: `range` later, or the day's end, or the last moment captured, whichever is first */
export function clipEnd(from: number, range: Range, covered: Map<number, number>): number {
  const last = max(...covered.keys()) + BIN_S
  return min(from + RANGES[range], dayEnd(etDay(from)), last)
}

// Always written out, so the movie page shows this view rather than its own default for its size
const viewParam = llzParam({ default: { lat: 0, lng: 0, zoom: 0 } })

/**
 * The movie-mode page for a clip: its frames from the URL (`clip`, `mlen`, `cfps`, as ctbk names them), its canvases'
 * pixels per CSS pixel (`px`: the video's width over the page's), and the view. `x`, the speed nearest the video's pace,
 * sizes the trails as watching at it would.
 */
/**
 * How long a video shows the map's credits: its first seconds (then they fade), throughout, or not at all, leaving the
 * crediting to whoever shares it. OpenStreetMap's guidelines ask only that a video's credit be "on screen long enough to be
 * read", or in its end credits or description, with openstreetmap.org/copyright
 */
export const CREDITS = {
  start: { label: 'First\u00a05\u00a0s', seconds: 5 },
  all: { label: 'Throughout', seconds: null },
  off: { label: 'Off', seconds: 0 },
} as const
export type Credits = keyof typeof CREDITS
/** After their time, credits fade out over this long */
export const FADE_S = 1

/** How opaque the credits are, `at` seconds into a video that shows them for `showFor` seconds (null: throughout) */
export function creditsAlpha(at: number, showFor: number | null): number {
  if (showFor === null) return 1
  if (showFor === 0) return 0
  return max(0, min(1, 1 - (at - showFor) / FADE_S))
}

/** A movie page's `cr`: how long its credits show, as `CREDITS`' `seconds` */
export function creditsParam(q: URLSearchParams): number | null {
  const cr = q.get('cr')
  const seconds = cr ? Number(cr) : NaN
  return seconds >= 0 ? seconds : null
}

export function movieUrl({ from, to, seconds, llz, route, follow = null, mode, px, credits = null, ...style }: {
  from: number
  to: number
  seconds: number
  llz: LLZ
  route: string | null
  /** A bus the view follows (`f`): its vehicle */
  follow?: string | null
  mode: Mode
  px: number
  /** How long the credits show (`CREDITS`); null, throughout */
  credits?: number | null
} & Partial<MapStyle>): string {
  const params = new URLSearchParams({
    mv: '',
    px: `${+px.toFixed(6)}`,
    t: encodeEt(from),
    clip: `${encodeEt(from)}-${encodeEt(to)}`,
    mlen: `${seconds}`,
    cfps: `${FPS}`,
    ll: viewParam.encode(llz)!,
    T: mode === 'light' ? 'l' : 'd',
  })
  const x = rateParam.encode(nearestRate((to - from) / 60 / seconds))
  if (x) params.set('x', x)
  if (route) params.set('r', route)
  if (follow) params.set('f', follow)
  const { busColors, busShape, trailColors, trailLength, trailSpan, trailFade } = { ...MAP_STYLE, ...style }
  if (busColors !== MAP_STYLE.busColors) params.set('c', busColors)
  if (busShape !== MAP_STYLE.busShape) params.set('bs', busShape)
  if (trailColors !== MAP_STYLE.trailColors) params.set('tr', trailColors)
  if (trailLength !== MAP_STYLE.trailLength) params.set('tl', trailLength)
  if (trailSpan !== MAP_STYLE.trailSpan) params.set('ts', trailSpan)
  if (trailFade !== MAP_STYLE.trailFade) params.set('tf', trailFade)
  if (credits !== null) params.set('cr', `${credits}`)
  return `/replay?${params.toString().replace(/^mv=&/, 'mv&')}`
}

/** `njt-replay-261220T0800-1h`, `…-45m`; with buses colored other than by speed, `…-1h-route` */
export function videoName(from: number, to: number, busColors: MapStyle['busColors'] = MAP_STYLE.busColors): string {
  const minutes = round((to - from) / 60)
  return `njt-replay-${encodeEt(from)}-${minutes % 60 ? `${minutes}m` : `${minutes / 60}h`}${busColors === MAP_STYLE.busColors ? '' : `-${busColors}`}`
}
