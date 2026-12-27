import { describe, expect, it } from 'vitest'
import { parsePathTrains, PATH_FROM, pathLines, pathMoment, pathTrainsUrl, sameTrain, trainWhere, type PathTrain } from '../src/lib/path'

// Two trains as pa.hccs.dev returns them (2026-12-27), trimmed to the fields this site reads, plus some it ignores
const RESPONSE = {
  t: 1798396351.058,
  trains: [
    {
      line: 'NWK-WTC', name: 'Newark – World Trade Center', colors: ['D93A30'], target: 'WTC', headsign: 'World Trade Center', dir: 'ToNY',
      from: 'HAR', to: 'JSQ', frac: 0.034, lon: -74.15325, lat: 40.74071,
      stops: [{ station: 'NWK', at: 1798396231 }, { station: 'HAR', at: 1798396329 }], arrive: 1798397739,
    },
    {
      line: 'JSQ-33S', name: 'Journal Square – 33rd Street', colors: ['FF9900'], target: '33S', headsign: '33rd Street', dir: 'ToNY',
      station: 'JSQ', lon: -74.06289, lat: 40.73301, stops: [{ station: 'JSQ', at: 1798396400 }], arrive: 1798397800,
    },
  ],
}

const NWK: PathTrain = { line: 'NWK-WTC', name: 'Newark – World Trade Center', colors: ['D93A30'], headsign: 'World Trade Center', lon: -74.15325, lat: 40.74071 }
const JSQ: PathTrain = { line: 'JSQ-33S', name: 'Journal Square – 33rd Street', colors: ['FF9900'], headsign: '33rd Street', lon: -74.06289, lat: 40.73301 }

describe('parsePathTrains', () => {
  it('keeps the fields this site draws', () => {
    expect(parsePathTrains(RESPONSE)).toEqual({ t: 1798396351.058, trains: [NWK, JSQ] })
  })

  it('keeps station names where pa sends them (path b082076 on)', () => {
    const named = {
      t: 1,
      trains: [
        { ...RESPONSE.trains[0], fromName: 'Harrison', toName: 'Journal Square' },
        { ...RESPONSE.trains[1], stationName: 'Journal Square' },
      ],
    }
    expect(parsePathTrains(named).trains).toEqual([
      { ...NWK, fromName: 'Harrison', toName: 'Journal Square' },
      { ...JSQ, stationName: 'Journal Square' },
    ])
  })

  it('names the field it can’t use', () => {
    expect(() => parsePathTrains({ t: 1, trains: [{ ...RESPONSE.trains[0], lat: null }] })).toThrow('pa.hccs.dev trains: trains[0].lat isn’t a number')
    expect(() => parsePathTrains({ t: 1, trains: [{ ...RESPONSE.trains[0], colors: ['red'] }] })).toThrow('pa.hccs.dev trains: trains[0].colors aren’t hex colors')
    expect(() => parsePathTrains({ t: 1 })).toThrow('pa.hccs.dev trains: trains isn’t a list')
  })
})

describe('moments', () => {
  it('rounds down to 15 seconds, so each request is for the past and repeats', () => {
    expect([pathMoment(1798396351.9), pathMoment(1798396350), pathMoment(1798396364.99)]).toEqual([1798396350, 1798396350, 1798396350])
    expect(pathTrainsUrl(1798396366)).toBe('https://pa.hccs.dev/api/live/trains?t=1798396365')
  })

  it('starts with pa’s archive, 2026-12-27 17:11 UTC', () => {
    expect(new Date(PATH_FROM * 1000).toISOString()).toBe('2026-12-27T17:11:00.000Z')
  })
})

describe('pathLines', () => {
  it('lists each line once, by name', () => {
    expect(pathLines([NWK, JSQ, { ...NWK, lon: -74.07 }])).toEqual([
      { line: 'JSQ-33S', name: 'Journal Square – 33rd Street', color: '#FF9900' },
      { line: 'NWK-WTC', name: 'Newark – World Trade Center', color: '#D93A30' },
    ])
  })
})

describe('sameTrain', () => {
  const later = { ...NWK, lon: -74.1505, lat: 40.7409 }
  it('follows a train to where it is 15 s later', () => {
    expect(sameTrain([JSQ, later], NWK)).toBe(later)
  })
  it('finds none once it’s gone, nor one of another line or direction nearby', () => {
    expect(sameTrain([JSQ], NWK)).toBeNull()
    expect(sameTrain([{ ...later, headsign: 'Newark' }], NWK)).toBeNull()
    expect(sameTrain([{ ...NWK, lon: -74.0 }], NWK)).toBeNull()
  })
})

describe('trainWhere', () => {
  it('says where a train is, when pa names its stations', () => {
    expect([
      trainWhere({ ...JSQ, stationName: 'Journal Square' }),
      trainWhere({ ...NWK, fromName: 'Harrison', toName: 'Journal Square' }),
      trainWhere(NWK),
    ]).toEqual(['At Journal Square', 'Between Harrison and Journal Square', null])
  })
})

