/** Which way each bus is heading, for drawing it as an arrow */
import type { Heads } from 'tk-replay'
import { PARKED, type Hour } from './replay'

const { atan2, cos, max, min, PI } = Math

/** How far a bus must have moved for its heading to count: farther than its reports wander while it stands still */
export const HEADING_M = 25
/** How many points back, or ahead, to look for that: a bus that hasn't moved in that long has no heading */
const LOOK = 40
const M_PER_DEGREE = 111_320

/**
 * Each head's heading, in degrees counterclockwise from east, as on a north-up map: from where it was before it last
 * moved `HEADING_M`, to the next point it reports. A bus that hasn't moved that far since its track began goes by where
 * it will first have. NaN for a bus that's parked (`PARKED`), or hasn't moved that far in `LOOK` points either way.
 */
export function headings(hour: Hour, heads: Heads): Float32Array {
  const { offsets, positions, bins } = hour
  const out = new Float32Array(heads.count).fill(NaN)
  const far = (HEADING_M / M_PER_DEGREE) ** 2
  // From point `p` to point `q`: degrees counterclockwise from east, or null if they're too close
  const angle = (p: number, q: number): number | null => {
    const dx = (positions[2 * q] - positions[2 * p]) * cos(positions[2 * p + 1] * PI / 180)
    const dy = positions[2 * q + 1] - positions[2 * p + 1]
    return dx * dx + dy * dy < far ? null : atan2(dy, dx) * 180 / PI
  }
  for (let i = 0; i < heads.count; i++) {
    const v = heads.vertices[i]
    if (bins[v] === PARKED) continue
    const track = heads.paths[i]
    const [a, b] = [offsets[track], offsets[track + 1]]
    const to = min(v + 1, b - 1)
    let found: number | null = null
    for (let k = v; found === null && k >= max(a, v - LOOK); k--) found = angle(k, to)
    for (let k = to + 1; found === null && k < min(b, to + LOOK); k++) found = angle(v, k)
    if (found !== null) out[i] = found
  }
  return out
}
