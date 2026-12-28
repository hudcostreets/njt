import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { enumParam, llzParam, stringParam, useUrlState } from 'use-prms'
import { useActions } from 'use-kbd'
import { movieTimes, paintDom } from 'tk-movie'
import { useMoviePage } from 'tk-movie/react'
import { useMovieSeek, useReplayClock } from 'tk-replay'
import type { Map as MaplibreMap } from 'maplibre-gl'
import { headsAt, newest } from 'tk-replay'
import { ColorKey, ReplayMap } from '../components/ReplayMap'
import { canMakeVideos, VideoButton, VideoMaker } from '../components/DownloadVideo'
import { Timeline } from '../components/Timeline'
import { replayView } from '../lib/countyView'
import { hourQuery, useCoverage, useGrowing, useLive } from '../lib/data'
import { clock, clockSeconds, dayEnd, dayStart, decodeEt, encodeEt, etDay, longDay, shortDay } from '../lib/et'
import { CATCH_UP_S, HOLD_S, liveT, nowS, STALE_S, TRAIL_S as LIVE_TRAIL_S } from '../lib/live'
import { RATES, rateLabel, rateParam, stepRate } from '../lib/rates'
import { BIN_S, BUS_LOOKS, COLOR_BYS, defaultStart, HOUR_S, hourOf, MAP_STYLE, newestCovered, nextCovered, TRAIL_LENGTHS, TRAIL_LOOKS } from '../lib/replay'
import { TRAIL_FADES, TRAIL_SPANS } from '../lib/trails'
import { useSidewaysRange } from '../lib/sidewaysRange'
import { creditsAlpha, creditsParam } from '../lib/videoPlan'
import { useMode } from '../lib/useMode'
import { Tooltip } from 'tk-tooltip'

const { floor, max, min } = Math

const viewParam = llzParam({ default: replayView() })
const timeParam = stringParam()
const colorParam = enumParam(MAP_STYLE.colorBy, COLOR_BYS)
const busLookParam = enumParam(MAP_STYLE.busLook, BUS_LOOKS)
const trailLookParam = enumParam(MAP_STYLE.trailLook, TRAIL_LOOKS)
const trailLengthParam = enumParam(MAP_STYLE.trailLength, TRAIL_LENGTHS)
const trailSpanParam = enumParam(MAP_STYLE.trailSpan, TRAIL_SPANS)
const trailFadeParam = enumParam(MAP_STYLE.trailFade, TRAIL_FADES)
/** Trails cover about this long on screen, within what a track file holds before its hour (`LEAD_S`) */
const TRAIL_S = 1.5
const trailFor = (rate: number) => max(60, min(300, rate * 60 * TRAIL_S))

export default function ReplayPage() {
  const { data: covered, error } = useCoverage()
  if (error) return <p role="alert">Couldn&rsquo;t load the list of hours to replay: {error.message}</p>
  if (!covered) return <p className="loading" role="status">Loading…</p>
  const start = defaultStart(covered, t => dayStart(etDay(t)))
  if (start === null) return <p>Nothing to replay yet.</p>
  return <Loaded covered={covered} start={start} />
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** `t=live`: the newest positions, rather than a moment to replay */
const LIVE = 'live'

/** The moment live drawing shows (`liveT`), each frame while `on`, or every 10 seconds for those who'd rather not see motion */
function useLiveClock(on: boolean): number {
  const [t, setT] = useState(liveT)
  useEffect(() => {
    if (!on) return
    setT(liveT())
    if (reducedMotion()) {
      const timer = setInterval(() => setT(liveT()), 10_000)
      return () => clearInterval(timer)
    }
    let frame = requestAnimationFrame(function tick() {
      setT(liveT())
      frame = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(frame)
  }, [on])
  return t
}

/** `3 minutes ago`, `1 h 5 min ago`, or for another day, `Sun, Dec 27, 11:55 PM` */
function ago(t: number, now: number): string {
  const min = Math.round((now - t) / 60)
  if (etDay(t) !== etDay(now)) return `${shortDay(t)}, ${clock(t)}`
  return min < 60 ? `${clock(t)}, ${min === 1 ? 'a minute' : `${min} minutes`} ago` : `${clock(t)}, ${floor(min / 60)} h ${min % 60} min ago`
}

/** The time, every half minute */
function useNow(): number {
  const [now, setNow] = useState(nowS)
  useEffect(() => {
    const timer = setInterval(() => setNow(nowS()), 30_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

function Loaded({ covered, start }: { covered: Map<number, number>, start: number }) {
  const { mode, palette } = useMode()
  const [movie] = useState(() => new URLSearchParams(location.search).has('mv'))
  // Movie mode's canvas pixels per CSS pixel (`?px=1.5`): a video's size over the page's
  const [px] = useState(() => {
    const px = Number(new URLSearchParams(location.search).get('px'))
    return movie && px > 0 ? px : undefined
  })
  // Movie mode's plan (`?clip=261220T0800-261220T0900&mlen=30&cfps=30`): the moments of its frames, skipping any time
  // nothing was captured
  const [times] = useState(() => {
    const q = new URLSearchParams(location.search)
    const [from, to] = (q.get('clip') ?? '').split('-').map(decodeEt)
    const [seconds, fps] = [Number(q.get('mlen')), Number(q.get('cfps'))]
    if (!movie || !from || !to || !(seconds > 0) || !(fps > 0)) return null
    return { fps, at: movieTimes(from, to, seconds, fps).filter(t => nextCovered(covered, t) === t) }
  })
  // Movie mode's credits (`?cr=5`): for the video's first seconds, then fading; `cr=0`, not at all; no `cr`, throughout
  const [credits] = useState(() => creditsParam(new URLSearchParams(location.search)))
  const movieRoot = useRef<HTMLDivElement>(null)
  // The frame being drawn, for how opaque the credits are in it
  const movieFrameAt = useRef(0)
  const [url, setUrl] = useUrlState('t', timeParam)
  const [rate, setRate] = useUrlState('x', rateParam)
  const [route, setRoute] = useUrlState('r', stringParam())
  const [colorBy, setColorBy] = useUrlState('c', colorParam)
  const [busLook, setBusLook] = useUrlState('b', busLookParam)
  const [trailLook, setTrailLook] = useUrlState('tr', trailLookParam)
  const [trailLength, setTrailLength] = useUrlState('tl', trailLengthParam)
  const [trailSpan, setTrailSpan] = useUrlState('ts', trailSpanParam)
  const [trailFade, setTrailFade] = useUrlState('tf', trailFadeParam)
  const mapStyle = useMemo(() => ({ colorBy, busLook, trailLook, trailLength, trailSpan, trailFade }), [colorBy, busLook, trailLook, trailLength, trailSpan, trailFade])
  // The colors and the buses' and trails' style, in a drawer under the other controls: open if any of the style isn't
  // the default (the colors have their key, under the map)
  const [styleOpen, setStyleOpen] = useState(() => (Object.keys(MAP_STYLE) as (keyof typeof MAP_STYLE)[]).some(k => k !== 'colorBy' && mapStyle[k] !== MAP_STYLE[k]))
  const [llz, setLlz] = useUrlState('ll', viewParam, { debounce: 300 })
  // Live: the newest positions (`/api/live`), about a minute ago, as the home page shows them, rather than a replay.
  // Reached by playing past the newest replay data, or the chip; left by moving the replay anywhere. Paused, it holds.
  const [live, setLive] = useState(() => url === LIVE && !movie)
  const [playing, setPlaying] = useState(() => (!url || url === LIVE) && !movie && !reducedMotion())
  // A time previewed by hovering the timeline: shown instead of `t`, which waits, paused, until the pointer leaves
  const [hoverT, setHoverT] = useState<number | null>(null)

  // The hour that's loaded, which the clock and movie mode wait for: set from the hour's query below, which needs the
  // clock's `t`. A ref, read when they ask
  const loaded = useRef<number | null>(null)
  // The clock: it waits while an hour loads, and skips any time that nothing was captured. `ready` is asked each frame,
  // and is the same function throughout, as a new one restarts the clock's loop
  const ready = useCallback((t: number) => loaded.current === hourOf(t) || nextCovered(covered, t) !== t, [covered])
  const next = useCallback((t: number) => nextCovered(covered, t), [covered])
  // The end of the replay's data, which grows every five minutes (`useGrowing`); recent enough, playing past it goes live
  const end = newestCovered(covered)
  const caughtUp = useCallback(() => end !== null && nowS() - end < CATCH_UP_S, [end])
  const goLive = useCallback(() => {
    setLive(true)
    setPlaying(true)
    setUrl(LIVE)
  }, [setUrl])
  const [t, setT] = useReplayClock({
    start: (url && url !== LIVE ? decodeEt(url) : null) ?? start, rate: rate * 60, playing: playing && hoverT === null && !live, ready, next,
    onEnd: () => caughtUp() ? goLive() : setPlaying(false),
  })
  const following = live && playing && hoverT === null
  const lt = useLiveClock(following)
  const liveData = useLive(live && playing)
  // Where the replay, or live drawing, is
  const at = live ? lt : t

  // What the map, clock and counts show
  const shown = hoverT ?? at
  const showsLive = live && hoverT === null
  const hour = hourOf(shown)
  const has = showsLive ? !!liveData.data : nextCovered(covered, shown) === shown
  const { data: growing } = useGrowing()
  const { data: hourData, error: hourError } = useQuery({ ...hourQuery(hour, growing?.get(hour)), enabled: has && !showsLive })
  const data = showsLive ? liveData.data : hourData
  const error = showsLive ? liveData.error : hourError
  useEffect(() => { loaded.current = hourData ? hour : null })
  const client = useQueryClient()
  const upcoming = nextCovered(covered, hour + HOUR_S)
  useEffect(() => {
    if (upcoming !== null) void client.prefetchQuery(hourQuery(hourOf(upcoming), growing?.get(hourOf(upcoming))))
  }, [client, upcoming, growing])
  // Where `toggle` starts over from the beginning
  const finished = !live && nextCovered(covered, t + 60) === null

  // The URL names the moment once it's chosen, or stopped at; not while it's changing 60 times a second. Anywhere but
  // live drawing's moment leaves it.
  const seek = useCallback((t: number) => {
    setLive(false)
    setT(t)
    setUrl(encodeEt(t))
  }, [setT, setUrl])
  const toggle = useCallback(() => {
    if (live) {
      // Holding the moment shown, then back to the newest
      setPlaying(!playing)
      return
    }
    if (playing) setUrl(encodeEt(t))
    else if (finished) {
      if (caughtUp()) return goLive()
      setT(start)
    }
    setPlaying(!playing)
  }, [live, playing, finished, caughtUp, goLive, start, t, setT, setUrl])
  const pause = useCallback(() => {
    if (!playing) return
    if (!live) setUrl(encodeEt(t))
    setPlaying(false)
  }, [live, playing, t, setUrl])

  const days = useMemo(() => [...new Set([...covered.keys()].map(etDay))], [covered])
  const day = etDay(at)
  const [from, to] = [dayStart(day), dayEnd(day)]
  const setDay = (day: string) => {
    // The same time of day, if that day has it
    const same = dayStart(day) + (at - from)
    const next = nextCovered(covered, same)
    seek(next !== null && etDay(next) === day ? next : nextCovered(covered, dayStart(day))!)
  }
  const routes = useMemo(() => data && [...new Set(data.routes)].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })), [data])
  const buses = showsLive ? data && headsAt(data, shown, undefined, HOLD_S).count : covered.get(floor(shown / BIN_S) * BIN_S)
  const newestLive = showsLive && data ? newest(data) : null
  const stale = showsLive && data && (newestLive === null || nowS() - newestLive > STALE_S)
  const now = useNow()

  useActions({
    'replay:play': { label: 'Play / pause', group: 'Replay', keywords: ['animation', 'stop', 'start'], defaultBindings: ['space', 'k'], handler: toggle },
    'replay:back': {
      label: 'Back 10 minutes', group: 'Replay', defaultBindings: ['arrowleft'],
      // From live, to at most 10 minutes before the replay's newest, which may lag live by five or more
      handler: () => { const back = (live && end !== null ? Math.min(at, end) : at) - 600; seek(nextCovered(covered, back) ?? at) },
    },
    'replay:forward': {
      label: 'Forward 10 minutes', group: 'Replay', defaultBindings: ['arrowright'],
      handler: () => { if (!live) { const next = nextCovered(covered, t + 600); if (next !== null) seek(next); else if (caughtUp()) goLive() } },
    },
    'replay:live': { label: 'Go live', group: 'Replay', keywords: ['now', 'newest', 'latest'], defaultBindings: ['l'], handler: goLive },
    'replay:rate': { label: 'Change speed', group: 'Replay', keywords: ['fast', 'slow'], defaultBindings: ['x'], handler: () => setRate(rate === RATES.at(-1) ? RATES[0] : stepRate(rate, 1)) },
    'replay:faster': { label: 'Faster', group: 'Replay', keywords: ['speed'], defaultBindings: [']'], handler: () => setRate(stepRate(rate, 1)) },
    'replay:slower': { label: 'Slower', group: 'Replay', keywords: ['speed'], defaultBindings: ['['], handler: () => setRate(stepRate(rate, -1)) },
    'replay:color': {
      label: 'Color buses by speed, service or route', group: 'Replay', keywords: ['colour'], defaultBindings: ['c'],
      handler: () => setColorBy(COLOR_BYS[(COLOR_BYS.indexOf(colorBy) + 1) % COLOR_BYS.length]),
    },
    'replay:all': { label: 'Show all routes', group: 'Replay', defaultBindings: [], handler: () => setRoute(undefined) },
    ...Object.fromEntries((routes ?? []).map(r => [`route:${r}`, {
      label: `Show only route ${r}`, group: 'Routes', keywords: ['bus', 'line'], handler: () => setRoute(r),
    }])),
  })

  // Movie mode: `window.__movie` (`tk-movie`'s contract), for recording a video here (`DownloadVideo`) or with
  // `tk-movie-render`. Everything it needs comes from the URL: its frames (`clip`, `mlen`, `cfps`), the view (`ll`, `r`,
  // `x`, `T`) and `px`, the canvases' pixels per CSS pixel
  const mapRef = useRef<MaplibreMap | null>(null)
  // Framing a video (`VideoMaker`), over the map's frame
  const [framing, setFraming] = useState(false)
  const [frameBox, setFrameBox] = useState<HTMLDivElement | null>(null)
  const [speed, setSpeed] = useState<HTMLInputElement | null>(null)
  useSidewaysRange(speed)
  const movieReady = useCallback((t: number) => loaded.current === hourOf(t), [])
  const { seek: movieSeek, onFrame: movieFrame } = useMovieSeek({ on: movie, setT, ready: movieReady, map: () => mapRef.current })
  const onFrame = useCallback((t: number | null, map: MaplibreMap) => {
    mapRef.current = map
    movieFrame(t)
  }, [movieFrame])
  useMoviePage(times ? {
    frames: times.at.length,
    fps: times.fps,
    seek: i => {
      movieFrameAt.current = i
      return movieSeek(times.at[i])
    },
    draw: ctx => {
      const root = movieRoot.current
      if (!root) return
      // As a color's alpha (`App.scss`): `paintDom` draws that, not `opacity`
      root.style.setProperty('--credits-alpha', `${creditsAlpha(movieFrameAt.current / times.fps, credits)}`)
      paintDom(ctx, root)
    },
  } : null)
  const map = (
    <ReplayMap
      hour={data ?? null} t={shown} trail={trailLength !== 'auto' ? 60 * Number(trailLength) : showsLive ? LIVE_TRAIL_S : trailFor(rate)}
      hold={showsLive ? HOLD_S : 0} route={route ?? null} onRoute={r => setRoute(r ?? undefined)}
      llz={llz} onMove={setLlz} mode={mode} palette={palette} colorBy={colorBy} busLook={busLook} trailLook={trailLook}
      trailSpan={trailSpan} trailFade={trailFade}
      movie={movie} pixelRatio={px} onFrame={movie ? onFrame : undefined}
      keepFocus={framing}
    />
  )
  // Live, or a way there; never in a video
  const chip = movie || framing ? null : following
    ? <span className="live-chip on" role="status">Live</span>
    : <button type="button" className="live-chip" onClick={goLive} title="Jump to the newest positions (L)">{live ? 'Paused' : 'Go live'}</button>
  const clockBox = (
    <div className="now">
      <span className="clock-row"><b>{showsLive ? clockSeconds(shown) : clock(shown)}</b>{chip}</span>
      <span>{showsLive ? 'About a minute ago' : shortDay(shown)}</span>
      <span>
        {stale ? (newestLive === null ? 'No positions in the last five minutes' : `No positions since ${clock(newestLive)}`)
          : !has ? (showsLive ? 'Loading…' : 'Nothing captured') : route ? `Route ${route}` : buses !== undefined && `${buses.toLocaleString()} buses statewide`}
      </span>
    </div>
  )
  if (movie) return <div ref={movieRoot} className={credits === 0 ? 'movie no-credits' : 'movie'}>{map}{clockBox}<ColorKey palette={palette} mode={mode} colorBy={colorBy} /></div>
  return <>
    <section id="replay">
      <h1>Every bus, replayed</h1>
      <p className="chart-subtitle">From the positions NJ TRANSIT&rsquo;s buses reported: {longDay(at)}</p>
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
        <label className="pick speed">
          <span>Each second shows <output>{rateLabel(rate)}</output></span>
          <span>
            <input
              ref={setSpeed} type="range" min={0} max={RATES.length - 1} step={1} value={RATES.indexOf(rate as typeof RATES[number])}
              onChange={e => setRate(RATES[Number(e.target.value)])} aria-valuetext={rateLabel(rate)}
            />
          </span>
        </label>
        <Tooltip content={styleOpen ? 'Hide colors and trails' : 'Colors and trails'}>
          <button
            type="button" className={styleOpen ? 'style-toggle open' : 'style-toggle'} aria-expanded={styleOpen} aria-controls="map-style"
            aria-label="Colors and trails" onClick={() => setStyleOpen(o => !o)}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <circle cx={12} cy={12} r={3} />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
        </Tooltip>
      </div>
      {styleOpen && (
        <div id="map-style" className="map-controls map-style">
          <label className="pick">Color by
            <select value={colorBy} onChange={e => setColorBy(e.target.value as typeof colorBy)}>
              <option value="speed">Speed</option>
              <option value="service">Service</option>
              <option value="route">Route</option>
            </select>
          </label>
          <label className="pick">Buses
            <select value={busLook} onChange={e => setBusLook(e.target.value as typeof busLook)}>
              <option value="colored">Colored</option>
              <option value="plain">{mode === 'dark' ? 'White' : 'Black'}</option>
            </select>
          </label>
          <label className="pick">Trails
            <select value={trailLook} onChange={e => setTrailLook(e.target.value as typeof trailLook)}>
              <option value="colored">Colored</option>
              <option value="gray">Gray</option>
              <option value="off">None</option>
            </select>
          </label>
          <label className="pick">Trail length
            <select value={trailLength} onChange={e => setTrailLength(e.target.value as typeof trailLength)} disabled={trailLook === 'off'}>
              {TRAIL_LENGTHS.map(l => <option key={l} value={l}>{l === 'auto' ? 'Auto' : `${l} min`}</option>)}
            </select>
          </label>
          <label className="pick">Fast buses&rsquo; trails
            <select value={trailSpan} onChange={e => setTrailSpan(e.target.value as typeof trailSpan)} disabled={trailLook === 'off'}>
              <option value="time">Much longer</option>
              <option value="mid">A bit longer</option>
              <option value="distance">Same length</option>
            </select>
          </label>
          <label className="pick">Trails fade
            <select value={trailFade} onChange={e => setTrailFade(e.target.value as typeof trailFade)} disabled={trailLook === 'off'}>
              <option value="even">Evenly</option>
              <option value="quick">Quickly</option>
              <option value="none">Not at all</option>
            </select>
          </label>
        </div>
      )}
      <div ref={setFrameBox} className={framing ? 'replay-frame framing' : 'replay-frame'}>
        {map}
        {!framing && clockBox}
        {error && <p className="map-error" role="alert">This hour didn&rsquo;t load: {error.message}</p>}
      </div>
      <div className="player">
        <button type="button" className="play" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}>
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d={playing ? 'M6 5h4v14H6zM14 5h4v14h-4z' : 'M8 5v14l11-7z'} /></svg>
        </button>
        <Timeline covered={covered} start={from} end={to} t={at} hover={hoverT} onSeek={seek} onHover={setHoverT} />
        {canMakeVideos && <VideoButton open={framing} onClick={() => {
          pause()
          // A video replays: from live, the newest hour
          if (live && end !== null) seek(nextCovered(covered, end - HOUR_S) ?? end - BIN_S)
          setFraming(f => !f)
        }} />}
      </div>
      {framing && frameBox && (
        <VideoMaker box={frameBox} t={t} covered={covered} llz={llz} route={route ?? null} mapStyle={mapStyle} mode={mode} onRecord={pause} onClose={() => setFraming(false)}>
          {clockBox}
          <ColorKey palette={palette} mode={mode} colorBy={colorBy} />
        </VideoMaker>
      )}
      <ColorKey palette={palette} mode={mode} colorBy={colorBy} />
    </section>

    <section id="about-replay" className="prose">
      <h2>About this replay</h2>
      <p>
        NJ TRANSIT&rsquo;s buses report where they are about every 16 seconds. This site has saved every report since the afternoon of December 19,
        2026, and adds them to this replay every five minutes{end !== null && <> (the newest: {ago(end, now)})</>}. Playing past the newest goes
        live, showing each bus about a minute after it reports. <a href="/health">Health</a> shows how the archive is keeping up, hour by
        hour. Between reports, buses are drawn moving in a straight line at a steady speed.
      </p>
      <p>
        <b>Speed</b> is our estimate, not NJ TRANSIT&rsquo;s: how far each bus moved over the surrounding minute and a half, including stops and red
        lights. <b>Waiting</b> means it moved less than about 130 feet in five minutes, as at the end of a route.
      </p>
      <p>
        Each bus trails a line over where it&rsquo;s been, fading out behind it; colored by speed, a trail shows how fast the bus went at
        each point. A bus going 12 mph leaves a trail a second and a half of the replay long, unless you set its length, and a faster bus a
        longer one, though not in proportion: going four times as fast, it leaves one twice as long. Where trails run together, the newest
        draws over the rest. The gear button sets the colors, can draw the buses plain or the trails gray or not at all, and sets how long
        the trails are, how they fade, and how much longer a fast bus&rsquo;s is: as much as its speed, or not at all. Hover over a bus or
        a trail to see its route alone in color; click it to keep it that way.
      </p>
      <p>
        <b>Service</b> sorts buses by route number, as NJ TRANSIT numbers its routes: the 100s run to New York, and 1&ndash;99 are local routes
        around Newark and Jersey City; the rest are in gray. <b>Route</b> goes around the whole color wheel: each series of route numbers
        (the 400s around Philadelphia, the 700s in Bergen and Passaic counties, &hellip;) gets an arc of it, and each route a hue in its
        series&rsquo; arc, so routes that share a street look different. With hundreds of routes, colors can&rsquo;t name each one: hover over a
        bus to see its route, tap or click it to keep its route standing out, or pick a route to see it alone. Service&rsquo;s three colors are
        the easier to tell apart with color blindness.
      </p>
      <p>
        Where a bus loses GPS, as in the Lincoln Tunnel, it&rsquo;s drawn moving steadily from where it was last seen to where it turned up.
        If it was quiet for more than two and a half minutes, it disappears until it reports again.
      </p>
      <p>
        Only buses that are signed on to a trip are in the feed. Jitneys and other private carriers aren&rsquo;t. At midnight, NJ TRANSIT&rsquo;s
        feed often drops buses partway through a trip, until they start their next one: on six of the first eight nights, most of the buses on
        the road vanished from it at once (210 of 275 on the night of December 19).
      </p>
      <p>
        <b>The data</b>: every report is in <a href="/files/wal/vehicles">Files</a>, exactly as NJ TRANSIT sent it (GTFS-realtime, about four a
        minute), and the tracks this replay draws are there too, one file per hour (<a href="/files/derived/tracks/v1">derived/tracks</a>;{' '}
        <a href="https://github.com/hudcostreets/njt/blob/main/workers/lib/tracks.ts">format</a>). <a href="/data">Data</a> lists what else
        is here.
      </p>
    </section>
  </>
}
