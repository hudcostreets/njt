import { useCallback, useEffect, useRef, useState } from 'react'
import type { LLZ } from 'use-prms'
import type { MoviePage } from 'tk-movie'
import { Tooltip } from 'tk-tooltip'
import { Toggle } from './Toggle'
import { clock, shortDay } from '../lib/et'
import type { Mode } from '../lib/palette'
import { clipEnd, clipStart, FPS, LENGTHS, type Length, movieUrl, PX, type Range, type Size, SIZES, videoName } from '../lib/videoPlan'

const { max, min } = Math

/** The recorder's module, loaded on first use: it brings the muxer */
const recorder = () => import('tk-movie/record')
type Movie = Awaited<ReturnType<Awaited<ReturnType<typeof recorder>>['recordMovie']>>

/** Longest side of the preview, CSS px */
const PREVIEW = 360

type Phase =
  | { kind: 'setup' }
  | { kind: 'recording', done: number, total: number }
  | { kind: 'done', movie: Movie, url: string }

/** WebCodecs, without loading anything: the button shows only where a video can be made */
const hasEncoder = typeof VideoEncoder !== 'undefined'

/**
 * `/replay`'s Download video: a dialog to pick a stretch of the day, a length and a size, then a video made in this
 * browser. The movie-mode page draws each frame, in a visible iframe (a hidden one's animation frames can stall), and
 * `tk-movie`'s recorder encodes them.
 */
export function DownloadVideo({ t, covered, llz, route, mode, onOpen }: {
  t: number
  covered: Map<number, number>
  llz: LLZ
  route: string | null
  mode: Mode
  /** E.g. pausing the page's own replay, which would compete with the recording for frames */
  onOpen?: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const abort = useRef<AbortController | null>(null)
  const [from, setFrom] = useState(() => clipStart(t))
  const [range, setRange] = useState<Range>('1h')
  const [length, setLength] = useState<Length>(30)
  const [size, setSize] = useState<Size>('square')
  const [sizes, setSizes] = useState<Partial<Record<Size, boolean>>>({})
  const [phase, setPhase] = useState<Phase>({ kind: 'setup' })
  const [error, setError] = useState<string | null>(null)

  const to = clipEnd(from, range, covered)
  const seconds = LENGTHS[length]
  const { width, height } = SIZES[size]
  const src = movieUrl({ from, to, seconds, llz, route, mode })

  const open = useCallback(() => {
    setFrom(clipStart(t))
    setError(null)
    onOpen?.()
    dialog.current?.showModal()
    // Which sizes this browser can encode
    recorder().then(
      async ({ canRecord }) => {
        const can = Object.fromEntries(await Promise.all(Object.entries(SIZES).map(async ([k, s]) => [k, await canRecord(s.width, s.height)])))
        setSizes(can)
        setSize(size => can[size] ? size : (Object.keys(SIZES) as Size[]).find(k => can[k]) ?? size)
      },
      (e: unknown) => setError(`The recorder didn’t load: ${e instanceof Error ? e.message : e}`),
    )
  }, [t, onOpen])

  const reset = useCallback(() => {
    abort.current?.abort()
    abort.current = null
    setPhase(p => {
      if (p.kind === 'done') URL.revokeObjectURL(p.url)
      return { kind: 'setup' }
    })
  }, [])
  // Closing the dialog cancels a recording and lets go of a finished video
  useEffect(() => reset, [reset])

  const record = useCallback(async () => {
    setError(null)
    const controller = new AbortController()
    abort.current = controller
    setPhase({ kind: 'recording', done: 0, total: 0 })
    try {
      const { recordPage } = await recorder()
      // The iframe renders with the recording phase; wait for its page to say what it will draw
      const page = await new Promise<MoviePage>((resolve, reject) => {
        const started = Date.now()
        const poll = () => {
          if (controller.signal.aborted) return reject(new DOMException('Cancelled', 'AbortError'))
          const m = frame.current?.contentWindow?.__movie
          if (m) return resolve(m)
          if (Date.now() - started > 60_000) return reject(new Error('The replay didn’t load in a minute'))
          setTimeout(poll, 100)
        }
        poll()
      })
      if (!page.draw) throw new Error('The replay can’t draw its frames here')
      if (!page.frames) throw new Error('Nothing was captured in that stretch')
      setPhase({ kind: 'recording', done: 0, total: page.frames })
      const movie = await recordPage(page, {
        width, height,
        onProgress: (done, total) => setPhase({ kind: 'recording', done, total }),
        signal: controller.signal,
      })
      setPhase({ kind: 'done', movie, url: URL.createObjectURL(movie.blob) })
    } catch (e) {
      if (controller.signal.aborted) return
      setError(e instanceof Error ? e.message : `${e}`)
      setPhase({ kind: 'setup' })
    } finally {
      if (abort.current === controller) abort.current = null
    }
  }, [width, height])

  const save = useCallback(async () => {
    if (phase.kind !== 'done') return
    const { saveMovie } = await recorder()
    saveMovie(phase.movie, videoName(from, to))
  }, [phase, from, to])

  if (!hasEncoder) return null
  // The iframe is the video's size over `PX`, shrunk to fit the preview, and a narrow screen
  const scale = min(PREVIEW, window.innerWidth - 64) / (max(width, height) / PX)
  const minutes = Math.round((to - from) / 60)
  return <>
    <Tooltip content="Download a video of the replay" mouseOnly>
      <button type="button" className="download-video" onClick={open} aria-label="Download a video">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
        </svg>
      </button>
    </Tooltip>
    <dialog ref={dialog} className="video-dialog" onClose={reset} aria-labelledby="video-dialog-title">
      <header>
        <h2 id="video-dialog-title">Download a video</h2>
        <button type="button" className="close" aria-label="Close" onClick={() => dialog.current?.close()}>×</button>
      </header>
      {phase.kind === 'setup' && <>
        <p>From {clock(from)} on {shortDay(from)}, as the map shows it now.</p>
        <Toggle
          legend="Covering" value={range} onChange={setRange}
          options={[{ value: '30m', label: '30\u00a0min' }, { value: '1h', label: '1\u00a0hour' }, { value: '3h', label: '3\u00a0hours' }, { value: 'day', label: 'To day’s end' }]}
        />
        <Toggle
          legend="Lasting" value={`${length}` as `${Length}`} onChange={v => setLength(Number(v) as Length)}
          options={[{ value: '15', label: '15\u00a0s' }, { value: '30', label: '30\u00a0s' }, { value: '60', label: '1\u00a0min' }]}
        />
        <Toggle
          legend="Size" value={size} onChange={setSize}
          options={(Object.keys(SIZES) as Size[]).map(k => ({
            value: k, label: <>{SIZES[k].label}<small>{SIZES[k].width}×{SIZES[k].height}</small></>,
            disabled: sizes[k] === false, tip: sizes[k] === false ? 'This browser can’t encode video this size' : undefined,
          }))}
        />
        <p className="video-summary">
          {clock(from)} to {clock(to)} ({minutes < 60 ? `${minutes}\u00a0min` : `${+(minutes / 60).toFixed(1)}\u00a0h`}) in {seconds}&nbsp;s: {seconds * FPS} frames,
          made in this browser. Keep this tab open while it records.
        </p>
        <button type="button" className="go" disabled={to <= from || sizes[size] === false} onClick={() => void record()}>Make the video</button>
      </>}
      {phase.kind === 'recording' && <>
        <div className="video-preview" style={{ width: width / PX * scale, height: height / PX * scale }}>
          <iframe ref={frame} src={src} title="The replay, recording" width={width / PX} height={height / PX} style={{ transform: `scale(${scale})` }} />
        </div>
        <progress value={phase.done} max={phase.total || 1} />
        <p className="video-summary">{phase.total ? `Frame ${phase.done} of ${phase.total}` : 'Loading the replay…'}</p>
        <button type="button" onClick={reset}>Cancel</button>
      </>}
      {phase.kind === 'done' && <>
        <video src={phase.url} controls playsInline style={{ width: width / PX * scale, height: height / PX * scale }} />
        <p className="video-summary">
          {phase.movie.width}×{phase.movie.height}, {(phase.movie.frames / FPS).toFixed(0)}&nbsp;s, {(phase.movie.blob.size / 1e6).toFixed(1)}&nbsp;MB ({phase.movie.extension.slice(1).toUpperCase()})
        </p>
        <div className="video-actions">
          <button type="button" className="go" onClick={() => void save()}>Save</button>
          <button type="button" onClick={reset}>Make another</button>
        </div>
      </>}
      {error && <p className="map-error" role="alert">{error}</p>}
    </dialog>
  </>
}
