import { describe, expect, it } from 'vitest'
import { decodeEt } from '../src/lib/et'
import {
  clipEnd, clipStart, CREDITS, creditsAlpha, creditsParam, frameView, framing, mb, movieUrl, nearestShape, videoBytes, videoName, videoSize,
} from '../src/lib/videoPlan'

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
    const url = movieUrl({ from: at('261220T0800'), to: at('261220T0900'), seconds: 30, llz: { lat: 40.73, lng: -74.05, zoom: 13 }, route: '87', busColors: 'service', mode: 'dark', px: 1920 / 1072 })
    expect(url.split(/[?&]/)).toEqual([
      '/replay', 'mv', 'px=1.791045', 't=261220T0800', 'clip=261220T0800-261220T0900', 'mlen=30', 'cfps=30', 'll=40.7300-74.0500+13.00', 'T=d', 'x=2', 'r=87', 'c=service',
    ])
    // 3 hours in 15 s is 12 minutes a second: the nearest speed is 10. Colored by speed, the default, it says nothing of color
    expect(movieUrl({ from: at('261220T0800'), to: at('261220T1100'), seconds: 15, llz: { lat: 40.7, lng: -74, zoom: 11 }, route: null, mode: 'light', px: 2 }).split(/[?&]/).slice(-2))
      .toEqual(['T=l', 'x=10'])
    // The buses' and trails' style, past their defaults
    expect(movieUrl({
      from: at('261220T0800'), to: at('261220T0900'), seconds: 30, llz: { lat: 40.7, lng: -74, zoom: 11 }, route: null, mode: 'dark', px: 1,
      busColors: 'plain', busShape: 'arrow', trailColors: 'speed', trailLength: '2', trailSpan: 'time', trailFade: 'quick',
    }).split(/[?&]/).slice(-7)).toEqual(['x=2', 'c=plain', 'bs=arrow', 'tr=speed', 'tl=2', 'ts=time', 'tf=quick'])
    // Following a bus
    expect(movieUrl({ from: at('261220T0800'), to: at('261220T0900'), seconds: 30, llz: { lat: 40.7, lng: -74, zoom: 14 }, route: null, follow: '22048', mode: 'dark', px: 1 }).split(/[?&]/).slice(-3))
      .toEqual(['T=d', 'x=2', 'f=22048'])
  })

  it('shows the credits for a video’s first 5 s, then fades them over a second; or throughout, or not at all', () => {
    const alphas = (credits: keyof typeof CREDITS) => [0, 4.9, 5, 5.25, 5.5, 6, 30].map(s => creditsAlpha(s, CREDITS[credits].seconds))
    expect(alphas('start')).toEqual([1, 1, 1, 0.75, 0.5, 0, 0])
    expect(alphas('all')).toEqual([1, 1, 1, 1, 1, 1, 1])
    expect(alphas('off')).toEqual([0, 0, 0, 0, 0, 0, 0])
    // In the movie page's URL, as `cr`, where they don't show throughout
    const url = (credits: keyof typeof CREDITS) => movieUrl({
      from: at('261220T0800'), to: at('261220T0900'), seconds: 30, llz: { lat: 40.7, lng: -74, zoom: 11 }, route: null, mode: 'dark', px: 1, credits: CREDITS[credits].seconds,
    })
    const params = (u: string) => new URLSearchParams(u.split('?')[1])
    expect((['start', 'all', 'off'] as const).map(c => params(url(c)).get('cr'))).toEqual(['5', null, '0'])
    expect((['start', 'all', 'off'] as const).map(c => creditsParam(params(url(c))))).toEqual([5, null, 0])
    expect(['cr=x', 'cr=-1', 'cr=', ''].map(q => creditsParam(new URLSearchParams(q)))).toEqual([null, null, null, null])
  })

  it('sizes a video by its shape and short side', () => {
    expect([videoSize('tall', 720), videoSize('wide', 1080), videoSize('square', 540)])
      .toEqual([{ width: 720, height: 1280 }, { width: 1920, height: 1080 }, { width: 540, height: 540 }])
  })

  it('defaults to the shape nearest the map’s', () => {
    // A phone's map, a desktop's, a squarish window's
    expect([{ width: 382, height: 512 }, { width: 1100, height: 700 }, { width: 800, height: 760 }].map(nearestShape)).toEqual(['tall', 'wide', 'square'])
  })

  it('frames the shape on the map, and draws it on a page the frame’s size, or at least 360 px', () => {
    // A phone's map: the tall frame is 270 × 480, drawn on a 360 × 640 page, a third farther in
    expect(framing({ width: 382, height: 512 }, 'tall')).toEqual({
      frame: { width: 270, height: 480, left: 56, top: 16 }, page: { width: 360, height: 640 }, scale: 0.75,
    })
    // A desktop's: the page is the frame's size, to the whole pixel, in the shape exactly
    const { frame, page, scale } = framing({ width: 1100, height: 700 }, 'wide')
    expect([frame.width, frame.height, frame.left, page, +scale.toFixed(4)]).toEqual([1068, 600.75, 16, { width: 1072, height: 603 }, 0.9963])
    expect(framing({ width: 382, height: 512 }, 'square').page).toEqual({ width: 360, height: 360 })
  })

  it('zooms the page in as much as it’s larger than the frame', () => {
    expect(frameView({ lat: 40.73, lng: -74.05, zoom: 12 }, 0.5)).toEqual({ lat: 40.73, lng: -74.05, zoom: 13 })
  })

  it('estimates the file’s size as the encoder’s target bitrate', () => {
    // 22.9 MB is what a phone recorded at 1080 × 1920 for 30 s
    expect([videoSize('tall', 1080), videoSize('tall', 720), videoSize('tall', 540)].map(d => mb(videoBytes(d, 30))))
      .toEqual(['23\u00a0MB', '11\u00a0MB', '6.1\u00a0MB'])
    expect(+(videoBytes(videoSize('tall', 1080), 30) / 1e6).toFixed(1)).toBe(22.9)
  })

  it('names the file by its start and length', () => {
    expect([videoName(at('261220T0800'), at('261220T0900')), videoName(at('261220T2330'), at('261221T0000'))]).toEqual(['njt-replay-261220T0800-1h', 'njt-replay-261220T2330-30m'])
    // Buses colored by route, rather than by speed, the default, in a different file from the same hour's by speed
    expect(videoName(at('261220T0800'), at('261220T0900'), 'route')).toEqual('njt-replay-261220T0800-1h-route')
  })
})
