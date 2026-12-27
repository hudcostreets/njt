import { useCallback, useMemo, useState } from 'react'
import { boolParam, codeParam, llzParam, useUrlState } from 'use-prms'
import { useActions } from 'use-kbd'
import { jumpToSection } from 'use-prms/sections'
import { BusMap, type Show } from '../components/BusMap'
import { LiveBuses } from '../components/LiveBuses'
import { Segmented } from '../components/Segmented'
import { countyView } from '../lib/countyView'
import {
  BUCKETS, bucketIndex, busiestStreets, extent, hours, measure, MIXES, minutes, periodPhrase, PERIODS, RARE_LABEL,
  type ColorBy, type Corridors, type Period, type Segment,
} from '../lib/corridors'
import { useCorridors, useCounty, useStops } from '../lib/data'
import type { Palette } from '../lib/palette'
import { byStreet, crossStreet, titleCase, type Stop } from '../lib/ridership'
import { useMode } from '../lib/useMode'

const periodParam = codeParam<Period>('am', [['am', 'am'], ['md', 'md'], ['pm', 'pm'], ['ev', 'ev']])
const colorParam = codeParam<ColorBy>('headway', [['headway', 'h'], ['mix', 'm']])
const showParam = codeParam<Show>('buses', [['buses', 'b'], ['riders', 'r'], ['both', 'br']])
const viewParam = llzParam({ default: countyView() })

const STREETS_SHOWN = 25
const METHOD = 'https://github.com/hudcostreets/njt/blob/main/ridership/README.md#riders-on-board-street-by-street-jersey-city'

function Swatch({ color, width, dashed }: { color: string, width: number, dashed?: boolean }) {
  return (
    <svg width="34" height="10" aria-hidden>
      <line x1="1" x2="33" y1="5" y2="5" stroke={color} strokeWidth={width} strokeDasharray={dashed ? '7 4' : undefined} />
    </svg>
  )
}

function Key({ colorBy, palette, stopping, show }: { colorBy: ColorBy, palette: Palette, stopping: boolean, show: Show }) {
  return <>
    {show !== 'buses' && (
      <div className="map-key">
        <ul>
          {show === 'riders' && <li><Swatch color={palette.ridersLine} width={6} />Riders on board, each direction: wider line, more riders</li>}
          <li><span className="dot" />Riders getting on and off, by stop: bigger circle, more riders</li>
          <li><b>Jersey City only</b></li>
        </ul>
      </div>
    )}
    {show !== 'riders' && <div className="map-key">
      <b>{colorBy === 'mix' ? 'Where routes share a street' : 'A bus every… (each direction)'}</b>
      <ul>
        {colorBy === 'mix'
          ? <>
            {MIXES.map((m, i) => <li key={m.label}><Swatch color={palette.mix[i]} width={5} />{m.label}</li>)}
            <li><Swatch color={palette.rare} width={2} />{RARE_LABEL}</li>
          </>
          : BUCKETS.map((b, i) => <li key={b.label}><Swatch color={palette.ramp[i]} width={b.width} />{b.label}</li>)}
        {!stopping && <li><Swatch color="var(--text-muted)" width={4} dashed />Passing without stopping</li>}
        <li><Swatch color={palette.rail} width={2} />Trains and light rail</li>
      </ul>
    </div>}
  </>
}

export default function MapPage() {
  const corridors = useCorridors()
  const county = useCounty()
  const error = corridors.error ?? county.error
  if (error) return <p role="alert">Couldn&rsquo;t load the map&rsquo;s data: {error.message}</p>
  if (!corridors.data || !county.data) return <p className="loading" role="status">Loading the map…</p>
  return <Loaded data={corridors.data} county={county.data} />
}

function Loaded({ data, county }: { data: Corridors, county: NonNullable<ReturnType<typeof useCounty>['data']> }) {
  const meta = data.metadata
  const { mode, palette } = useMode()
  const [period, setPeriod] = useUrlState('t', periodParam)
  const [stopping, setStopping] = useUrlState('s', boolParam)
  const [colorBy, setColorBy] = useUrlState('c', colorParam)
  const [show, setShow] = useUrlState('l', showParam)
  const stops = useStops()
  const [llz, setLlz] = useUrlState('ll', viewParam, { debounce: 300 })
  const [focus, setFocus] = useState<{ segment: Segment } | { stop: Stop } | null>(null)
  const [all, setAll] = useState(false)
  const view = useMemo(() => ({ period, stopping }), [period, stopping])

  const streets = useMemo(() => busiestStreets(data, view), [data, view])
  const most = streets.length ? measure(streets[0].properties, 'bph', view) : 0
  const visit = useCallback((segment: Segment) => {
    if (show === 'riders') setShow('both')
    jumpToSection('map')
    setFocus({ segment })
  }, [show, setShow])
  const ridden = useMemo(() => stops.data && byStreet(stops.data), [stops.data])
  const visitStop = useCallback((stop: Stop) => {
    if (show === 'buses') setShow('both')
    jumpToSection('map')
    setFocus({ stop })
  }, [show, setShow])

  useActions({
    ...Object.fromEntries(PERIODS.map((id, i) => [`period:${id}`, {
      label: `Show ${periodPhrase(meta.periods[id])}`,
      group: 'Map',
      keywords: ['time', 'period', hours(meta.periods[id])],
      defaultBindings: [String(i + 1)],
      handler: () => setPeriod(id),
    }])),
    'map:show': { label: 'Show buses / riders / both', group: 'Map', keywords: ['ridership', 'layer'], defaultBindings: ['l'], handler: () => setShow(show === 'buses' ? 'both' : show === 'both' ? 'riders' : 'buses') },
    'map:stopping': { label: 'Count all buses / only those stopping', group: 'Map', defaultBindings: ['s'], handler: () => setStopping(!stopping) },
    'map:color': { label: 'Color by headway / mix of routes', group: 'Map', defaultBindings: ['c'], handler: () => setColorBy(colorBy === 'mix' ? 'headway' : 'mix') },
    ...Object.fromEntries(streets.map(f => [`street:${f.id}`, {
      label: `${f.properties.street} (${f.properties.dir.toLowerCase()})`,
      group: 'Streets',
      keywords: ['street', 'find', 'go to'],
      handler: () => visit(f),
    }])),
  })

  const when = `${periodPhrase(meta.periods[period])}, weekdays`
  return <>
    <LiveBuses />

    <section id="map">
      <h2>{show === 'riders' ? 'Where people ride' : 'How often the bus comes'}</h2>
      <p className="chart-subtitle">
        {show === 'riders'
          ? 'Jersey City, NJ TRANSIT riders on an average weekday, April 2025: on board along each street, and getting on and off at each stop'
          : <>Hudson County, all NJ TRANSIT routes on a street combined: {when} ({hours(meta.periods[period])})</>}
      </p>
      <div className="map-controls">
        <Segmented
          name="show" legend="Show" value={show} onChange={setShow}
          options={[{ value: 'buses', label: 'Buses' }, { value: 'riders', label: 'Riders' }, { value: 'both', label: 'Both' }]}
        />
        {/* The rider counts are whole-day totals, so none of these would change them */}
        {show !== 'riders' && <>
          <Segmented
            name="period" legend="Time of day" value={period} onChange={setPeriod}
            options={PERIODS.map(id => ({ value: id, label: meta.periods[id].label, note: hours(meta.periods[id]) }))}
          />
          <Segmented
            name="count" legend="Count" value={stopping ? 'stop' : 'all'} onChange={v => setStopping(v === 'stop')}
            options={[{ value: 'all', label: 'All buses' }, { value: 'stop', label: 'Only those stopping' }]}
          />
          <Segmented
            name="color" legend="Color by" value={colorBy} onChange={setColorBy}
            options={[{ value: 'headway', label: 'Headway' }, { value: 'mix', label: 'Mix of routes' }]}
          />
        </>}
      </div>
      <BusMap
        data={data} stops={stops.data ?? null} county={county} view={view} colorBy={colorBy} show={show} mode={mode} palette={palette}
        llz={llz} onMove={setLlz} focus={focus}
      />
      <Key colorBy={colorBy} palette={palette} stopping={stopping} show={show} />
    </section>

    <section id="busiest">
      <h2>Busiest streets</h2>
      <p className="chart-subtitle">
        Buses an hour at each street&rsquo;s busiest point, {when}{stopping && ', counting only buses that stop'}. Click one to see it on the map.
      </p>
      <table className="streets">
        <thead><tr><th scope="col">Street</th><th scope="col">Buses an hour</th><th scope="col" className="num">One every</th></tr></thead>
        <tbody>
          {(all ? streets : streets.slice(0, STREETS_SHOWN)).map(f => {
            const bph = measure(f.properties, 'bph', view)
            const hw = measure(f.properties, 'hw', view)!
            return (
              <tr key={f.id}>
                <td className="street">
                  <div>
                    <button type="button" onClick={() => visit(f)}>{f.properties.street}</button>
                    <small>{[f.properties.dir, extent(f.properties)].filter(Boolean).join(' · ')}</small>
                  </div>
                </td>
                <td className="bar">
                  <div>
                    <span><i style={{ width: `${100 * bph / most}%`, background: palette.ramp[bucketIndex(hw)] }} /></span>
                    <b>{Math.round(bph)}</b>
                  </div>
                </td>
                <td className="num">{minutes(hw)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {streets.length > STREETS_SHOWN && (
        <button type="button" className="more" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${streets.length} with a bus at least every 15 min`}
        </button>
      )}
    </section>

    <section id="riders">
      <h2>Where people ride</h2>
      <p className="chart-subtitle">
        Weekday riders getting on and off in <b>Jersey City</b>, by street, April 2025. We don&rsquo;t have stop-by-stop counts for the rest of
        the county. Click a street for its busiest stop.
      </p>
      {stops.error && <p role="alert">Couldn&rsquo;t load the ridership data: {stops.error.message}</p>}
      {ridden && (
        <table className="streets">
          <thead><tr><th scope="col">Street</th><th scope="col">Ons and offs a weekday</th></tr></thead>
          <tbody>
            {ridden.slice(0, STREETS_SHOWN).map(s => (
              <tr key={s.street}>
                <td className="street">
                  <div>
                    <button type="button" onClick={() => visitStop(s.busiest)}>{titleCase(s.street)}</button>
                    <small>{s.stops} {s.stops === 1 ? 'stop' : 'stops'}; busiest at {crossStreet(s.busiest.properties.at)}</small>
                  </div>
                </td>
                <td className="bar">
                  <div>
                    <span><i style={{ width: `${100 * s.riders / ridden[0].riders}%`, background: palette.riders }} /></span>
                    <b>{s.riders.toLocaleString()}</b>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>

    <section id="about" className="prose">
      <h2>About these numbers</h2>
      <p>
        They come from NJ TRANSIT&rsquo;s bus schedule (GTFS feed {meta.feed_version}) for {meta.service_day_label}: {meta.bus_trips_in_county.toLocaleString()} trips
        on {meta.routes_in_county} routes that enter the county. The county outline is from the US Census Bureau.
      </p>
      <p>
        <b>&ldquo;A bus every&hellip;&rdquo;</b> is 60 minutes divided by buses per hour, as if they were evenly spaced. They aren&rsquo;t: routes that share
        a street are timed separately, so some arrive together. Click a street for the average wait its schedule really gives.
      </p>
      <p>
        <b>Riders</b> come from a spreadsheet NJ TRANSIT released under New Jersey&rsquo;s public-records law: average daily ons and offs at
        613 Jersey City stops on 24 routes. Someone who rides one bus counts twice, once getting on and once getting off.
      </p>
      <p>
        <b>Riders on board</b> add up each route&rsquo;s ons and offs, stop by stop, in the order its buses ran in April 2025. Where a route passes
        through the city, riders who stay on all the way through weren&rsquo;t counted, so its streets show at least that many. Routes have changed
        since, so some streets with riders have no buses today, and some new routes have no riders yet. <a href={METHOD}>How it&rsquo;s done, and the checks</a>.
      </p>
      <p>
        <b>These are scheduled buses, not buses that ran.</b> Jitneys and other private carriers aren&rsquo;t in NJ TRANSIT&rsquo;s data, so streets they
        serve have more service than shown. Light rail is left out. Outside the county, the map shows only streets used by buses that also enter it.
      </p>
    </section>
  </>
}
