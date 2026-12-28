import { type PointerEvent, useMemo, useRef } from 'react'
import { isMac } from 'use-kbd'
import { clock, hourLabel } from '../lib/et'
import { BIN_S, HOUR_S, scrubTime } from '../lib/replay'
import { gesture } from '../lib/sidewaysRange'

const W = 1000
const H = 48
const ALT = isMac() ? '⌥' : 'Alt'

/**
 * One day's buses on the road, and where the replay is in it. With a mouse, hovering previews a time (`onHover`), and
 * leaving goes back; a click, or a drag, goes there (`onSeek`). Both land on the quarter hour, or the minute holding Alt.
 * By touch, a tap goes there, and so does a sideways drag; one up or down scrolls the page past. The arrow keys move it
 * a minute at a time.
 */
export function Timeline({ covered, start, end, t, hover, onSeek, onHover }: {
  covered: Map<number, number>
  /** Epoch seconds */
  start: number
  end: number
  t: number
  /** A time previewed by hovering, drawn as a fainter line */
  hover: number | null
  onSeek: (t: number) => void
  /** With a mouse: the time under it, then null on leaving */
  onHover: (t: number | null) => void
}) {
  const x = (at: number) => (at - start) / (end - start) * W
  const track = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const { path, peak } = useMemo(() => {
    const bins = [...covered].filter(([at]) => at >= start && at < end)
    const peak = Math.max(1, ...bins.map(([, n]) => n))
    const at = (s: number) => ((s - start) / (end - start) * W).toFixed(1)
    const y = (n: number) => (H - n / peak * (H - 4)).toFixed(1)
    // One filled step per five minutes, so gaps stay empty
    return { peak, path: bins.map(([s, n]) => `M${at(s)} ${H}V${y(n)}H${at(s + BIN_S)}V${H}Z`).join('') }
  }, [covered, start, end])
  const hours = Array.from({ length: Math.round((end - start) / (3 * HOUR_S)) - 1 }, (_, i) => start + (i + 1) * 3 * HOUR_S)

  const timeAt = (e: PointerEvent) => {
    const r = track.current!.getBoundingClientRect()
    return scrubTime((e.clientX - r.left) / r.width, start, end, e.altKey)
  }
  // A press: a mouse's drags at once; a touch's waits to see which way it goes
  const down = useRef<{ id: number, x: number, y: number, dragging: boolean } | null>(null)
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary || e.button !== 0) return
    const mouse = e.pointerType === 'mouse'
    down.current = { id: e.pointerId, x: e.clientX, y: e.clientY, dragging: mouse }
    if (!mouse) return
    onHover(null)
    e.currentTarget.setPointerCapture(e.pointerId)
    // So the arrow keys move it next
    input.current?.focus({ preventScroll: true })
    onSeek(timeAt(e))
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = down.current
    if (!d || d.id !== e.pointerId) {
      if (e.pointerType === 'mouse') onHover(timeAt(e))
      return
    }
    if (!d.dragging) {
      const g = gesture(e.clientX - d.x, e.clientY - d.y)
      if (g === 'scroll') down.current = null
      if (g !== 'drag') return
      d.dragging = true
      e.currentTarget.setPointerCapture(e.pointerId)
    }
    onSeek(timeAt(e))
  }
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = down.current
    if (!d || d.id !== e.pointerId) return
    // A tap
    if (!d.dragging) onSeek(timeAt(e))
    down.current = null
  }
  return (
    <div className="timeline">
      <div
        ref={track} className="track"
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
        // The browser took a touch over, to scroll
        onPointerCancel={() => { down.current = null }}
        onPointerLeave={e => { if (e.pointerType === 'mouse' && !down.current) onHover(null) }}
      >
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
          {hours.map(h => <line key={h} className="tick" x1={x(h)} x2={x(h)} y1={0} y2={H} />)}
          <path d={path} />
          {hover !== null && <line className="hover" x1={x(hover)} x2={x(hover)} y1={0} y2={H} />}
          <line className="playhead" x1={x(t)} x2={x(t)} y1={0} y2={H} />
        </svg>
        {hover !== null && <span className="hover-time" style={{ left: `${x(hover) / W * 100}%` }} aria-hidden>{clock(hover)}</span>}
        <input
          ref={input} type="range" min={start} max={end - 60} step={60} value={t} onChange={e => onSeek(Number(e.target.value))}
          aria-label="Time of day" aria-valuetext={clock(t)}
        />
      </div>
      <div className="hours" aria-hidden>{hours.map(h => <span key={h} style={{ left: `${x(h) / W * 100}%` }}>{hourLabel(h)}</span>)}</div>
      <small>
        {hover === null
          ? `Buses on the road statewide, at most ${peak.toLocaleString()}`
          : `Click to watch from ${clock(hover)}; hold ${ALT} for the exact minute`}
      </small>
    </div>
  )
}
