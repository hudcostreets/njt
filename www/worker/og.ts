/**
 * Link-preview cards (1200×630), drawn per request with Satori (via `workers-og`): the map at the link's own time of
 * day, and the archive's health. Satori needs `display:flex` on every multi-child element and treats whitespace
 * between tags as children, so markup is built without any. The map is an SVG `<img>`; all text is HTML.
 */
import { ImageResponse } from 'workers-og'
import { BUCKETS, bucketIndex, hours, minutes, periodPhrase, type Period } from '../src/lib/corridors'
import { captured, fmtShare, hoursOf, type HealthPayload } from '../src/lib/health'
import { PALETTES } from '../src/lib/palette'
import ogDataJson from './og-data.json'
import { MAP_H, MAP_W, type OgData } from './og-types'

const data = ogDataJson as unknown as OgData
const { ramp, surface } = PALETTES.dark

const W = 1200
const H = 630
const PAD = 48
const TEXT = '#e8e8f0'
const MUTED = '#a0a0b0'
const SITE = 'njt.hccs.dev'

export interface MapView { period: Period, stopping: boolean }

// Full Inter (v3.19), as hbt's cards use
const FONT_BASE = 'https://cdn.jsdelivr.net/gh/rsms/inter@v3.19/docs/font-files'
let fontsPromise: Promise<ArrayBuffer[]> | null = null
function loadFonts(): Promise<ArrayBuffer[]> {
  fontsPromise ??= Promise.all(['Inter-Regular.woff', 'Inter-Bold.woff'].map(async f => {
    const r = await fetch(`${FONT_BASE}/${f}`, { cf: { cacheTtl: 30 * 86400, cacheEverything: true } })
    if (!r.ok) throw new Error(`font ${f}: ${r.status}`)
    return r.arrayBuffer()
  }))
  fontsPromise.catch(() => { fontsPromise = null })
  return fontsPromise
}

const esc = (s: string): string => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
const div = (style: string, inner = ''): string => `<div style="display:flex;${style}">${inner}</div>`
const span = (style: string, text: string): string => `<span style="display:flex;${style}">${esc(text)}</span>`

export function mapTitles({ period, stopping }: MapView): { title: string, subtitle: string } {
  const meta = data.periods[period]
  return {
    title: 'How often the bus comes',
    subtitle: `Hudson County, weekday ${periodPhrase(meta)} (${hours(meta)})${stopping ? ', buses that stop' : ''}`,
  }
}

function mapSvg(key: string): string {
  // Least frequent first, so busy streets draw on top
  const groups = BUCKETS.map((b, i) => {
    const d = data.segments.filter(s => s.hw[key] !== null && bucketIndex(s.hw[key]!) === i).map(s => s.d).join('')
    return `<path d="${d}" stroke="${ramp[i]}" stroke-width="${(b.width * .75).toFixed(1)}" fill="none" stroke-linejoin="round" stroke-linecap="round"/>`
  }).reverse().join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${MAP_W}" height="${MAP_H}" viewBox="0 0 ${MAP_W} ${MAP_H}"><path d="${data.county}Z" fill="#24243f" stroke="#4a4a70" stroke-width="1.5"/>${groups}</svg>`
}

/** The map's card: its streets are named from OpenStreetMap (ODbL), so the foot credits it */
export function mapCard(view: MapView): string {
  const key = `${view.period}${view.stopping ? '_s' : ''}`
  const { title, subtitle } = mapTitles(view)
  const rows = data.streets[key].slice(0, 5).map(s =>
    div('flex-direction:row;align-items:center;margin-bottom:12px;',
      div(`width:8px;height:38px;border-radius:3px;margin-right:14px;background:${ramp[bucketIndex(s.hw)]};`) +
      div('flex-direction:column;flex-grow:1;', span(`font-size:24px;color:${TEXT};`, s.street.replace('Transportation', 'Transit')) + span(`font-size:17px;color:${MUTED};`, s.dir)) +
      span(`font-size:26px;font-weight:700;margin-left:16px;flex-shrink:0;color:${TEXT};`, `every ${minutes(s.hw)}`)),
  ).join('')
  const text = div(`width:${W - MAP_W}px;height:${H}px;flex-direction:column;padding:${PAD - 6}px 24px ${PAD - 12}px ${PAD}px;`,
    span(`font-size:54px;font-weight:700;line-height:1.05;color:${TEXT};`, title) +
    span(`font-size:24px;line-height:1.3;color:${MUTED};margin-top:12px;margin-bottom:26px;`, subtitle) +
    rows +
    div('flex-grow:1;flex-direction:column;justify-content:flex-end;', span(`font-size:20px;color:${MUTED};`, `${SITE} · Street names © OpenStreetMap`)))
  return div(`width:${W}px;height:${H}px;background:${surface};flex-direction:row;font-family:'Inter';`,
    text + `<img src="data:image/svg+xml;base64,${btoa(mapSvg(key))}" width="${MAP_W}" height="${MAP_H}"/>`)
}

/** Title, one big figure, and what it means */
function figureCard(title: string, figure: string, caption: string): string {
  return div(`width:${W}px;height:${H}px;background:${surface};flex-direction:column;justify-content:space-between;padding:${PAD}px;font-family:'Inter';`,
    span(`font-size:54px;font-weight:700;color:${TEXT};`, title) +
    div('flex-direction:column;', span(`font-size:170px;font-weight:700;line-height:1.15;color:${ramp[1]};`, figure) + span(`font-size:32px;color:${TEXT};margin-top:18px;`, caption)) +
    span(`font-size:22px;color:${MUTED};`, SITE))
}

export function healthCard({ history, firing }: HealthPayload): string {
  const share = captured(hoursOf(history).map(h => h.hour))
  const status = firing.length ? 'Something needs attention right now.' : 'No problems right now.'
  return figureCard('An archive of NJ TRANSIT bus data',
    share === null ? 'Starting' : fmtShare(share),
    share === null ? 'The first hour is being recorded.' : `of minutes captured over ${history.length === 1 ? 'the first day' : `the past ${history.length} days`}. ${status}`)
}

export async function png(html: string, maxAge: number): Promise<Response> {
  const [regular, bold] = await loadFonts()
  return new ImageResponse(html, {
    width: W,
    height: H,
    fonts: [
      { name: 'Inter', data: regular, weight: 400, style: 'normal' },
      { name: 'Inter', data: bold, weight: 700, style: 'normal' },
    ],
    headers: { 'Cache-Control': `public, max-age=${maxAge}` },
  })
}
