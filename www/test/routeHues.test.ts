import { describe, expect, it } from 'vitest'
import { hueOf, OTHER_SERIES, routeHue, SERIES, seriesHues, seriesOf } from '../src/lib/routeHues'

const { abs, min } = Math
/** Degrees apart, around the wheel */
const apart = (a: number, b: number) => min(abs(a - b), 360 - abs(a - b))

describe('seriesOf', () => {
  it('sorts routes by NJ TRANSIT’s numbering, Newark’s GO buses with the locals, the rest as other', () => {
    const routes = ['1', '99', 'go25', 'GO28', '100', '199', '230', '319', '409', '551', '606', '712', '871', '986', 'BRT', '']
    expect(routes.map(seriesOf)).toEqual([0, 0, 0, 0, 1, 1, OTHER_SERIES, 2, 3, 4, 5, 6, 7, OTHER_SERIES, OTHER_SERIES, OTHER_SERIES])
  })
})

describe('routeHue', () => {
  it('is the same for a route every time, per theme', () => {
    const routes = ['84', '85', '86', '126', 'go25', '319', '409', '507', '606', '712', '871', '986', 'BRT']
    expect(routes.map(r => routeHue(r, 'dark'))).toEqual([
      '#de9215', '#f8934a', '#ea7756', '#639bf8', '#da7431', '#ebca45', '#c590f5', '#1bbdbe', '#f1788b', '#87cc68', '#f793dc', '#9f9f9f', '#9f9f9f',
    ])
    expect(routes.map(r => routeHue(r, 'light'))).toEqual([
      '#b27304', '#d66e08', '#c8512e', '#326bcb', '#b35403', '#c0a00a', '#9a62ca', '#098788', '#c84b63', '#448a16', '#d56dba', '#757575', '#757575',
    ])
  })

  it('keeps each route in its series’ arc of hues', () => {
    for (const mode of ['dark', 'light'] as const) {
      const outside = []
      for (let n = 1; n < 900; n++) {
        const series = seriesOf(`${n}`)
        if (series === OTHER_SERIES) continue
        const [lo, hi] = SERIES[series].hues
        const hue = hueOf(routeHue(`${n}`, mode))
        // Within rounding to 8-bit color
        if (apart(hue, (lo + hi) / 2) > (hi - lo) / 2 + .5) outside.push([n, hue])
      }
      expect(outside).toEqual([])
    }
  })

  it('gives neighboring numbers, which often share streets, hues far apart in their arc', () => {
    // 84, 85, 86 on Bergenline Avenue; the arc is 45° wide
    const hues = ['84', '85', '86'].map(r => Math.round(hueOf(routeHue(r, 'dark'))))
    expect(hues).toEqual([71, 54, 37])
  })
})

describe('seriesHues', () => {
  it('spans each arc, for the key', () => {
    expect(seriesHues(1, 'dark').map(c => Math.round(hueOf(c)))).toEqual([225, 238, 251, 265])
    expect(seriesHues(OTHER_SERIES, 'dark')).toEqual(['#ababab'])
  })
})
