/** What a downloaded video of `/replay` covers, and the movie-mode page that draws it. DOM-free. */
import { llzParam, type LLZ } from 'use-prms'
import { dayEnd, encodeEt, etDay } from './et'
import type { Mode } from './palette'
import { nearestRate, rateParam } from './rates'
import { BIN_S } from './replay'

const { floor, max, round } = Math

export const SIZES = {
  square: { label: 'Square', width: 1080, height: 1080 },
  landscape: { label: 'Landscape', width: 1920, height: 1080 },
  portrait: { label: 'Portrait', width: 1080, height: 1920 },
} as const
export type Size = keyof typeof SIZES

/** How much of the day, in seconds; `day`: to its end */
export const RANGES = { '30m': 1800, '1h': 3600, '3h': 10800, day: Infinity } as const
export type Range = keyof typeof RANGES

/** Seconds of video */
export const LENGTHS = { 15: 15, 30: 30, 60: 60 } as const
export type Length = keyof typeof LENGTHS

export const FPS = 30
/** Canvas pixels per CSS pixel in the movie page, so that its CSS size is the video's over this (as `movie.mjs` draws) */
export const PX = 1.5

/** The moment shown, to the minute, as the movie page's URL has it */
export const clipStart = (t: number): number => floor(t / 60) * 60

/** Where a clip from `from` ends: `range` later, or the day's end, or the last moment captured, whichever is first */
export function clipEnd(from: number, range: Range, covered: Map<number, number>): number {
  const last = max(...covered.keys()) + BIN_S
  return Math.min(from + RANGES[range], dayEnd(etDay(from)), last)
}

// Always written out, so the movie page shows this view rather than its own default for its size
const viewParam = llzParam({ default: { lat: 0, lng: 0, zoom: 0 } })

/**
 * The movie-mode page for a clip: its frames from the URL (`clip`, `mlen`, `cfps`, as ctbk names them), drawn at `px`,
 * with the view carried over. `x`, the speed nearest the video's pace, sizes the trails as watching at it would.
 */
export function movieUrl({ from, to, seconds, llz, route, mode }: {
  from: number
  to: number
  seconds: number
  llz: LLZ
  route: string | null
  mode: Mode
}): string {
  const params = new URLSearchParams({
    mv: '',
    px: `${PX}`,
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
  return `/replay?${params.toString().replace(/^mv=&/, 'mv&')}`
}

/** `njt-replay-261220T0800-1h`, `…-45m` */
export function videoName(from: number, to: number): string {
  const minutes = round((to - from) / 60)
  return `njt-replay-${encodeEt(from)}-${minutes % 60 ? `${minutes}m` : `${minutes / 60}h`}`
}
