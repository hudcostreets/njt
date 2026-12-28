/**
 * Each bus's trail at a moment: the stretch of its track behind it, from where it is back to where the trail ends, each
 * point with how far along the trail it is (0 at the bus, 1 at the end), for fading it out. Built for each frame, for
 * only the buses' recent stretches, so that each trail can be its own length
 */
import type { Hour } from './replay'

const { max, min, sqrt } = Math

/**
 * What a trail's length measures: `time`, a fixed time, so that a bus going twice as fast leaves a trail twice as long;
 * `distance`, a fixed distance; or `mid`, between them, a trail growing as the square root of its bus's speed
 */
export type TrailSpan = 'time' | 'mid' | 'distance'
export const TRAIL_SPANS: readonly TrailSpan[] = ['time', 'mid', 'distance']

/** How a trail fades: evenly from its bus to its end, quickly at first, or not at all, ending sharply */
export type TrailFade = 'even' | 'quick' | 'none'
export const TRAIL_FADES: readonly TrailFade[] = ['even', 'quick', 'none']

/** A trail is as long, in each span, as a bus going this fast leaves in the trail's time */
export const REF_MPH = 12
/** Slower than this, a trail ages as at this speed, so that a waiting bus's trail still shrinks */
const MIN_MPH = 2
/** No trail reaches further back than this, the most a track file holds before its hour (`LEAD_S`) */
export const MAX_TRAIL_S = 300

/** How fast a trail ages at `mph`, in seconds of trail per second, for each span */
const AGING: Record<TrailSpan, (mph: number) => number> = {
  time: () => 1,
  mid: mph => sqrt(max(mph, MIN_MPH) / REF_MPH),
  distance: mph => max(mph, MIN_MPH) / REF_MPH,
}

/** Alpha, 0–1, at `x` of the way along a trail */
export const FADES: Record<TrailFade, (x: number) => number> = {
  even: x => 1 - x,
  quick: x => (1 - x) * (1 - x),
  none: () => 1,
}

export interface Trails {
  /** Trail `i`'s points are `starts[i]` to `starts[i + 1]`, from its bus back */
  starts: Uint32Array
  /** lon, lat, lon, lat… */
  positions: Float64Array
  /** How far along its trail each point is: 0 at the bus, 1 at the end */
  along: Float32Array
  /** The point of `hour` each point takes its color from: the track point at or before it */
  points: Uint32Array
  /** The track each trail is on */
  tracks: Uint32Array
}

/** A growable array, for building `Trails` */
class Grow<A extends Float64Array | Float32Array | Uint32Array> {
  n = 0
  a: A
  constructor(a: A) { this.a = a }
  push(...xs: number[]) {
    if (this.n + xs.length > this.a.length) {
      const a = new (this.a.constructor as new (n: number) => A)(2 * (this.n + xs.length))
      a.set(this.a)
      this.a = a
    }
    for (const x of xs) this.a[this.n++] = x
  }
  done(): A { return this.a.slice(0, this.n) as A }
}

/**
 * The trails at `t` (epoch seconds), each `seconds` long at `REF_MPH`, on the tracks `keep` keeps (all, without it). A
 * bus's trail runs back across its earlier tracks (`hour.vehicles`), and a bus that's gone leaves its trail to age away.
 * A trail cut short, by the start of its bus's first track or by `MAX_TRAIL_S`, still fades out by its end
 */
export function trailsAt(hour: Hour, t: number, { seconds, span, keep }: {
  seconds: number
  span: TrailSpan
  keep?: ((track: number) => boolean) | undefined
}): Trails {
  const { from, offsets, times, positions, speeds, vehicles } = hour
  const aging = AGING[span]
  const s = t - from
  const starts = new Grow(new Uint32Array(256))
  const out = new Grow(new Float64Array(8192))
  const along = new Grow(new Float32Array(4096))
  const points = new Grow(new Uint32Array(4096))
  const tracks = new Grow(new Uint32Array(256))
  starts.push(0)
  // A vehicle's tracks are consecutive and in time order, so going backwards, a trail that reaches the start of one
  // goes on along the one before: how far it had got (seconds of trail) and when
  type Carry = { vehicle: string, w: number, at: number }
  let carry: Carry | null = null
  // Where the trail being built began, perhaps on a later track
  let chain = 0
  for (let i = offsets.length - 2; i >= 0; i--) {
    const [a, b] = [offsets[i], offsets[i + 1] - 1]
    const prior: Carry | null = carry?.vehicle === vehicles[i] ? carry : null
    carry = null
    if (b < a || s < times[a]) continue
    // Where the trail starts: at the bus, between points `k` and `k + 1`; or at the last point, if the bus has gone
    // (or gone on to its next track), the time since aging it as at `REF_MPH`
    let [cx, cy, ct] = [positions[2 * b], positions[2 * b + 1], times[b]]
    let w: number = prior ? prior.w + prior.at - ct : max(0, s - ct)
    let k = b
    if (!prior && s < ct) {
      let lo = a
      while (k - lo > 1) {
        const mid = (lo + k) >>> 1
        if (times[mid] <= s) lo = mid
        else k = mid
      }
      const f = (s - times[lo]) / (times[k] - times[lo])
      cx = positions[2 * lo] + f * (positions[2 * k] - positions[2 * lo])
      cy = positions[2 * lo + 1] + f * (positions[2 * k + 1] - positions[2 * lo + 1])
      ct = s
      k = lo
    }
    if (w >= seconds || s - ct >= MAX_TRAIL_S) continue
    const first = points.n
    if (!prior) chain = first
    out.push(cx, cy)
    along.push(w / seconds)
    points.push(k)
    // Back along the track until the trail's seconds, or the track file's, run out: how far along it gets
    let reach = 0
    for (let j = k; j >= a; j--) {
      const dt = ct - times[j]
      if (dt <= 0) continue
      const dw = dt * aging(speeds[j])
      if (w + dw >= seconds || s - times[j] >= MAX_TRAIL_S) {
        const f = min((seconds - w) / dw, (MAX_TRAIL_S - (s - ct)) / dt)
        out.push(cx + f * (positions[2 * j] - cx), cy + f * (positions[2 * j + 1] - cy))
        reach = (w + f * dw) / seconds
        along.push(reach)
        points.push(j)
        break
      }
      w += dw
      ;[cx, cy, ct] = [positions[2 * j], positions[2 * j + 1], times[j]]
      out.push(cx, cy)
      along.push(w / seconds)
      points.push(j)
    }
    if (points.n - first < 2 || (keep && !keep(i))) {
      out.n = 2 * first
      along.n = points.n = first
    } else {
      starts.push(points.n)
      tracks.push(i)
    }
    // On along the bus's earlier track, if the trail reaches it; or done, fading out by its end however short it was cut
    const last = offsets[i] - 1
    if (!reach && i > 0 && vehicles[i - 1] === vehicles[i] && last >= offsets[i - 1] && w + ct - times[last] < seconds && s - times[last] < MAX_TRAIL_S) {
      carry = { vehicle: vehicles[i], w, at: ct }
      continue
    }
    reach ||= w / seconds
    if (reach > 0 && reach < 1) for (let p = chain; p < points.n; p++) along.a[p] /= reach
  }
  return { starts: starts.done(), positions: out.done(), along: along.done(), points: points.done(), tracks: tracks.done() }
}

/** The trails of `trails` on the tracks `keep` keeps, in the same order */
export function someTrails(trails: Trails, keep: (track: number) => boolean): Trails {
  const { starts, positions, along, points, tracks } = trails
  const kept = Array.from(tracks.keys()).filter(i => keep(tracks[i]))
  const n = kept.reduce((n, i) => n + starts[i + 1] - starts[i], 0)
  const out: Trails = {
    starts: new Uint32Array(kept.length + 1), positions: new Float64Array(2 * n), along: new Float32Array(n),
    points: new Uint32Array(n), tracks: new Uint32Array(kept.length),
  }
  let k = 0
  kept.forEach((i, j) => {
    const [a, b] = [starts[i], starts[i + 1]]
    out.positions.set(positions.subarray(2 * a, 2 * b), 2 * k)
    out.along.set(along.subarray(a, b), k)
    out.points.set(points.subarray(a, b), k)
    out.tracks[j] = tracks[i]
    out.starts[j + 1] = k += b - a
  })
  return out
}
