import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { minutes } from '../src/lib/corridors'
import { captured, fmtBytes, fmtShare, hoursOf, type HourSummary } from '../src/lib/health'
import { byStreet, crossStreet, jerseyCity, titleCase } from '../src/lib/ridership'
import { PAGE_SECTIONS, pageSection } from '../src/lib/sections'

const hour = (ticks: number, expected = 60): HourSummary => {
  const none = { samples: 0, written: 0, errors: 0, bytes: 0 }
  return { expected, ticks, skipped: expected - ticks, died: 0, feeds: { vehicles: none, trips: none, alerts: none } }
}

describe('minutes', () => {
  it('uses seconds under a minute, and whole minutes from 10', () => {
    expect([null, .6, .7, 1, 8.1, 10.4].map(minutes)).toEqual(['–', '35 sec', '40 sec', '1 min', '8.1 min', '10 min'])
  })
})

describe('history', () => {
  it('lists hours in time order across days', () => {
    const history = [
      { date: '2026-12-20', hours: { '00': hour(60) } },
      { date: '2026-12-19', hours: { '21': hour(59), '20': hour(20, 20) } },
    ]
    expect(hoursOf(history).map(({ start, hour }) => [new Date(start).toISOString(), hour.ticks])).toEqual([
      ['2026-12-19T20:00:00.000Z', 20],
      ['2026-12-19T21:00:00.000Z', 59],
      ['2026-12-20T00:00:00.000Z', 60],
    ])
  })
  it('weights by expected minutes, and is null with no history', () => {
    expect([captured([hour(20, 20), hour(30)]), captured([])]).toEqual([50 / 80, null])
  })
  it('never rounds a gap up to 100%', () => {
    expect([1, .9999, .986, 0].map(fmtShare)).toEqual(['100%', '99.9%', '98.6%', '0%'])
  })
  it('formats sizes', () => {
    expect([479, 3_006_902, 1_500_000_000, 64_800_000_000].map(fmtBytes)).toEqual(['0 KB', '3 MB', '1.5 GB', '65 GB'])
  })
})

describe('ridership', () => {
  it('tidies stop names', () => {
    expect(['BERGEN AVE AT ACADEMY ST', 'JFK BLVD', '30TH ST'].map(titleCase)).toEqual(['Bergen Ave at Academy St', 'JFK Blvd', '30th St'])
    expect(["GROVE ST (100' E )", 'TRANS. CTR. PLATFORM C (B AFTER 11 PM)'].map(crossStreet)).toEqual(['Grove St', 'Transit Center Platform C'])
  })
  it('totals Jersey City by street, leaving out the 2019 Newark-area release', () => {
    const stops = jerseyCity(JSON.parse(readFileSync(join(import.meta.dirname, '../../ridership/stops.geojson'), 'utf8')))
    expect(stops.features.length).toBe(613)
    const streets = byStreet(stops)
    expect(streets.reduce((sum, s) => sum + s.riders, 0)).toBe(87289)
    expect(streets.slice(0, 2).map(s => [s.street, s.riders, s.busiest.properties.stop_code])).toEqual([
      ['JOURNAL SQUARE', 15788, '20883'],
      ['JFK BLVD', 15494, '20820'],
    ])
  })
})

describe('sections', () => {
  it('gives every section a code of its own, so `?p=` names one section on any page', () => {
    const codes = Object.values(PAGE_SECTIONS).flat().map(s => s.code)
    expect(codes.filter((c, i) => codes.indexOf(c) !== i)).toEqual([])
  })
  it("finds each page's first section by its code", () => {
    expect([pageSection('routes', 'l')?.id, pageSection('brt', 't')?.id]).toEqual(['routes', 'lines'])
  })
})
