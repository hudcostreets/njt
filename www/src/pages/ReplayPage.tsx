import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { codeParam, llzParam, stringParam, useUrlState } from 'use-prms'
import { useActions } from 'use-kbd'
import { ReplayMap } from '../components/ReplayMap'
import { Segmented } from '../components/Segmented'
import { Timeline } from '../components/Timeline'
import { countyView } from '../lib/countyView'
import { hourQuery, useCoverage } from '../lib/data'
import { clock, dayEnd, dayStart, decodeEt, encodeEt, etDay, longDay, shortDay } from '../lib/et'
import type { Palette } from '../lib/palette'
import { BIN_S, defaultStart, HOUR_S, hourOf, nextCovered, SPEEDS } from '../lib/replay'
import { useMode } from '../lib/useMode'

const { floor, max, min } = Math

/** Minutes of the day per second of watching */
const RATES = { slow: 1, medium: 3, fast: 10 } as const
type Rate = keyof typeof RATES
const rateParam = codeParam<Rate>('medium', [['slow', '1'], ['medium', '3'], ['fast', '10']])
const viewParam = llzParam({ default: countyView() })
const timeParam = stringParam()
/** Trails cover about this long on screen, within what a track file holds before its hour (`LEAD_S`) */
const TRAIL_S = 1.5
const trailFor = (rate: number) => max(60, min(300, rate * 60 * TRAIL_S))

declare global {
  interface Window {
    /** Movie mode (`?mv`): `start` is the URL's `t`; `seek` draws the moment `t` (epoch seconds), resolving once it's on the canvas. For `scripts/movie.mjs`. */
    __replay?: { start: number, seek: (t: number) => Promise<void> }
  }
}

export default function ReplayPage() {
  const { data: covered, error } = useCoverage()
  if (error) return <p role="alert">Couldn&rsquo;t load the list of hours to replay: {error.message}</p>
  if (!covered) return <p className="loading" role="status">Loading…</p>
  const start = defaultStart(covered, t => dayStart(etDay(t)))
  if (start === null) return <p>Nothing to replay yet.</p>
  return <Loaded covered={covered} start={start} />
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

function Loaded({ covered, start }: { covered: Map<number, number>, start: number }) {
  const { mode, palette } = useMode()
  const [movie] = useState(() => new URLSearchParams(location.search).has('mv'))
  const [url, setUrl] = useUrlState('t', timeParam)
  const [rate, setRate] = useUrlState('x', rateParam)
  const [route, setRoute] = useUrlState('r', stringParam())
  const [llz, setLlz] = useUrlState('ll', viewParam, { debounce: 300 })
  const [t, setT] = useState(() => (url ? decodeEt(url) : null) ?? start)
  const [playing, setPlaying] = useState(() => !url && !movie && !reducedMotion())

  const hour = hourOf(t)
  const has = nextCovered(covered, t) === t
  const { data, error } = useQuery({ ...hourQuery(hour), enabled: has })
  const client = useQueryClient()
  const upcoming = nextCovered(covered, hour + HOUR_S)
  useEffect(() => { if (upcoming !== null) void client.prefetchQuery(hourQuery(hourOf(upcoming))) }, [client, upcoming])

  // The clock. It waits while an hour loads, and skips any time that nothing was captured.
  const ready = !!data || !has
  useEffect(() => {
    if (!playing || !ready) return
    let last = performance.now()
    let frame = requestAnimationFrame(function tick(now) {
      // Not a leap, after the tab was in the background
      const step = min(.1, (now - last) / 1000) * RATES[rate] * 60
      last = now
      setT(t => nextCovered(covered, t + step) ?? t)
      frame = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(frame)
  }, [playing, ready, rate, covered])
  const finished = nextCovered(covered, t + 60) === null
  useEffect(() => { if (finished) setPlaying(false) }, [finished])

  // The URL names the moment once it's chosen, or stopped at; not while it's changing 60 times a second
  const seek = useCallback((t: number) => {
    setT(t)
    setUrl(encodeEt(t))
  }, [setUrl])
  const toggle = useCallback(() => {
    if (playing) setUrl(encodeEt(t))
    else if (finished) setT(start)
    setPlaying(!playing)
  }, [playing, finished, start, t, setUrl])

  const days = useMemo(() => [...new Set([...covered.keys()].map(etDay))], [covered])
  const day = etDay(t)
  const [from, to] = [dayStart(day), dayEnd(day)]
  const setDay = (day: string) => {
    // The same time of day, if that day has it
    const at = dayStart(day) + (t - from)
    const next = nextCovered(covered, at)
    seek(next !== null && etDay(next) === day ? next : nextCovered(covered, dayStart(day))!)
  }
  const routes = useMemo(() => data && [...new Set(data.routes)].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })), [data])
  const buses = covered.get(floor(t / BIN_S) * BIN_S)

  useActions({
    'replay:play': { label: 'Play / pause', group: 'Replay', keywords: ['animation', 'stop', 'start'], defaultBindings: ['space', 'k'], handler: toggle },
    'replay:back': { label: 'Back 10 minutes', group: 'Replay', defaultBindings: ['arrowleft'], handler: () => seek(nextCovered(covered, t - 600) ?? t) },
    'replay:forward': { label: 'Forward 10 minutes', group: 'Replay', defaultBindings: ['arrowright'], handler: () => seek(nextCovered(covered, t + 600) ?? t) },
    'replay:rate': { label: 'Change speed', group: 'Replay', keywords: ['fast', 'slow'], defaultBindings: ['x'], handler: () => setRate(rate === 'slow' ? 'medium' : rate === 'medium' ? 'fast' : 'slow') },
    'replay:all': { label: 'Show all routes', group: 'Replay', defaultBindings: [], handler: () => setRoute(undefined) },
    ...Object.fromEntries((routes ?? []).map(r => [`route:${r}`, {
      label: `Show only route ${r}`, group: 'Routes', keywords: ['bus', 'line'], handler: () => setRoute(r),
    }])),
  })

  const onFrame = useMovie(movie, data ? hour : null, t, setT)
  const map = (
    <ReplayMap
      hour={data ?? null} t={t} trail={trailFor(RATES[rate])} route={route ?? null} onRoute={r => setRoute(r ?? undefined)}
      llz={llz} onMove={setLlz} mode={mode} palette={palette} movie={movie} onFrame={onFrame}
    />
  )
  const now = (
    <div className="now">
      <b>{clock(t)}</b>
      <span>{shortDay(t)}</span>
      <span>{!has ? 'Nothing captured' : route ? `Route ${route}` : buses !== undefined && `${buses.toLocaleString()} buses statewide`}</span>
    </div>
  )
  if (movie) return <div className="movie">{map}{now}<Key palette={palette} /></div>
  return <>
    <section id="replay">
      <h1>Watch the buses</h1>
      <p className="chart-subtitle">Every NJ TRANSIT bus, replayed from the positions it reported: {longDay(t)}</p>
      <div className="map-controls">
        <label className="pick">Day
          <select value={day} onChange={e => setDay(e.target.value)}>
            {days.map(d => <option key={d} value={d}>{shortDay(dayStart(d))}</option>)}
          </select>
        </label>
        <label className="pick">Route
          <select value={route ?? ''} onChange={e => setRoute(e.target.value || undefined)}>
            <option value="">All routes</option>
            {route && !routes?.includes(route) && <option value={route}>{route}</option>}
            {routes?.map(r => <option key={r} value={r}>{r}</option>)}
          </select>
        </label>
        <Segmented
          name="rate" legend="Each second shows" value={rate} onChange={setRate}
          options={[{ value: 'slow', label: '1\u00a0min' }, { value: 'medium', label: '3\u00a0min' }, { value: 'fast', label: '10\u00a0min' }]}
        />
      </div>
      <div className="replay-frame">
        {map}
        {now}
        {error && <p className="map-error" role="alert">This hour didn&rsquo;t load: {error.message}</p>}
      </div>
      <div className="player">
        <button type="button" className="play" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}>
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d={playing ? 'M6 5h4v14H6zM14 5h4v14h-4z' : 'M8 5v14l11-7z'} /></svg>
        </button>
        <Timeline covered={covered} start={from} end={to} t={t} onSeek={seek} />
      </div>
      <Key palette={palette} />
    </section>

    <section id="about-replay" className="prose">
      <h2>About this replay</h2>
      <p>
        NJ TRANSIT&rsquo;s buses report where they are about every 16 seconds. This site has saved every report since the afternoon of December 19,
        2026, and adds each hour a few minutes after it ends. Between reports, buses are drawn moving in a straight line at a steady speed.
      </p>
      <p>
        <b>Speed</b> is our estimate, not NJ TRANSIT&rsquo;s: how far each bus moved over the surrounding minute and a half, including stops and red
        lights. <b>Waiting</b> means it moved less than about 130 feet in five minutes, as at the end of a route.
      </p>
      <p>
        Where a bus loses GPS, as in the Lincoln Tunnel, it&rsquo;s drawn moving steadily from where it was last seen to where it turned up.
        If it was quiet for more than two and a half minutes, it disappears until it reports again.
      </p>
      <p>
        Only buses that are signed on to a trip are in the feed. Jitneys and other private carriers aren&rsquo;t. At midnight the feed can drop
        buses that are still finishing a trip: on the night of December 19, 210 of 275 vanished at once.
      </p>
    </section>
  </>
}

function Key({ palette }: { palette: Palette }) {
  return (
    <div className="map-key">
      <b>Bus speed</b>
      <ul>
        {[...SPEEDS.map(s => s.label), 'Waiting'].map((label, i) => (
          <li key={label}><i className="swatch" style={{ background: palette.speeds[i] }} />{label}</li>
        ))}
      </ul>
    </div>
  )
}

/** Movie mode: `window.__replay.seek(t)`, for `scripts/movie.mjs`. Returns what to call after each draw. */
function useMovie(on: boolean, loaded: number | null, t: number, setT: (t: number) => void) {
  const waiting = useRef<{ t: number, done: () => void } | null>(null)
  const state = useRef({ loaded, t })
  useEffect(() => { state.current = { loaded, t } })
  useEffect(() => {
    if (!on) return
    window.__replay = {
      start: state.current.t,
      seek: t => new Promise(resolve => {
        waiting.current = { t, done: resolve }
        setT(t)
      }),
    }
    return () => { delete window.__replay }
  }, [on, setT])
  return useCallback((map: { areTilesLoaded: () => boolean, triggerRepaint: () => void }) => {
    const w = waiting.current
    if (!w) return
    const { loaded, t } = state.current
    if (t === w.t && loaded === hourOf(t) && map.areTilesLoaded()) {
      waiting.current = null
      w.done()
    } else {
      map.triggerRepaint()
    }
  }, [])
}
