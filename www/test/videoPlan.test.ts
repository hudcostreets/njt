import { describe, expect, it } from 'vitest'
import { decodeEt } from '../src/lib/et'
import { clipEnd, clipStart, movieUrl, videoName } from '../src/lib/videoPlan'

const at = (s: string) => decodeEt(s)!
// Captured from 7:00 to 23:55 on Dec 20 (five-minute bins)
const covered = new Map(Array.from({ length: 204 }, (_, i) => [at('261220T0700') + 300 * i, 400]))

describe('videoPlan', () => {
  it('starts at the minute shown', () => {
    expect(clipStart(at('261220T0800') + 42)).toBe(at('261220T0800'))
  })

  it('ends after the range, at the day’s end, or at the last moment captured', () => {
    expect([
      clipEnd(at('261220T0800'), '1h', covered),
      clipEnd(at('261220T0800'), 'day', covered),
      clipEnd(at('261220T2330'), '3h', covered),
    ]).toEqual([at('261220T0900'), at('261221T0000'), at('261221T0000')])
    const partial = new Map([...covered].filter(([t]) => t < at('261220T1000')))
    expect(clipEnd(at('261220T0800'), '3h', partial)).toBe(at('261220T1000'))
  })

  it('names the movie page’s frames, view and speed in its URL', () => {
    const url = movieUrl({ from: at('261220T0800'), to: at('261220T0900'), seconds: 30, llz: { lat: 40.73, lng: -74.05, zoom: 13 }, route: '87', mode: 'dark' })
    expect(url.split(/[?&]/)).toEqual([
      '/replay', 'mv', 'px=1.5', 't=261220T0800', 'clip=261220T0800-261220T0900', 'mlen=30', 'cfps=30', 'll=40.7300-74.0500+13.00', 'T=d', 'x=2', 'r=87',
    ])
    // 3 hours in 15 s is 12 minutes a second: the nearest speed is 10
    expect(movieUrl({ from: at('261220T0800'), to: at('261220T1100'), seconds: 15, llz: { lat: 40.7, lng: -74, zoom: 11 }, route: null, mode: 'light' }).split(/[?&]/).slice(-2))
      .toEqual(['T=l', 'x=10'])
  })

  it('names the file by its start and length', () => {
    expect([videoName(at('261220T0800'), at('261220T0900')), videoName(at('261220T2330'), at('261221T0000'))]).toEqual(['njt-replay-261220T0800-1h', 'njt-replay-261220T2330-30m'])
  })
})
