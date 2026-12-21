import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { codeParam, llzParam, stringParam, useUrlState } from 'use-prms'
import { useActions } from 'use-kbd'
import { jumpToSection } from 'use-prms/sections'
import { BrtMap, type Under } from '../components/BrtMap'
import { Segmented } from '../components/Segmented'
import {
  lineColor, lines, miles, thousands, typicalRange, type Brt, type BrtMeta, type Line, type LineProps,
} from '../lib/brt'
import { BUCKETS, hours, type Period } from '../lib/corridors'
import { countyView } from '../lib/countyView'
import { useBrt, useCorridors, useCounty, useStops } from '../lib/data'
import type { Mode, Palette } from '../lib/palette'
import { useMode } from '../lib/useMode'

const underParam = codeParam<Under>('both', [['buses', 'b'], ['riders', 'r'], ['both', 'br'], ['none', 'n']])
const lineParam = stringParam()
const viewParam = llzParam({ default: countyView() })

const GITHUB = 'https://github.com/hudcostreets/njt/blob/main/brt'
const PROFILE_MAX = 20

/** "North Bergen (Bergenline Ave)" → "North Bergen" */
const place = (end: string): string => end.replace(/\s*\(.*\)$/, '')

/** "the 10, 119 and 88" */
function routeList(routes: string[]): string {
  const r = routes.map(String)
  return r.length < 2 ? `the ${r[0]}` : `the ${r.slice(0, -1).join(', ')} and ${r.at(-1)}`
}

/** Midday stopping buses an hour along the line, both directions averaged, by quarter mile */
function Profile({ line, color, stepM }: { line: LineProps, color: string, stepM: number }) {
  const [at, setAt] = useState<number | null>(null)
  const values = line.profile.map(({ fwd, back }) => fwd === null ? back : back === null ? fwd : (fwd + back) / 2)
  const w = 300, h = 46, bw = w / values.length
  const y = (v: number) => h - Math.min(v, PROFILE_MAX) / PROFILE_MAX * (h - 4)
  const p = at === null ? null : line.profile[at]
  const fmt = (v: number | null) => v === null ? '–' : String(Math.round(v))
  return (
    <figure className="profile">
      <svg
        viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img"
        aria-label={`Midday buses an hour along the ${line.name} line, from ${line.from} to ${line.to}`}
        onMouseMove={e => {
          const box = e.currentTarget.getBoundingClientRect()
          setAt(Math.max(0, Math.min(values.length - 1, Math.floor((e.clientX - box.left) / box.width * values.length))))
        }}
        onMouseLeave={() => setAt(null)}
      >
        <line x1={0} x2={w} y1={y(10)} y2={y(10)} className="grid" />
        {values.map((v, i) => v === null ? null : (
          <rect key={i} x={i * bw + .4} width={Math.max(bw - .8, .6)} y={y(v)} height={h - y(v)} fill={color} opacity={at === null || at === i ? 1 : .45} />
        ))}
      </svg>
      <figcaption>
        {p
          ? <>At {miles(at! * stepM)}: <b>{fmt(values[at!])}</b> buses an hour midday ({fmt(p.fwd)} toward {line.to}, {fmt(p.back)} back)</>
          : <>Midday, both ways averaged, by quarter mile from {place(line.from)} (left) to {place(line.to)}. Dashed line: 10 an hour.</>}
      </figcaption>
    </figure>
  )
}

function LineCard({ line, meta, mode, selected, onSelect, cardRef }: {
  line: Line
  meta: BrtMeta
  mode: Mode
  selected: boolean
  onSelect: (id: string) => void
  cardRef: (el: HTMLElement | null) => void
}) {
  const p = line.properties
  const color = lineColor(p.color, mode)
  const md = typicalRange(p.service, 'md')
  const avg = (dir: 'fwd' | 'back', period: Period) => { const d = p.service[dir]; return d ? String(Math.round(d[period].avg)) : '–' }
  const spacing = p.length_m / Math.max(1, p.stations - 1)
  const main = new Set(p.main_routes)
  return (
    // The whole card selects its line; the title is its button, for the keyboard (a click on it bubbles up here)
    <article
      ref={cardRef} className={selected ? 'brt-card on' : 'brt-card'} style={{ '--line': color } as React.CSSProperties}
      onClick={() => { if (!window.getSelection()?.toString()) onSelect(p.id) }}
    >
      <header>
        <i className="swatch" aria-hidden />
        <h3><button type="button" aria-pressed={selected} aria-label={`Show the ${p.name} line`}>{p.name}</button></h3>
      </header>
      <p className="ends">{p.from} → {p.to}</p>
      <p className="why">{p.why}</p>
      <dl>
        <dt>Length</dt>
        <dd>{miles(p.length_m)}, {p.stations} stations, about every {miles(spacing)}</dd>
        <dt>Streets</dt>
        <dd>{p.streets.join(' › ')}</dd>
        <dt>Buses today <small>(stopping, an hour, scheduled for {meta.service_day_label.replace(/^\w+, /, '')})</small></dt>
        <dd>
          <table className="dirs">
            <thead><tr><th /><th className="num">To {place(p.to)}</th><th className="num">To {place(p.from)}</th></tr></thead>
            <tbody>
              {(['md', 'am'] as const).map(period => (
                <tr key={period}><th>{period === 'md' ? 'Midday' : 'AM peak'}</th><td className="num">{avg('fwd', period)}</td><td className="num">{avg('back', period)}</td></tr>
              ))}
            </tbody>
          </table>
          {md && <>Midday, mostly {md} along it, each way; the bars below show where.</>}
        </dd>
        <dt>Riders <small>(Jersey City stops only, April 2025 weekday)</small></dt>
        <dd>
          {p.riders.stops
            ? <>{thousands(p.riders.wk)} on and off {routeList(p.main_routes)} at {p.riders.stops} stops, over {miles(p.riders.jc_m)} of it</>
            : <>No stop counts: none of it is in Jersey City</>}
        </dd>
        <dt>Routes along it <small>(share of its length)</small></dt>
        <dd className="routes">
          {p.routes.map(r => (
            <span key={r.route} className={main.has(r.route) ? 'route main' : 'route'} title={undefined}>
              <b>{r.route}</b> {Math.round(r.share * 100)}%
            </span>
          ))}
        </dd>
      </dl>
      <Profile line={p} color={color} stepM={meta.profile_step_m} />
    </article>
  )
}

function Key({ palette, mode, under }: { palette: Palette, mode: Mode, under: Under }) {
  return (
    <div className="map-key">
      <ul>
        <li><svg width="34" height="12" aria-hidden><line x1="2" x2="32" y1="6" y2="6" stroke={lineColor('blue', mode)} strokeWidth="5" strokeLinecap="round" /><circle cx="17" cy="6" r="3.5" fill={palette.surface} stroke={lineColor('blue', mode)} strokeWidth="2" /></svg>Draft line and station</li>
        {(under === 'buses' || under === 'both') && <li>
          <svg width="96" height="10" aria-hidden>{BUCKETS.map((b, i) => <line key={b.label} x1={i * 19 + 1} x2={i * 19 + 18} y1="5" y2="5" stroke={palette.ramp[i]} strokeWidth={b.width * .7} opacity=".7" />)}</svg>
          Buses stopping today, midday: every 5 min or better … over 30
        </li>}
        {(under === 'riders' || under === 'both') && <li><span className="dot" />Riders by stop, Jersey City only</li>}
      </ul>
    </div>
  )
}

export default function BrtPage() {
  const brt = useBrt()
  const corridors = useCorridors()
  const county = useCounty()
  const stops = useStops()
  useEffect(() => {
    document.title = 'DRAFT: BRT lines for discussion — NJT data'
  }, [])
  const error = brt.error ?? corridors.error ?? county.error ?? stops.error
  if (error) return <p role="alert">Couldn&rsquo;t load the page&rsquo;s data: {error.message}</p>
  if (!brt.data || !corridors.data || !county.data || !stops.data) return <p className="loading" role="status">Loading the draft…</p>
  return <Loaded brt={brt.data} data={{ brt: brt.data, corridors: corridors.data, stops: stops.data, county: county.data }} />
}

function Loaded({ brt, data }: { brt: Brt, data: Parameters<typeof BrtMap>[0]['data'] }) {
  const { mode, palette } = useMode()
  const meta = brt.metadata
  const all = useMemo(() => lines(brt), [brt])
  const [under, setUnder] = useUrlState('u', underParam)
  const [picked, setPicked] = useUrlState('b', lineParam)
  const [llz, setLlz] = useUrlState('ll', viewParam, { debounce: 300 })
  const selected = all.some(l => l.properties.id === picked) ? picked! : null
  // A link to one line, without a view of its own, opens on that line
  const [fit, setFit] = useState<{ id: string } | null>(() => selected && !new URLSearchParams(location.search).has('ll') ? { id: selected } : null)
  const cards = useRef(new Map<string, HTMLElement>())
  const mapData = useMemo(() => data, [data.brt, data.corridors, data.stops, data.county]) // eslint-disable-line react-hooks/exhaustive-deps

  // From a card: fly to the line. From the map: show its card.
  const pickFromCard = useCallback((id: string) => {
    setPicked(id)
    setFit({ id })
  }, [setPicked])
  const pickFromMap = useCallback((id: string) => {
    setPicked(id)
    cards.current.get(id)?.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }, [setPicked])

  useActions({
    ...Object.fromEntries(all.map((l, i) => [`brt:${l.properties.id}`, {
      label: `Show the ${l.properties.name} line`,
      group: 'Draft lines',
      keywords: ['brt', 'line', ...l.properties.streets],
      defaultBindings: [String(i + 1)],
      handler: () => { jumpToSection('lines'); pickFromCard(l.properties.id) },
    }])),
    'brt:all': { label: 'Show all draft lines', group: 'Draft lines', defaultBindings: ['0'], handler: () => setPicked(undefined) },
  })

  const md = meta.periods.md
  return <>
    <section id="lines">
      <p className="draft-banner" role="note">
        <b>DRAFT</b> For discussion among Hudson County Complete Streets volunteers. Not a proposal, and not reviewed by NJ TRANSIT or anyone else.
      </p>
      <h1>Draft BRT lines</h1>
      <p className="chart-subtitle">
        {all.length} candidate bus rapid transit lines for Hudson County, drawn over today&rsquo;s NJ TRANSIT service and Jersey City&rsquo;s riders. Each follows an existing route&rsquo;s streets. Click a line or its card to pick it out.
      </p>
      <div className="map-controls">
        <Segmented
          name="under" legend="Underneath" value={under} onChange={setUnder}
          options={[{ value: 'buses', label: 'Buses today' }, { value: 'riders', label: 'Riders' }, { value: 'both', label: 'Both' }, { value: 'none', label: 'Neither' }]}
        />
      </div>
      <div className="brt-layout">
        <BrtMap
          data={mapData} mode={mode} palette={palette} under={under} selected={selected} onSelect={pickFromMap}
          llz={llz} onMove={setLlz} fit={fit}
        />
        <div className="brt-cards">
          {selected && <button type="button" className="more show-all" onClick={() => setPicked(undefined)}>Show all lines</button>}
          {all.map(l => (
            <LineCard
              key={l.properties.id} line={l} meta={meta} mode={mode} selected={selected === l.properties.id} onSelect={pickFromCard}
              cardRef={el => { if (el) cards.current.set(l.properties.id, el); else cards.current.delete(l.properties.id) }}
            />
          ))}
        </div>
      </div>
      <Key palette={palette} mode={mode} under={under} />
    </section>

    <section id="also">
      <h2>Streets looked at, not drawn</h2>
      <p className="chart-subtitle">Midday stopping buses an hour, averaged over each street&rsquo;s length in the county, both directions; riders are Jersey City stops only, April 2025 weekday ons and offs.</p>
      <div className="scroll">
        <table className="streets also">
          <thead><tr><th>Street</th><th className="num">Buses an hour, midday</th><th className="num">Busiest stretch</th><th className="num">Jersey City riders</th><th>Why not drawn</th></tr></thead>
          <tbody>
            {meta.also.map(a => (
              <tr key={a.street}>
                <td>{a.street}</td>
                <td className="num">{a.md_bph.toFixed(1)}</td>
                <td className="num">{a.md_bph_max.toFixed(1)}</td>
                <td className="num">{a.jc_riders_wk === null ? '–' : a.jc_riders_wk.toLocaleString()}</td>
                <td>{a.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>

    <section id="about-brt" className="prose">
      <h2>About this draft</h2>
      <p>
        These lines are a starting point for talking about where faster, more frequent buses could run, picked from this site&rsquo;s own data. Nothing here has been studied for street space, costs or operations, and no one has endorsed it.
      </p>
      <p>
        <b>Lines</b> follow the streets of an existing route&rsquo;s busiest pattern, from NJ TRANSIT&rsquo;s schedule ({meta.feed_version}); the Kennedy Blvd line joins two. Each is drawn along one direction&rsquo;s path, so where buses use different streets each way (one-way pairs), only one is shown. They&rsquo;re defined in <a href={`${GITHUB}/lines.yml`}><code>brt/lines.yml</code></a>, which is short and easy to edit, and built by <a href={`${GITHUB}/brt.py`}><code>brt/brt.py</code></a>.
      </p>
      <p>
        <b>Stations</b> are about every {meta.spacing_mi[0]}–{meta.spacing_mi[1]} mi, at the stop with the most riders in each stretch where riders are counted (Jersey City), and elsewhere at the stop the most buses use, so transfer points win.
      </p>
      <p>
        <b>Buses today</b> are scheduled buses that stop on the street, on {meta.service_day_label}: midday is {hours(md)}, an average over those hours, NJ TRANSIT only (no private jitneys). &ldquo;Mostly&rdquo; is the range covering 80% of the line&rsquo;s length, leaving out stretches where buses don&rsquo;t stop, like the viaduct from Hoboken up to the Heights.
      </p>
      <p>
        <b>Riders</b> are average weekday ons plus offs at Jersey City stops within {meta.near_m} m of a line, from NJ TRANSIT&rsquo;s April 2025 stop counts, counting only the routes that run at least {Math.round(meta.main_share * 100)}% of the line, so that a hub like Journal Square isn&rsquo;t counted in full for every line through it. Other towns have no stop counts. The rationale on each card also uses NJ TRANSIT&rsquo;s 2023 route totals.
      </p>
    </section>
  </>
}

