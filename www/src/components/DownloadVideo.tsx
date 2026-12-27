import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { LLZ } from 'use-prms'
import type { MoviePage } from 'tk-movie'
import { Tooltip } from 'tk-tooltip'
import { Toggle } from './Toggle'
import { clock, shortDay } from '../lib/et'
import type { Mode } from '../lib/palette'
import {
  clipEnd, clipStart, type Dims, FPS, frameView, framing, LENGTHS, type Length, mb, movieUrl, nearestShape, RANGES, type Range,
  type Resolution, RESOLUTIONS, type Shape, SHAPES, videoBytes, videoName, videoSize,
} from '../lib/videoPlan'

const { max, min, round } = Math

/** The recorder's module, loaded on first use: it brings the muxer */
const recorder = () => import('tk-movie/record')
type Movie = Awaited<ReturnType<Awaited<ReturnType<typeof recorder>>['recordMovie']>>

/** Longest side of the preview while recording, CSS px */
const PREVIEW = 360

/** What's recorded, fixed when it starts */
type Take = { src: string, page: Dims, video: Dims, name: string }
type Phase =
  | { kind: 'setup' }
  | { kind: 'recording', take: Take, done: number, total: number }
  | { kind: 'done', take: Take, movie: Movie, url: string }

/** WebCodecs, without loading anything: the button shows only where a video can be made */
export const canMakeVideos = typeof VideoEncoder !== 'undefined'

/** The player's button, to start (or stop) framing a video */
export function VideoButton({ active, onClick }: { active: boolean, onClick: () => void }) {
  return (
    <Tooltip content="Download a video of the replay" mouseOnly>
      <button type="button" className="download-video" onClick={onClick} aria-label="Download a video" aria-pressed={active}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
        </svg>
      </button>
    </Tooltip>
  )
}

type Options = { shape: Shape, resolution: Resolution, range: Range, length: Length }
const OPTIONS_KEY = 'replay.video'
/** The last video's options, where this browser kept them */
function storedOptions(): Partial<Options> {
  try {
    const o = JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? '{}') as Record<string, unknown>
    return {
      ...(typeof o.shape === 'string' && o.shape in SHAPES && { shape: o.shape as Shape }),
      ...(RESOLUTIONS.includes(o.resolution as Resolution) && { resolution: o.resolution as Resolution }),
      ...(typeof o.range === 'string' && o.range in RANGES && { range: o.range as Range }),
      ...(typeof o.length === 'number' && o.length in LENGTHS && { length: o.length as Length }),
    }
  } catch {
    return {}
  }
}

/** An element's size, CSS px, as it changes */
function useSize(el: HTMLElement): Dims {
  const [size, setSize] = useState(() => ({ width: el.offsetWidth, height: el.offsetHeight }))
  useEffect(() => {
    const observer = new ResizeObserver(() => setSize({ width: el.offsetWidth, height: el.offsetHeight }))
    observer.observe(el)
    return () => observer.disconnect()
  }, [el])
  return size
}

const key = ({ width, height }: Dims) => `${width}x${height}`

/**
 * Framing and making a video of `/replay`: a frame over the map, in the video's shape, that the map moves and zooms under,
 * showing the clock, key and credits as the video will; options below the player; then a video made in this browser. The
 * movie-mode page draws each frame at the frame's size, so the video looks as the frame does, at any resolution; it
 * renders in a visible iframe (a hidden one's animation frames can stall), and `tk-movie`'s recorder encodes it.
 */
export function VideoMaker({ box, t, covered, llz, route, mode, onRecord, onClose, children }: {
  /** The map's frame, where the video's is drawn */
  box: HTMLElement
  t: number
  covered: Map<number, number>
  llz: LLZ
  route: string | null
  mode: Mode
  /** E.g. pausing the page's own replay, which would compete with the recording for frames */
  onRecord?: () => void
  onClose: () => void
  /** What the movie page shows over its map, besides the credits (a clock, a key), to preview in the frame */
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const iframe = useRef<HTMLIFrameElement>(null)
  const abort = useRef<AbortController | null>(null)
  const size = useSize(box)
  const [options, setOptions] = useState<Options>(() => ({
    shape: nearestShape({ width: box.offsetWidth, height: box.offsetHeight }), resolution: 720, range: '1h', length: 30, ...storedOptions(),
  }))
  useEffect(() => { try { localStorage.setItem(OPTIONS_KEY, JSON.stringify(options)) } catch { /* private mode */ } }, [options])
  const set = <K extends keyof Options>(k: K) => (v: Options[K]) => setOptions(o => ({ ...o, [k]: v }))
  const [can, setCan] = useState<Record<string, boolean>>({})
  // The map's credits, which the video shows open: its style has loaded by the time a video is framed
  const [credits] = useState(() => box.querySelector('.maplibregl-ctrl-attrib-inner')?.textContent ?? '')
  const [phase, setPhase] = useState<Phase>({ kind: 'setup' })
  const [error, setError] = useState<string | null>(null)

  const { shape, resolution, range, length } = options
  const from = clipStart(t)
  const to = clipEnd(from, range, covered)
  const seconds = LENGTHS[length]
  const video = videoSize(shape, resolution)
  const { frame, page, scale } = framing(size, shape)

  // Which sizes this browser can encode
  useEffect(() => {
    let live = true
    recorder().then(
      async ({ canRecord }) => {
        const sizes = (Object.keys(SHAPES) as Shape[]).flatMap(s => RESOLUTIONS.map(r => videoSize(s, r)))
        const results = await Promise.all(sizes.map(async d => [key(d), await canRecord(d.width, d.height)] as const))
        if (live) setCan(Object.fromEntries(results))
      },
      (e: unknown) => { if (live) setError(`The recorder didn’t load: ${e instanceof Error ? e.message : e}`) },
    )
    return () => { live = false }
  }, [])

  const reset = useCallback(() => {
    abort.current?.abort()
    abort.current = null
    setPhase(p => {
      if (p.kind === 'done') URL.revokeObjectURL(p.url)
      return { kind: 'setup' }
    })
  }, [])
  // Leaving cancels a recording and lets go of a finished video
  useEffect(() => reset, [reset])

  const record = useCallback(async () => {
    onRecord?.()
    setError(null)
    const controller = new AbortController()
    abort.current = controller
    const take: Take = {
      src: movieUrl({ from, to, seconds, llz: frameView(llz, scale), route, mode, px: video.width / page.width }),
      page, video, name: videoName(from, to),
    }
    setPhase({ kind: 'recording', take, done: 0, total: 0 })
    dialog.current?.showModal()
    try {
      const { recordPage } = await recorder()
      // The iframe renders with the recording phase; wait for its page to say what it will draw
      const moviePage = await new Promise<MoviePage>((resolve, reject) => {
        const started = Date.now()
        const poll = () => {
          if (controller.signal.aborted) return reject(new DOMException('Cancelled', 'AbortError'))
          const m = iframe.current?.contentWindow?.__movie
          if (m) return resolve(m)
          if (Date.now() - started > 60_000) return reject(new Error('The replay didn’t load in a minute'))
          setTimeout(poll, 100)
        }
        poll()
      })
      if (!moviePage.draw) throw new Error('The replay can’t draw its frames here')
      if (!moviePage.frames) throw new Error('Nothing was captured in that stretch')
      setPhase({ kind: 'recording', take, done: 0, total: moviePage.frames })
      const movie = await recordPage(moviePage, {
        ...video,
        onProgress: (done, total) => setPhase({ kind: 'recording', take, done, total }),
        signal: controller.signal,
      })
      setPhase({ kind: 'done', take, movie, url: URL.createObjectURL(movie.blob) })
    } catch (e) {
      if (controller.signal.aborted) return
      dialog.current?.close()
      setError(e instanceof Error ? e.message : `${e}`)
    } finally {
      if (abort.current === controller) abort.current = null
    }
  }, [onRecord, from, to, seconds, llz, scale, route, mode, video, page])

  const save = useCallback(async () => {
    if (phase.kind !== 'done') return
    const { saveMovie } = await recorder()
    saveMovie(phase.movie, phase.take.name)
  }, [phase])

  const minutes = round((to - from) / 60)
  const take = phase.kind === 'setup' ? null : phase.take
  // The page, shrunk to fit the dialog, and a narrow screen
  const fit = take ? min(PREVIEW, window.innerWidth - 64) / max(take.page.width, take.page.height) : 1
  return <>
    {createPortal(
      <div className="video-frame" style={{ left: frame.left, top: frame.top, width: frame.width, height: frame.height }} aria-hidden>
        <div className="movie-overlays" style={{ width: page.width, height: page.height, transform: `scale(${scale})` }}>
          {children}
          {credits && <div className="credits">{credits}</div>}
        </div>
      </div>,
      box,
    )}
    <section className="video-panel" aria-labelledby="video-panel-title">
      <header>
        <h2 id="video-panel-title">Download a video</h2>
        <button type="button" className="close" aria-label="Close" onClick={onClose}>×</button>
      </header>
      <p>Move and zoom the map to frame it. It starts at {clock(from)} on {shortDay(from)}: scrub the timeline to change that.</p>
      <Toggle
        legend="Shape" value={shape} onChange={set('shape')}
        options={(Object.keys(SHAPES) as Shape[]).map(k => ({ value: k, label: SHAPES[k].label }))}
      />
      <Toggle
        legend="Resolution" value={`${resolution}` as `${Resolution}`} onChange={v => set('resolution')(Number(v) as Resolution)}
        options={RESOLUTIONS.map(r => {
          const d = videoSize(shape, r)
          const no = can[key(d)] === false
          return {
            value: `${r}` as `${Resolution}`, label: <>{d.width}×{d.height}<small>≤{mb(videoBytes(d, seconds))}</small></>,
            disabled: no, tip: no ? 'This browser can’t encode video this size' : undefined,
          }
        })}
      />
      <Toggle
        legend="Covering" value={range} onChange={set('range')}
        options={[{ value: '30m', label: '30\u00a0min' }, { value: '1h', label: '1\u00a0hour' }, { value: '3h', label: '3\u00a0hours' }, { value: 'day', label: 'To day’s end' }]}
      />
      <Toggle
        legend="Lasting" value={`${length}` as `${Length}`} onChange={v => set('length')(Number(v) as Length)}
        options={[{ value: '15', label: '15\u00a0s' }, { value: '30', label: '30\u00a0s' }, { value: '60', label: '1\u00a0min' }]}
      />
      <p className="video-summary">
        {clock(from)} to {clock(to)} ({minutes < 60 ? `${minutes}\u00a0min` : `${+(minutes / 60).toFixed(1)}\u00a0h`}) in {seconds}&nbsp;s,
        at {video.width}×{video.height}: up to {mb(videoBytes(video, seconds))}, made in this browser.
      </p>
      <button type="button" className="go" disabled={to <= from || can[key(video)] === false} onClick={() => void record()}>Make the video</button>
      {error && <p className="map-error" role="alert">{error}</p>}
    </section>
    <dialog ref={dialog} className="video-dialog" onClose={reset} aria-labelledby="video-dialog-title">
      <header>
        <h2 id="video-dialog-title">{phase.kind === 'done' ? 'Your video' : 'Making the video'}</h2>
        <button type="button" className="close" aria-label="Close" onClick={() => dialog.current?.close()}>×</button>
      </header>
      {phase.kind === 'recording' && <>
        <div className="video-preview" style={{ width: phase.take.page.width * fit, height: phase.take.page.height * fit }}>
          <iframe
            ref={iframe} src={phase.take.src} title="The replay, recording" width={phase.take.page.width} height={phase.take.page.height}
            style={{ transform: `scale(${fit})` }}
          />
        </div>
        <progress value={phase.done} max={phase.total || 1} />
        <p className="video-summary">{phase.total ? `Frame ${phase.done} of ${phase.total}. Keep this tab open.` : 'Loading the replay…'}</p>
        <button type="button" onClick={() => dialog.current?.close()}>Cancel</button>
      </>}
      {phase.kind === 'done' && <>
        <video src={phase.url} controls playsInline style={{ width: phase.take.page.width * fit, height: phase.take.page.height * fit }} />
        <p className="video-summary">
          {phase.movie.width}×{phase.movie.height}, {(phase.movie.frames / FPS).toFixed(0)}&nbsp;s, {(phase.movie.blob.size / 1e6).toFixed(1)}&nbsp;MB ({phase.movie.extension.slice(1).toUpperCase()})
        </p>
        <div className="video-actions">
          <button type="button" className="go" onClick={() => void save()}>Save</button>
          <button type="button" onClick={() => dialog.current?.close()}>Make another</button>
        </div>
      </>}
    </dialog>
  </>
}
