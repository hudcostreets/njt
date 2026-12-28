/**
 * The replay's buses colored by route, around the whole color wheel: each of NJ TRANSIT's route-number series (the 100s
 * run to New York, the 400s around Philadelphia, …) gets an arc of hues, and each route a hue in its series' arc. DOM-free.
 *
 * Hundreds of routes can't each have a color that names it: this makes neighboring routes, which often share streets,
 * look different, and keeps each series recognizable. The local routes (1–99) stay warm and New York's blue, as in
 * `SERVICES`' coarser grouping.
 */
import type { Mode } from './palette'

const { atan2, cbrt, cos, floor, max, min, PI, round, sin, sqrt } = Math

export interface Series {
  /** In a bus's card (up to the parenthesis) */
  label: string
  /** In the key: number first, to find a bus's route by */
  key: string
  /** Route numbers, `[from, to)` */
  from: number
  to: number
  /** OKLCH hues, degrees: the arc its routes' hues fill */
  hues: readonly [number, number]
  /** Lighter or darker than the rest, per theme, to set it apart from series it shares streets with */
  dl: Record<Mode, number>
}

/**
 * By route number, as NJ TRANSIT numbers its routes. Arcs and lightness are set so that series that share streets are
 * apart: 1–99, the 100s, 300s, 700s and 800s in the north; the 800s, 600s, 400s, 500s and 300s in the south. Checked
 * with the dataviz skill's validator at each arc's middle: those that share streets differ by ΔE 15 or more with full
 * color vision, and 8 or more for protan and deutan vision on the dark map (7.8 on the light one)
 */
export const SERIES: readonly Series[] = [
  { label: 'Local (1–99)', key: '1–99 Local', from: 0, to: 100, hues: [30, 75], dl: { dark: -.03, light: 0 } },
  { label: 'To New York (100s)', key: '100s New York', from: 100, to: 200, hues: [225, 265], dl: { dark: -.06, light: -.07 } },
  { label: 'Express (300s)', key: '300s Express', from: 300, to: 400, hues: [90, 120], dl: { dark: .12, light: .13 } },
  { label: 'Philadelphia area (400s)', key: '400s Philadelphia', from: 400, to: 500, hues: [280, 315], dl: { dark: -.02, light: -.02 } },
  { label: 'Atlantic City area (500s)', key: '500s Atlantic City', from: 500, to: 600, hues: [185, 215], dl: { dark: .02, light: 0 } },
  { label: 'Trenton area (600s)', key: '600s Trenton', from: 600, to: 700, hues: [0, 22], dl: { dark: -.07, light: -.06 } },
  { label: 'Bergen & Passaic (700s)', key: '700s Bergen, Passaic', from: 700, to: 800, hues: [135, 175], dl: { dark: .04, light: -.03 } },
  { label: 'Central Jersey (800s)', key: '800s Central Jersey', from: 800, to: 900, hues: [330, 355], dl: { dark: .08, light: .11 } },
]
/** Index after `SERIES`': the few routes in none (the 200s, 900s), in gray */
export const OTHER_SERIES = SERIES.length

/** A route's number: `GO25` (Newark's GO buses) is 25; null for one without */
export function routeNumber(route: string): number | null {
  const m = route.match(/^(?:go)?(\d+)$/i)
  return m ? Number(m[1]) : null
}

export function seriesOf(route: string): number {
  const n = routeNumber(route)
  if (n === null) return OTHER_SERIES
  const i = SERIES.findIndex(s => n >= s.from && n < s.to)
  return i < 0 ? OTHER_SERIES : i
}

/** Golden-ratio steps: consecutive numbers land far apart, and any run of them spreads evenly */
const PHI = (sqrt(5) - 1) / 2
const frac = (x: number) => x - floor(x)

/** Lightness and chroma per theme: bright on the dark map, deeper on the light one */
const TONE: Record<Mode, { l: number, c: number, dl: number }> = {
  dark: { l: .74, c: .15, dl: .05 },
  light: { l: .6, c: .16, dl: .05 },
}

/** A route's color, `#rrggbb`: the same every day, for its number (or name, for the few without one) */
export function routeHue(route: string, mode: Mode): string {
  const { l, c, dl } = TONE[mode]
  const n = routeNumber(route) ?? [...route].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 1_000_003, 0)
  const series = seriesOf(route)
  // Lighter or darker, on a second golden-ratio sequence, so that routes close in hue still differ
  const shade = l + dl * (2 * frac(n * PHI * PHI + .5) - 1)
  if (series === OTHER_SERIES) return oklch(shade, 0, 0)
  const { hues: [lo, hi], dl: offset } = SERIES[series]
  return oklch(shade + offset[mode], c, lo + frac(n * PHI) * (hi - lo))
}

/** A series' arc, for its swatch in the key: a few of its hues */
export function seriesHues(series: number, mode: Mode, stops = 4): string[] {
  const { l, c } = TONE[mode]
  if (series === OTHER_SERIES) return [oklch(l, 0, 0)]
  const { hues: [lo, hi], dl } = SERIES[series]
  return Array.from({ length: stops }, (_, i) => oklch(l + dl[mode], c, lo + (hi - lo) * i / (stops - 1)))
}

/** OKLCH to `#rrggbb`, lowering chroma until it fits in sRGB */
export function oklch(l: number, c: number, h: number): string {
  for (let chroma = c; ; chroma = max(0, chroma - .005)) {
    const rgb = oklabToSrgb(l, chroma * cos(h * PI / 180), chroma * sin(h * PI / 180))
    if (chroma === 0 || rgb.every(v => v >= 0 && v <= 1)) {
      return `#${rgb.map(v => round(255 * min(1, max(0, v))).toString(16).padStart(2, '0')).join('')}`
    }
  }
}

/** Björn Ottosson's OKLab, to gamma-encoded sRGB in [0, 1] (or past it, out of gamut) */
function oklabToSrgb(L: number, a: number, b: number): [number, number, number] {
  const l = (L + .3963377774 * a + .2158037573 * b) ** 3
  const m = (L - .1055613458 * a - .0638541728 * b) ** 3
  const s = (L - .0894841775 * a - 1.2914855480 * b) ** 3
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + .2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s,
    -.0041960863 * l - .7034186147 * m + 1.7076147010 * s,
  ]
  return linear.map(v => v <= .0031308 ? 12.92 * v : 1.055 * (v < 0 ? -((-v) ** (1 / 2.4)) : v ** (1 / 2.4)) - .055) as [number, number, number]
}

/** For tests: a color's OKLCH hue, degrees */
export function hueOf(hex: string): number {
  const [r, g, b] = [1, 3, 5].map(i => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255
    return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4
  })
  const l = cbrt(.4122214708 * r + .5363037204 * g + .0514459929 * b)
  const m = cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b)
  const s = cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b)
  const a = 1.9779984951 * l - 2.4285922050 * m + .4505937099 * s
  const bb = .0259040371 * l + .7827717662 * m - .8086757660 * s
  return (atan2(bb, a) * 180 / PI + 360) % 360
}
