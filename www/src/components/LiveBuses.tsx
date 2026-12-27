import { type RefObject, useEffect, useRef, useState } from 'react'
import { countyView } from '../lib/countyView'
import { useLive } from '../lib/data'
import { clock, clockSeconds } from '../lib/et'
import { headsAt, newest } from '../lib/replay'
import { useMode } from '../lib/useMode'
import { ReplayMap, SpeedKey } from './ReplayMap'

/**
 * Seconds behind real time. A position takes up to about 45 to reach a browser: buses report every ~16 seconds, the
 * archive polls every 10, then the edge cache (5) and this page's refresh (10). Drawn any closer, buses would run past
 * their newest report.
 */
const LAG_S = 60
/** A bus that misses a report stays where it was this long, rather than vanishing */
const HOLD_S = 60
const TRAIL_S = 60
/** With no report this recent, the feed has stopped, and the map says so */
const STALE_S = 180

const now = () => Date.now() / 1000
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

function useOnScreen(ref: RefObject<HTMLElement | null>): boolean {
  const [on, setOn] = useState(true)
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setOn(entry.isIntersecting))
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [ref])
  return on
}

/** Every bus, about a minute ago: the newest positions (`/api/live`), drawn as `/replay` draws an hour */
export function LiveBuses() {
  const { mode, palette } = useMode()
  const section = useRef<HTMLElement>(null)
  const onScreen = useOnScreen(section)
  const { data, error } = useLive(onScreen)
  const [t, setT] = useState(() => now() - LAG_S)
  const [route, setRoute] = useState<string | null>(null)
  const [llz, setLlz] = useState(countyView)

  // Moving smoothly, or, for those who'd rather not, a step with each refresh. Not while scrolled away.
  useEffect(() => {
    if (!onScreen) return
    setT(now() - LAG_S)
    if (reducedMotion()) {
      const timer = setInterval(() => setT(now() - LAG_S), 10_000)
      return () => clearInterval(timer)
    }
    let frame = requestAnimationFrame(function tick() {
      setT(now() - LAG_S)
      frame = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(frame)
  }, [onScreen])

  const latest = data ? newest(data) : null
  const stale = data && (latest === null || now() - latest > STALE_S)
  const buses = data && headsAt(data, t, undefined, HOLD_S).count
  return (
    <section id="live" ref={section}>
      <h1>Every bus, live</h1>
      <p className="chart-subtitle">
        Every NJ TRANSIT bus on the road, statewide, where it reported being about a minute ago. <a href="/replay">Replay any hour since December 19</a>.
      </p>
      <div className="replay-frame">
        <ReplayMap
          hour={data ?? null} t={t} trail={TRAIL_S} hold={HOLD_S} route={route} onRoute={setRoute}
          llz={llz} onMove={setLlz} mode={mode} palette={palette} movie={false}
        />
        <div className="now">
          <b>{clockSeconds(t)}</b>
          <span>About a minute ago</span>
          <span>
            {stale ? (latest === null ? 'No positions in the last five minutes' : `No positions since ${clock(latest)}`)
              : route ? `Route ${route}` : buses !== undefined && `${buses.toLocaleString()} buses statewide`}
          </span>
        </div>
        {error && <p className="map-error" role="alert">Couldn&rsquo;t load the buses&rsquo; positions: {error.message}</p>}
      </div>
      <SpeedKey palette={palette} />
    </section>
  )
}
