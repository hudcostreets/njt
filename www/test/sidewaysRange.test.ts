import { describe, expect, it } from 'vitest'
import { gesture, valueAt } from '../src/lib/sidewaysRange'

describe('sidewaysRange', () => {
  it('waits 8 px to say which way a touch is going, then calls it by its larger move', () => {
    expect([[3, 4], [7, -7], [8, 2], [-12, 9], [2, 8], [6, -30], [10, 10]].map(([dx, dy]) => gesture(dx, dy)))
      .toEqual([null, null, 'drag', 'drag', 'scroll', 'scroll', 'scroll'])
  })

  it('reads the value under a finger, snapped to the step, between where the thumb can go', () => {
    const speed = { min: 0, max: 8, step: 1 }
    // 216 px wide at 100, thumb 16: its center runs from 108 to 308, 25 px a step
    const at = (x: number) => valueAt(x, { left: 100, width: 216 }, speed, 16)
    expect([90, 108, 120, 121, 208, 295, 308, 400].map(at)).toEqual([0, 0, 0, 1, 4, 7, 8, 8])
  })

  it('spans a whole input with no thumb, as the timeline draws it', () => {
    const day = { min: 1000, max: 1000 + 1439 * 60, step: 60 }
    const at = (x: number) => valueAt(x, { left: 0, width: 1440 }, day, 0)
    // Halfway is 719.5 steps in, which rounds up
    expect([0, 0.4, 0.6, 720, 1440].map(at)).toEqual([1000, 1000, 1060, 1000 + 720 * 60, 1000 + 1439 * 60])
  })
})
