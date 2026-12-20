import {
  bucketIndex, extent, measure, minutes, mixText, perHour, periodPhrase, PERIODS, titleOf,
  type CorridorsMeta, type Segment, type View,
} from '../lib/corridors'
import type { Palette } from '../lib/palette'

const ROUTES_SHOWN = 6

/** One street segment, one direction: how often, by which routes, and at other times of day */
export function SegmentCard({ segment, opposite, meta, view, palette, pinned, onClose }: {
  segment: Segment
  opposite: Segment | null
  meta: CorridorsMeta
  view: View
  palette: Palette
  pinned: boolean
  onClose: () => void
}) {
  const p = segment.properties
  const period = meta.periods[view.period]
  const hw = measure(p, 'hw', view)
  const shw = measure(p, 'shw', view)
  const countKey = view.stopping ? `${view.period}_s` : view.period
  const routes = p.routes.filter(r => r[countKey]).sort((a, b) => Number(b[countKey]) - Number(a[countKey]))
  const shown = pinned ? routes : routes.slice(0, ROUTES_SHOWN)
  const passing = p[`${view.period}_n`] as number
  const stopping = p[`${view.period}_n_s`] as number
  return <>
    <header>
      <div>
        <h3>{titleOf(p)}</h3>
        <div className="muted">{[p.dir, extent(p)].filter(Boolean).join(' · ')}</div>
      </div>
      {pinned && <button type="button" className="close" aria-label="Close" onClick={onClose}>×</button>}
    </header>
    {hw === null
      ? <p>No buses in this period{view.stopping && ' stop here'}.</p>
      : <>
        <div className="big">
          <i style={{ background: palette.ramp[bucketIndex(hw)] }} />
          <div>
            <b>Every {minutes(hw)}</b>
            <div className="muted">{perHour(measure(p, 'bph', view))}, {periodPhrase(period)}</div>
          </div>
        </div>
        {shw !== null && (
          <p className="muted">
            That&rsquo;s if evenly spaced. As scheduled, the average wait is {minutes(Math.round(shw * 5) / 10)}, like a bus every {minutes(shw)}.
          </p>
        )}
        <p>{mixText(segment, view, meta.frequent_min)}</p>
        {!view.stopping && stopping < passing && (
          <p>{stopping ? `${stopping} of these ${passing} buses stop within ${meta.near_stop_m} m.` : 'None of these buses stop near here.'}</p>
        )}
      </>}
    <table className="times">
      <thead><tr>{PERIODS.map(id => <th key={id} scope="col" className={id === view.period ? 'on' : ''}>{meta.periods[id].label}</th>)}</tr></thead>
      <tbody><tr>{PERIODS.map(id => <td key={id} className={id === view.period ? 'on' : ''}>{minutes(measure(p, 'hw', { ...view, period: id }))}</td>)}</tr></tbody>
    </table>
    {routes.length > 0 && (
      <table className="routes">
        <thead><tr><th scope="col">Route</th><th scope="col">Toward</th><th scope="col" className="num">Every</th></tr></thead>
        <tbody>
          {shown.map(r => (
            <tr key={`${r.route}|${r.to}`}>
              <td>{r.route}</td>
              <td>{r.to}</td>
              <td className="num">{minutes(Math.round(600 * (period.end - period.start) / Number(r[countKey])) / 10)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    )}
    {routes.length > shown.length && <p className="muted">and {routes.length - shown.length} more: click to see all</p>}
    {opposite && (
      <p className="muted">
        Other direction ({opposite.properties.dir.toLowerCase()}): {measure(opposite.properties, 'n', view)
          ? `every ${minutes(measure(opposite.properties, 'hw', view))}, ${perHour(measure(opposite.properties, 'bph', view))}`
          : 'no buses in this period'}.
      </p>
    )}
  </>
}
