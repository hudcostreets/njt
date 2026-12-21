import { PERIODS, type Period } from '../lib/corridors'
import type { Palette } from '../lib/palette'
import type { RouteInfo } from '../lib/routeMap'

const STREETS_SHOWN = 6
const SHORT: Record<Period, string> = { am: 'AM peak', md: 'Midday', pm: 'PM peak', ev: 'Evening' }
const rate = (n: number): string => n === 0 ? '–' : n < 10 ? String(Math.round(n * 10) / 10) : String(Math.round(n))

/** One route on the route map: where it goes, its streets, and how often it runs */
export function RouteCard({ info, palette, pinned, onClose, trunk }: {
  info: RouteInfo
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
    {!pinned && <p className="muted">Click to keep this route lit.</p>}
  </>
}
