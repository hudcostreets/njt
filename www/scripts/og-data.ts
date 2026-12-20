/**
 * Precompute what the link-preview cards draw (`worker/og.ts`), so the Worker bundles ~100KB of simplified geometry
 * rather than the 2MB map data. Uses the site's own helpers, so cards match the page.
 * Output: `worker/og-data.json` (generated; gitignored). `deploy:worker` and `typecheck:worker` run it first.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FeatureCollection, Polygon, Position } from 'geojson'
import { busiestStreets, measure, PERIODS, type Corridors, type Period } from '../src/lib/corridors'
import { MAP_H, MAP_W, type OgData } from '../worker/og-types'

const root = join(import.meta.dirname, '../..')
const read = <T>(path: string): T => JSON.parse(readFileSync(join(root, path), 'utf8'))
const corridors = read<Corridors>('corridors/corridors.geojson')
const county = read<FeatureCollection<Polygon>>('corridors/hudson.geojson')

// Fit the county to the card's map panel
const outline = county.features[0].geometry.coordinates[0]
const PAD = 14
const k = Math.cos(40.73 * Math.PI / 180)
const xs = outline.map(([x]) => x * k), ys = outline.map(([, y]) => y)
const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
const scale = Math.min((MAP_W - 2 * PAD) / (x1 - x0), (MAP_H - 2 * PAD) / (y1 - y0))
const dx = (MAP_W - scale * (x1 - x0)) / 2, dy = (MAP_H - scale * (y1 - y0)) / 2
const project = ([lng, lat]: Position): [number, number] => [dx + (lng * k - x0) * scale, dy + (y1 - lat) * scale]

/** SVG path, dropping points under `min` px from the last one kept */
function path(line: Position[], min: number): string {
  const points = line.map(project)
  const kept = points.filter((p, i) => i === 0)
  for (const p of points.slice(1, -1)) {
    const last = kept[kept.length - 1]
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= min) kept.push(p)
  }
  kept.push(points[points.length - 1])
  return `M${kept.map(p => p.map(v => v.toFixed(1)).join(' ')).join('L')}`
}

const views = PERIODS.flatMap(period => [false, true].map(stopping => ({ period, stopping })))
const out: OgData = {
  feedVersion: corridors.metadata.feed_version,
  periods: corridors.metadata.periods,
  county: path(outline, 1),
  segments: corridors.features.filter(f => f.properties.in_county).map(f => ({
    d: path(f.geometry.coordinates, 2.5),
    hw: Object.fromEntries(views.map(v => [`${v.period}${v.stopping ? '_s' : ''}`, measure(f.properties, 'hw', v)])),
  })),
  streets: Object.fromEntries(views.map(v => [
    `${v.period}${v.stopping ? '_s' : ''}`,
    busiestStreets(corridors, v).slice(0, 6).map(f => ({ street: f.properties.street!, dir: f.properties.dir, hw: measure(f.properties, 'hw', v)!, bph: measure(f.properties, 'bph', v) })),
  ])) as Record<Period, OgData['streets'][string]>,
}
const file = join(import.meta.dirname, '../worker/og-data.json')
writeFileSync(file, JSON.stringify(out))
console.error(`${file}: ${Math.round(JSON.stringify(out).length / 1000)} KB, ${out.segments.length} segments`)
