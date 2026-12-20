import { crossStreet, titleCase, type Stop } from '../lib/ridership'

const count = (n: number | null) => n === null ? '–' : n.toLocaleString()
const ROUTES_SHOWN = 6

/** One bus stop: how many people get on and off, and on which routes */
export function StopCard({ stop, pinned, onClose }: { stop: Stop, pinned: boolean, onClose: () => void }) {
  const p = stop.properties
  const routes = p.routes.filter(r => r.wk && r.wk[0] + r.wk[1] > 0).sort((a, b) => b.wk![0] + b.wk![1] - a.wk![0] - a.wk![1])
  const shown = pinned ? routes : routes.slice(0, ROUTES_SHOWN)
  return <>
    <header>
      <div>
        <h3>{`${titleCase(p.street)} at ${crossStreet(p.at)}`}</h3>
        <div className="muted">Stop {p.stop_code}</div>
      </div>
      {pinned && <button type="button" className="close" aria-label="Close" onClick={onClose}>×</button>}
    </header>
    <div className="big">
      <i style={{ background: 'var(--riders)' }} />
      <div>
        <b>{count(p.wk)} riders a weekday</b>
        <div className="muted">{count(p.wk_on)} getting on, {count(p.wk_off)} getting off</div>
      </div>
    </div>
    <p className="muted">Saturday {count(p.sat)} · Sunday {count(p.sun)}</p>
    <table className="routes">
      <thead><tr><th scope="col">Route</th><th scope="col" className="num">On</th><th scope="col" className="num">Off</th></tr></thead>
      <tbody>{shown.map(r => <tr key={r.route}><td>{r.route}</td><td className="num">{count(r.wk![0])}</td><td className="num">{count(r.wk![1])}</td></tr>)}</tbody>
    </table>
    {routes.length > shown.length && <p className="muted">and {routes.length - shown.length} more: click to see all</p>}
  </>
}
