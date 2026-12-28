import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { enumParam, llzParam, stringParam, useUrlState } from 'use-prms'
import { useActions } from 'use-kbd'
import { movieTimes, paintDom } from 'tk-movie'
import { useMoviePage } from 'tk-movie/react'
import { useMovieSeek, useReplayClock } from 'tk-replay'
import type { Map as MaplibreMap } from 'maplibre-gl'
import { ColorKey, ReplayMap } from '../components/ReplayMap'
import { canMakeVideos, VideoButton, VideoMaker } from '../components/DownloadVideo'
import { Timeline } from '../components/Timeline'
import { replayView } from '../lib/countyView'
import { hourQuery, useCoverage } from '../lib/data'
import { clock, dayEnd, dayStart, decodeEt, encodeEt, etDay, longDay, shortDay } from '../lib/et'
import { RATES, rateLabel, rateParam, stepRate } from '../lib/rates'
import { BIN_S, COLOR_BYS, defaultStart, HOUR_S, hourOf, nextCovered } from '../lib/replay'
import { useSidewaysRange } from '../lib/sidewaysRange'
import { creditsAlpha, creditsParam } from '../lib/videoPlan'
import { useMode } from '../lib/useMode'

const { floor, max, min } = Math

const viewParam = llzParam({ default: replayView() })
const timeParam = stringParam()
const colorParam = enumParam('speed', COLOR_BYS)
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
  const [llz, setLlz] = useUrlState('ll', viewParam, { debounce: 300 })
  const [playing, setPlaying] = useState(() => !url && !movie && !reducedMotion())
  // A time previewed by hovering the timeline: shown instead of `t`, which waits, paused, until the pointer leaves
  const [hoverT, setHoverT] = useState<number | null>(null)

  // The hour that's loaded, which the clock and movie mode wait for: set from the hour's query below, which needs the
  // clock's `t`. A ref, read when they ask
  const loaded = useRef<number | null>(null)
  // The clock: it waits while an hour loads, and skips any time that nothing was captured. `ready` is asked each frame,
  // and is the same function throughout, as a new one restarts the clock's loop
  const ready = useCallback((t: number) => loaded.current === hourOf(t) || nextCovered(covered, t) !== t, [covered])
  const next = useCallback((t: number) => nextCovered(covered, t), [covered])
  const [t, setT] = useReplayClock({
    start: (url ? decodeEt(url) : null) ?? start, rate: rate * 60, playing: playing && hoverT === null, ready, next,
    onEnd: () => setPlaying(false),
  })

  // What the map, clock and counts show
  const shown = hoverT ?? t
  const hour = hourOf(shown)
  const has = nextCovered(covered, shown) === shown
  const { data, error } = useQuery({ ...hourQuery(hour), enabled: has })
  useEffect(() => { loaded.current = data ? hour : null })
  const client = useQueryClient()
  const upcoming = nextCovered(covered, hour + HOUR_S)
  useEffect(() => { if (upcoming !== null) void client.prefetchQuery(hourQuery(hourOf(upcoming))) }, [client, upcoming])
  // Where `toggle` starts over from the beginning
  const finished = nextCovered(covered, t + 60) === null

  // The URL names the moment once it's chosen, or stopped at; not while it's changing 60 times a second
  const seek = useCallback((t: number) => {
    setT(t)
    setUrl(encodeEt(t))
  }, [setT, setUrl])
  const toggle = useCallback(() => {
    if (playing) setUrl(encodeEt(t))
    else if (finished) setT(start)
    setPlaying(!playing)
  }, [playing, finished, start, t, setT, setUrl])
  const pause = useCallback(() => {
    if (!playing) return
    setUrl(encodeEt(t))
    setPlaying(false)
  }, [playing, t, setUrl])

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
  const buses = covered.get(floor(shown / BIN_S) * BIN_S)

  useActions({
    'replay:play': { label: 'Play / pause', group: 'Replay', keywords: ['animation', 'stop', 'start'], defaultBindings: ['space', 'k'], handler: toggle },
    'replay:back': { label: 'Back 10 minutes', group: 'Replay', defaultBindings: ['arrowleft'], handler: () => seek(nextCovered(covered, t - 600) ?? t) },
    'replay:forward': { label: 'Forward 10 minutes', group: 'Replay', defaultBindings: ['arrowright'], handler: () => seek(nextCovered(covered, t + 600) ?? t) },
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
      hour={data ?? null} t={shown} trail={trailFor(rate)} route={route ?? null} onRoute={r => setRoute(r ?? undefined)}
      llz={llz} onMove={setLlz} mode={mode} palette={palette} colorBy={colorBy} movie={movie} pixelRatio={px} onFrame={movie ? onFrame : undefined}
      keepFocus={framing}
    />
  )
  const now = (
    <div className="now">
      <b>{clock(shown)}</b>
      <span>{shortDay(shown)}</span>
      <span>{!has ? 'Nothing captured' : route ? `Route ${route}` : buses !== undefined && `${buses.toLocaleString()} buses statewide`}</span>
    </div>
  )
  if (movie) return <div ref={movieRoot} className={credits === 0 ? 'movie no-credits' : 'movie'}>{map}{now}<ColorKey palette={palette} mode={mode} colorBy={colorBy} /></div>
  return <>
    <section id="replay">
      <h1>Every bus, replayed</h1>
      <p className="chart-subtitle">From the positions NJ TRANSIT&rsquo;s buses reported: {longDay(t)}</p>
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
        <label className="pick">Color by
          <select value={colorBy} onChange={e => setColorBy(e.target.value as typeof colorBy)}>
            <option value="speed">Speed</option>
            <option value="service">Service</option>
            <option value="route">Route</option>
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
      </div>
      <div ref={setFrameBox} className={framing ? 'replay-frame framing' : 'replay-frame'}>
        {map}
        {!framing && now}
        {error && <p className="map-error" role="alert">This hour didn&rsquo;t load: {error.message}</p>}
      </div>
      <div className="player">
        <button type="button" className="play" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}>
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d={playing ? 'M6 5h4v14H6zM14 5h4v14h-4z' : 'M8 5v14l11-7z'} /></svg>
        </button>
        <Timeline covered={covered} start={from} end={to} t={t} hover={hoverT} onSeek={seek} onHover={setHoverT} />
        {canMakeVideos && <VideoButton open={framing} onClick={() => { pause(); setFraming(f => !f) }} />}
      </div>
      {framing && frameBox && (
        <VideoMaker box={frameBox} t={t} covered={covered} llz={llz} route={route ?? null} colorBy={colorBy} mode={mode} onRecord={pause} onClose={() => setFraming(false)}>
          {now}
          <ColorKey palette={palette} mode={mode} colorBy={colorBy} />
        </VideoMaker>
      )}
      <ColorKey palette={palette} mode={mode} colorBy={colorBy} />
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
        <b>Service</b> sorts buses by route number, as NJ TRANSIT numbers its routes: the 100s run to New York, and 1&ndash;99 are local routes
        around Newark and Jersey City; the rest are in gray. <b>Route</b> goes around the whole color wheel: each series of route numbers
        (the 400s around Philadelphia, the 700s in Bergen and Passaic counties, &hellip;) gets an arc of it, and each route a hue in its
        series&rsquo; arc, so routes that share a street look different. With hundreds of routes, colors can&rsquo;t name each one: hover over a
        bus to see its route, tap or click it to make its route stand out, or pick a route to see it alone. Service&rsquo;s three colors are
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
