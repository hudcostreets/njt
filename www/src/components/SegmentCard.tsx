import {
  bucketIndex, extent, measure, minutes, mixText, perHour, periodPhrase, PERIODS, titleOf,
  type CorridorsMeta, type Segment, type View,
} from '../lib/corridors'
import type { Palette } from '../lib/palette'
import type { Show } from './BusMap'

const ROUTES_SHOWN = 6
const count = (n: number) => n.toLocaleString()

/** Riders on board here on a weekday, by route, if Jersey City's counts cover it */
function Riders({ p, pinned }: { p: Segment['properties'], pinned: boolean }) {
  if (p.riders === undefined) return null
  const routes = p.riders_routes ?? []
  const shown = pinned ? routes : routes.slice(0, ROUTES_SHOWN)
  const through = routes.filter(r => r.at_least).map(r => r.route)
  return <>
    <div className="big">
      <i style={{ background: 'var(--riders)' }} />
      <div>
        <b>{p.riders_at_least && 'At least '}{count(p.riders)} riders on board</b>
        <div className="muted">on an average weekday, all day, April 2025</div>
      </div>
    </div>
    <table className="routes">
      <thead><tr><th scope="col">Route</th><th scope="col" className="num">Buses</th><th scope="col" className="num">Riders</th><th scope="col" className="num">Per bus</th></tr></thead>
      <tbody>
        {shown.map(r => (
          <tr key={r.route}>
            <td>{r.route}</td>
            <td className="num">{r.trips}</td>
            <td className="num">{r.at_least && '≥ '}{count(r.riders)}</td>
            <td className="num">{r.at_least && '≥ '}{Math.round(r.riders / r.trips)}</td>
          </tr>
        ))}
      </tbody>
    </table>
    {routes.length > shown.length && <p className="muted">and {routes.length - shown.length} more: click to see all</p>}
    {through.length > 0 && (
      <p className="muted">
        Route {through.join(', ')} {through.length === 1 ? 'passes' : 'pass'} through Jersey City: riders who stay on all the way through weren&rsquo;t counted.
      </p>
    )}
    {p.riders_uncounted && <p className="muted">Also here, not counted: route {p.riders_uncounted.join(', ')}.</p>}
  </>
}

const ridersText = (p: Segment['properties']) => p.riders === undefined
  ? 'no rider counts'
  : `${p.riders_at_least ? 'at least ' : ''}${count(p.riders)} riders`

/** One street segment, one direction: how often, by which routes, and at other times of day */
export function SegmentCard({ segment, opposite, meta, view, palette, show, pinned, onClose }: {
  segment: Segment
  opposite: Segment | null
  meta: CorridorsMeta
  view: View
  palette: Palette
  show: Show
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
  const header = (
    <header>
      <div>
        <h3>{titleOf(p)}</h3>
        <div className="muted">{[p.dir, extent(p)].filter(Boolean).join(' · ')}</div>
      </div>
      {pinned && <button type="button" className="close" aria-label="Close" onClick={onClose}>×</button>}
    </header>
  )
  // The riders view has no time of day: riders, then how often buses come now
  if (show === 'riders') return <>
    {header}
    <Riders p={p} pinned={pinned} />
    <p className="muted">Buses today, a bus every&hellip;</p>
    <table className="times">
      <thead><tr>{PERIODS.map(id => <th key={id} scope="col">{meta.periods[id].label}</th>)}</tr></thead>
      <tbody><tr>{PERIODS.map(id => <td key={id}>{minutes(measure(p, 'hw', { ...view, period: id }))}</td>)}</tr></tbody>
    </table>
    {opposite && <p className="muted">Other direction ({opposite.properties.dir.toLowerCase()}): {ridersText(opposite.properties)}.</p>}
  </>
  return <>
    {header}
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
    {p.riders !== undefined && <div className="riders"><Riders p={p} pinned={pinned} /></div>}
    {opposite && (
      <p className="muted">
        Other direction ({opposite.properties.dir.toLowerCase()}): {measure(opposite.properties, 'n', view)
          ? `every ${minutes(measure(opposite.properties, 'hw', view))}, ${perHour(measure(opposite.properties, 'bph', view))}`
          : 'no buses in this period'}.
      </p>
    )}
  </>
}
