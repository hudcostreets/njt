/** `/replay`'s speeds: minutes of the day per second of watching. DOM-free. */
import type { Param } from 'use-prms'

const { abs, log, round } = Math

/** The slider's stops, slowest first: from 10 seconds a second, for a few streets, to an hour, for a whole day */
export const RATES = [1 / 6, 1 / 4, 1 / 2, 1, 2, 3, 5, 10, 15, 30, 60] as const
export const DEFAULT_RATE = 3

/** `0.5` → `30 s`, `3` → `3 min`, `60` → `1 h` */
export const rateLabel = (rate: number): string =>
  rate < 1 ? `${round(rate * 60)}\u00a0s` : rate >= 60 ? `${rate / 60}\u00a0h` : `${rate}\u00a0min`

/** The stop nearest `rate`, by ratio */
export const nearestRate = (rate: number): number =>
  RATES.reduce((best, r) => abs(log(r / rate)) < abs(log(best / rate)) ? r : best)

/** The stop `by` steps from `rate`, held at the ends */
export function stepRate(rate: number, by: number): number {
  const i = RATES.indexOf(nearestRate(rate) as typeof RATES[number])
  return RATES[Math.max(0, Math.min(RATES.length - 1, i + by))]
}

/**
 * `x=`: minutes, or seconds with an `s` (`x=30s`); the default left out. Other values go to the nearest stop, so the
 * old `x=1`, `x=3` and `x=10` keep their meaning.
 */
export const rateParam: Param<number> = {
  encode: rate => rate === DEFAULT_RATE ? undefined : rate < 1 ? `${round(rate * 60)}s` : `${rate}`,
  decode: s => {
    const m = s?.match(/^(\d+(?:\.\d+)?)(s?)$/)
    if (!m || !(+m[1] > 0)) return DEFAULT_RATE
    return nearestRate(m[2] ? +m[1] / 60 : +m[1])
  },
}
