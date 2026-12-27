import { describe, expect, it } from 'vitest'
import { decodeTracks, encodeTracks, type Track } from '../../workers/lib/tracks'
import { dayEnd, dayStart, decodeEt, encodeEt, etDay } from '../src/lib/et'
import { coverage, defaultStart, headsAt, newest, nextCovered, PARKED, speedBin, withSpeeds } from '../src/lib/replay'

const HOUR = 1797717600
// About 111 m per .001° of latitude
const north = (vehicle: string, ...points: [t: number, millidegrees: number][]): Track =>
  ({ vehicle, route: '87', start: '17:00:00', points: points.map(([t, d]) => [HOUR + t, 40.7 + d / 1000, -74.05]) })
const hour = (...tracks: Track[]) => withSpeeds(decodeTracks(encodeTracks(tracks, HOUR)))

describe('headsAt', () => {
  const moving = hour(north('1', [0, 0], [100, 10], [200, 10]), north('2', [150, 0], [160, 1]))
  const at = (t: number) => {
    const { count, tracks, points, positions } = headsAt(moving, HOUR + t)
    return Array.from({ length: count }, (_, i) => ({ vehicle: moving.vehicles[tracks[i]], point: points[i], lat: +positions[2 * i + 1].toFixed(4) }))
  }
  it('puts each bus part way along, and only while it has reports', () => {
    expect([50, 155, 200].map(at)).toEqual([
      [{ vehicle: '1', point: 0, lat: 40.705 }],
      [{ vehicle: '1', point: 1, lat: 40.71 }, { vehicle: '2', point: 3, lat: 40.7005 }],
      [],
    ])
  })
  it('holds a bus where it last reported, for `hold` seconds, unless its next trip has begun', () => {
    // Bus 1's second trip starts where its first ends, at 100
    const trips = hour(
      north('1', [0, 0], [100, 10]),
      { ...north('1', [100, 10], [130, 13]), start: '17:30:00' },
      north('2', [0, 0], [50, 5]),
    )
    const held = (t: number) => {
      const { count, tracks, positions } = headsAt(trips, HOUR + t, undefined, 60)
      return Array.from({ length: count }, (_, i) => ({ track: tracks[i], lat: +positions[2 * i + 1].toFixed(4) }))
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

describe('newest', () => {
  it('is the latest report of any bus', () => {
    expect([newest(hour(north('1', [0, 0], [100, 10]), north('2', [20, 0], [130, 5]))), newest(hour())]).toEqual([HOUR + 130, null])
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
})
