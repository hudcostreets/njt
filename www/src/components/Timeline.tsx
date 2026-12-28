import { useMemo, useState } from 'react'
import { clock, hourLabel } from '../lib/et'
import { BIN_S, HOUR_S } from '../lib/replay'
import { useSidewaysRange } from '../lib/sidewaysRange'

const W = 1000
const H = 48

/** One day's buses on the road, and where the replay is in it. Drag (sideways, by touch), click or use the arrow keys to move. */
export function Timeline({ covered, start, end, t, onSeek }: {
  covered: Map<number, number>
  /** Epoch seconds */
  start: number
  end: number
  t: number
  onSeek: (t: number) => void
}) {
  const x = (at: number) => (at - start) / (end - start) * W
  // Invisible over the drawing, which spans it end to end
  const [input, setInput] = useState<HTMLInputElement | null>(null)
  useSidewaysRange(input, 0)
  const { path, peak } = useMemo(() => {
    const bins = [...covered].filter(([at]) => at >= start && at < end)
    const peak = Math.max(1, ...bins.map(([, n]) => n))
    const at = (s: number) => ((s - start) / (end - start) * W).toFixed(1)
    const y = (n: number) => (H - n / peak * (H - 4)).toFixed(1)
    // One filled step per five minutes, so gaps stay empty
    return { peak, path: bins.map(([s, n]) => `M${at(s)} ${H}V${y(n)}H${at(s + BIN_S)}V${H}Z`).join('') }
  }, [covered, start, end])
  const hours = Array.from({ length: Math.round((end - start) / (3 * HOUR_S)) - 1 }, (_, i) => start + (i + 1) * 3 * HOUR_S)
  return (
    <div className="timeline">
      <div className="track">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
          {hours.map(h => <line key={h} className="tick" x1={x(h)} x2={x(h)} y1={0} y2={H} />)}
          <path d={path} />
          <line className="playhead" x1={x(t)} x2={x(t)} y1={0} y2={H} />
        </svg>
        <input
          ref={setInput} type="range" min={start} max={end - 60} step={60} value={t} onChange={e => onSeek(Number(e.target.value))}
          aria-label="Time of day" aria-valuetext={clock(t)}
        />
      </div>
      <div className="hours" aria-hidden>{hours.map(h => <span key={h} style={{ left: `${x(h) / W * 100}%` }}>{hourLabel(h)}</span>)}</div>
      <small>Buses on the road statewide, at most {peak.toLocaleString()}</small>
    </div>
  )
}
