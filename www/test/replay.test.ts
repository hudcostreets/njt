import { describe, expect, it } from 'vitest'
import { decodeTracks, encodeTracks, type Track } from '../../workers/lib/tracks'
import { dayEnd, dayStart, decodeEt, encodeEt, etDay } from '../src/lib/et'
import { headsAt } from 'tk-replay'
import { coverage, defaultStart, nextCovered, PARKED, routeShade, scrubTime, serviceOf, speedBin, withSpeeds } from '../src/lib/replay'

const HOUR = 1797717600
// About 111 m per .001° of latitude
const north = (vehicle: string, ...points: [t: number, millidegrees: number][]): Track =>
  ({ vehicle, route: '87', start: '17:00:00', points: points.map(([t, d]) => [HOUR + t, 40.7 + d / 1000, -74.05]) })
const hour = (...tracks: Track[]) => withSpeeds(decodeTracks(encodeTracks(tracks, HOUR)))

// `headsAt` is tk-replay's, tested there. This checks that njt's hours go in as they are: their `vehicles` say which
// track is a bus's next trip, which ends its hold
describe('headsAt, on an hour of tracks', () => {
  it('holds a bus where it last reported, for `hold` seconds, unless its next trip has begun', () => {
    // Bus 1's second trip starts where its first ends, at 100
    const trips = hour(
      north('1', [0, 0], [100, 10]),
      { ...north('1', [100, 10], [130, 13]), start: '17:30:00' },
      north('2', [0, 0], [50, 5]),
    )
    const held = (t: number) => {
      const { count, paths, positions } = headsAt(trips, HOUR + t, undefined, 60)
      return Array.from({ length: count }, (_, i) => ({ track: paths[i], lat: +positions[2 * i + 1].toFixed(4) }))
    }
    expect([40, 100, 109, 140, 189, 190].map(held)).toEqual([
      [{ track: 0, lat: 40.704 }, { track: 2, lat: 40.704 }],
      [{ track: 1, lat: 40.71 }, { track: 2, lat: 40.705 }],
      [{ track: 1, lat: 40.7109 }, { track: 2, lat: 40.705 }],
      [{ track: 1, lat: 40.713 }],
      [{ track: 1, lat: 40.713 }],
      [],
    ])
  })
})

describe('withSpeeds', () => {
  it('averages over the surrounding minute and a half', () => {
    // 11.1 m/s for 5 minutes, then stopped for 10
    const { speeds, bins } = hour(north('1', [0, 0], [150, 15], [300, 30], [600, 30], [900, 30]))
    expect([...speeds].map(s => Math.round(s))).toEqual([25, 25, 12, 0, 0])
    expect([...bins]).toEqual([2, 2, 2, PARKED, PARKED])
  })
  it('bins', () => {
    expect([0, 5.9, 6, 12, 25, 60].map(speedBin)).toEqual([0, 0, 1, 2, 3, 3])
  })
})

describe('coverage', () => {
  const none = Array<null>(8).fill(null)
  const at = (s: string) => Date.parse(`2026-12-${s}:00-05:00`) / 1000
  const full = (start: number) => ({ start, buses: Array<number>(12).fill(5) })
  const covered = coverage({ hours: [{ start: at('19T15:00'), buses: [...none, 1, 2, 3, 4] }, full(at('19T16:00')), full(at('20T06:00'))] })
  it('skips to where capture resumes', () => {
    expect([at('19T10:00'), at('19T15:41'), at('19T17:00'), at('20T07:00')].map(t => nextCovered(covered, t)))
      .toEqual([at('19T15:40'), at('19T15:41'), at('20T06:00'), null])
  })
  it('starts at 7am on the newest day, once that day has an hour after it', () => {
    const midnight = (t: number) => dayStart(etDay(t))
    const longer = new Map([...covered, ...coverage({ hours: [full(at('20T07:00')), full(at('20T08:00'))] })])
    expect([defaultStart(covered, midnight), defaultStart(longer, midnight), defaultStart(new Map(), midnight)]).toEqual([at('19T15:40'), at('20T07:00'), null])
  })
})

describe('Eastern time', () => {
  it('round-trips through the URL, either side of a clock change', () => {
    expect(['261220T0830', '260308T0130', '260308T0330', '261101T0030', '261101T2359'].map(s => encodeEt(decodeEt(s)!)))
      .toEqual(['261220T0830', '260308T0130', '260308T0330', '261101T0030', '261101T2359'])
    expect([decodeEt('nope'), decodeEt('261399T0000')]).toEqual([null, null])
  })
  it('days are 23 to 25 hours long', () => {
    expect(['2026-03-08', '2026-12-20', '2026-11-01'].map(d => (dayEnd(d) - dayStart(d)) / 3600)).toEqual([23, 24, 25])
    expect(new Date(dayStart('2026-12-20') * 1000).toISOString()).toBe('2026-12-20T05:00:00.000Z')
  })

  it('lands a hover or click on the timeline on the quarter hour, or the minute with Alt', () => {
    const [start, end] = [dayStart('2026-12-21'), dayEnd('2026-12-21')]
    const at = (frac: number, exact = false) => encodeEt(scrubTime(frac, start, end, exact))
    // 9:40 AM is 0.4028 of the way through the day
    expect([at(0.4028), at(0.4028, true), at(0.4063), at(0.4063, true)]).toEqual(['261221T0945', '261221T0940', '261221T0945', '261221T0945'])
    // The ends: midnight, and the day's last minute
    expect([at(-0.1), at(0.004), at(0.999), at(1.2), at(1, true)]).toEqual(['261221T0000', '261221T0000', '261221T2359', '261221T2359', '261221T2359'])
  })

})

describe('serviceOf', () => {
  it('sorts routes into kinds of service by number', () => {
    const routes = ['1', '99', '100', '126', '199', '200', '319', '459', '986', 'go25', 'GO28', 'BRT', '']
    expect(routes.map(serviceOf)).toEqual([1, 1, 0, 0, 0, 2, 2, 2, 2, 1, 1, 2, 2])
  })
})

describe('routeShade', () => {
  it('gives neighboring route numbers far-apart shades, the same for a route every time', () => {
    expect(['84', '85', '86', '87', '88', '123', '125', '126', 'go25', 'GO28'].map(routeShade)).toEqual([0, 2, 1, 3, 0, 3, 2, 1, 2, 0])
    // Without a number: from its name
    expect(['BRT', 'X'].map(routeShade)).toEqual([0, 0])
    expect(['Y', 'Z'].map(routeShade)).toEqual([2, 1])
  })
})
