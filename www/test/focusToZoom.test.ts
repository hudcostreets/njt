import { describe, expect, it } from 'vitest'
import { type Blocked, hintPolicy, meantForMap } from '../src/lib/focusToZoom'

const drag = (dx: number, dy: number): Blocked => ({ kind: 'touch', dx, dy })

describe('focusToZoom', () => {
  it('takes a sideways drag as meant for the map, and one up or down as a page scroll', () => {
    expect([drag(40, 5), drag(-40, 20), drag(5, 60), drag(30, 25), drag(8, 0), { kind: 'wheel' as const }].map(meantForMap))
      .toEqual([true, true, false, false, false, true])
  })

  it('hints for a whole gesture, then not for 15 s', () => {
    const hint = hintPolicy()
    // A page scroll: no hint, and no quiet time after it
    expect([hint(drag(2, 30), 0), hint(drag(4, 80), 50)]).toEqual([false, false])
    // A sideways drag: the hint, as long as it goes on, even as it turns
    expect([hint(drag(6, 2), 1000), hint(drag(30, 4), 1050), hint(drag(40, 90), 1300), hint(drag(40, 150), 1600)]).toEqual([false, true, true, true])
    // Then quiet, until 15 s after it showed
    expect([hint(drag(50, 0), 3000), hint({ kind: 'wheel' }, 16_000), hint(drag(50, 0), 16_100)]).toEqual([false, false, true])
  })
})
