import { PERIODS, type Period } from '../lib/corridors'
import type { Palette } from '../lib/palette'
import type { RouteInfo } from '../lib/routeMap'
import type { Here, Width } from './RouteMap'

const STREETS_SHOWN = 6
const SHORT: Record<Period, string> = { am: 'AM peak', md: 'Midday', pm: 'PM peak', ev: 'Evening' }
const rate = (n: number): string => n === 0 ? '–' : n < 10 ? String(Math.round(n * 10) / 10) : String(Math.round(n))
const ridersText = (n: number, atLeast: boolean | undefined): string => `${atLeast ? 'at least ' : ''}${n.toLocaleString('en-US')}`

/** Riders on board where the pointer is, and on the route's busiest counted street. Counts are Jersey City's only */
function Riders({ info, here, width }: { info: RouteInfo, here: Here | null, width: Width }) {
  const { busiest } = info
  const lines: string[] = []
  if (here?.counted && here.riders !== undefined) lines.push(`Here${here.name ? ` (${here.name})` : ''}: ${ridersText(here.riders, here.atLeast)}`)
  else if (here && width === 'riders') lines.push('Here: not counted (Jersey City only)')
  if (busiest && busiest.name !== here?.name) lines.push(`Busiest counted street: ${busiest.name ?? 'unnamed'}, ${ridersText(busiest.riders, busiest.atLeast)}`)
  if (!busiest && !here && width === 'riders') lines.push('None counted (Jersey City only)')
  if (!lines.length) return null
  return <>
    <p className="muted">Riders on board a weekday, both directions, April 2025</p>
    <ul className="riders">{lines.map(l => <li key={l}>{l}</li>)}</ul>
    {(here?.atLeast || busiest?.atLeast) && <p className="muted">&ldquo;At least&rdquo;: riders riding through Jersey City, or a direction without counts, are missing.</p>}
  </>
}

export function RouteCard({ info, here, width, palette, pinned, onClose, trunk }: {
  info: RouteInfo
  /** The street under the pointer */
  here: Here | null
  width: Width
  palette: Palette
  pinned: boolean
  onClose: () => void
  trunk: boolean
}) {
  const streets = pinned ? info.streets : info.streets.slice(0, STREETS_SHOWN)
  const more = info.streets.length - streets.length
  return <>
    <header>
      <div className="big">
        <i style={{ background: info.color < 0 ? palette.trunk : palette.routes[info.color] }} />
        <div>
          <h3>{trunk ? 'Lincoln Tunnel routes' : `Route ${info.route}`}</h3>
          <div className="muted">{trunk ? `${info.members!.length} routes, as one line where 10 or more share a street` : info.to.join(' · ')}</div>
        </div>
      </div>
      {pinned && <button type="button" className="close" aria-label="Close" onClick={onClose}>×</button>}
    </header>
    <p className="muted">{trunk ? 'Buses an hour leaving Port Authority, all routes together' : 'Buses an hour each way, at its busiest point in the county'}</p>
    <table className="times">
      <thead><tr>{PERIODS.map(p => <th key={p}>{SHORT[p]}</th>)}</tr></thead>
      <tbody><tr>{PERIODS.map(p => <td key={p}>{rate(info.bph[p])}</td>)}</tr></tbody>
    </table>
    {trunk
      ? <p>{info.members!.join(', ')}</p>
      : <p><span className="muted">Streets: </span>{streets.join(', ')}{more > 0 && `, and ${more} more`}</p>}
    <Riders info={info} here={here} width={width} />
    {!pinned && <p className="muted">Click to keep this route lit.</p>}
  </>
}
