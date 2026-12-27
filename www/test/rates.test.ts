import { describe, expect, it } from 'vitest'
import { DEFAULT_RATE, nearestRate, RATES, rateLabel, rateParam, stepRate } from '../src/lib/rates'

describe('rates', () => {
  it('labels each stop', () => {
    expect(RATES.map(rateLabel)).toEqual(['10 s', '15 s', '30 s', '1 min', '2 min', '3 min', '5 min', '10 min', '15 min', '30 min', '1 h'].map(l => l.replace(' ', '\u00a0')))
  })

  it('encodes stops for the URL, leaving out the default', () => {
    expect(RATES.map(rateParam.encode)).toEqual(['10s', '15s', '30s', '1', '2', undefined, '5', '10', '15', '30', '60'])
  })

  it('decodes them back, old links included, and anything else to the nearest stop', () => {
    expect(RATES.map(r => rateParam.decode(rateParam.encode(r)))).toEqual([...RATES])
    expect(['1', '3', '10', '45s', '4', '25', '120', '0', 'fast', undefined].map(rateParam.decode)).toEqual([1, 3, 10, 1, 5, 30, 60, DEFAULT_RATE, DEFAULT_RATE, DEFAULT_RATE])
  })

  it('steps between stops, held at the ends', () => {
    expect([stepRate(3, 1), stepRate(3, -1), stepRate(60, 1), stepRate(1 / 6, -1), stepRate(4, 1)]).toEqual([5, 2, 60, 1 / 6, 10])
    expect(nearestRate(0.4)).toBe(1 / 2)
  })
})
