import { useEffect, useMemo, useRef, useState } from 'react'
import type { Layout, PlotData } from 'plotly.js'
import { Plot, useBreakpoints, useContainerWidth, useTheme } from 'pltly/react'
import { themedLayout } from 'pltly/plotly'
import { SDTooltipRenderer } from '../components/Tooltip'
import { useHealth } from '../lib/data'
import { captured, FEEDS, fmtBytes, fmtShare, hoursOf, type HealthPayload, type HourSummary } from '../lib/health'
import { useMode } from '../lib/useMode'

const { max, round } = Math

const TZ = 'America/New_York'
const DAYS_SHOWN = 14
const SOURCES: Record<string, string> = {
  'bus-g2': 'Bus, matching the live feeds',
  'bus-public': 'Bus, public download',
  'rail-public': 'Rail, public download',
  nyww: 'NY Waterway ferries',
  nycferry: 'NYC Ferry',
}

const fmt = (options: Intl.DateTimeFormatOptions) => {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: TZ, ...options })
  return (ms: number) => f.format(ms)
}
const dayKey = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: TZ })
const hourOf = fmt({ hour: 'numeric', hourCycle: 'h23' })
const fmtDay = fmt({ weekday: 'short', month: 'short', day: 'numeric' })
const fmtTime = fmt({ month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const fmtHour = (h: number) => `${(h + 11) % 12 + 1}${h < 12 ? 'a' : 'p'}`

function ago(seconds: number): string {
  if (seconds < 90) return `${max(0, round(seconds))} seconds ago`
  if (seconds < 5400) return `${max(2, round(seconds / 60))} minutes ago`
  if (seconds < 172800) return `${round(seconds / 3600)} hours ago`
  return `${round(seconds / 86400)} days ago`
}

function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now() / 1000)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() / 1000), everyMs)
    return () => clearInterval(timer)
  }, [everyMs])
  return now
}

/** `computed_at` older than this: the monitor itself has stopped (it runs every 5 min) */
const MONITOR_STALE_S = 15 * 60

function Now({ data }: { data: HealthPayload }) {
  const now = useNow(5000)
  const { health, firing } = data
  if (!health) return <p role="status">The monitor hasn&rsquo;t written a health check yet.</p>
  const stale = now - health.computed_at > MONITOR_STALE_S
  const state = stale ? 'unknown' : firing.length ? 'bad' : 'good'
  const headline = { unknown: 'The monitor has stopped reporting', bad: 'Something needs attention', good: 'Archiving normally' }[state]
  return <>
    <p className={`status ${state}`}>
      <span aria-hidden>{{ unknown: '?', bad: '!', good: '✓' }[state]}</span>
      <b>{headline}</b>
      <small>Last checked {ago(now - health.computed_at)}{firing.length > 0 && <>; alerting: {firing.join(', ')}</>}</small>
    </p>
    <div className="feeds">
      {FEEDS.map(({ id, label, every }) => {
        const f = health.feeds[id]
        const at = data.fetched[id] ?? f.ok_at
        return (
          <div key={id}>
            <h3>{label}</h3>
            <p>{at === null ? <b>No data yet</b> : <>Last fetched <b>{ago(now - at)}</b></>}, {every}</p>
            <p className="muted">
              {f.errors ? `${f.errors} of the last ${f.samples} requests failed${f.last_error ? `: ${f.last_error}` : ''}` : `None of the last ${f.samples} requests failed`}
            </p>
          </div>
        )
      })}
    </div>
  </>
}

const LEVELS = [
  { min: 1, label: 'None missed', level: 4 },
  { min: .95, label: 'Up to 5%', level: 3 },
  { min: .5, label: 'Up to half', level: 2 },
  { min: 0, label: 'More than half', level: 1 },
]
const levelOf = (share: number) => LEVELS.find(l => share >= l.min)!.level

function Coverage({ data }: { data: HealthPayload }) {
  const [hover, setHover] = useState<{ title: string, anchor: HTMLElement } | null>(null)
  const { days, share } = useMemo(() => {
    const days = new Map<string, { start: number, hours: Map<number, { start: number, hour: HourSummary }> }>()
    const all = hoursOf(data.history)
    for (const h of all) {
      const day = dayKey(h.start)
      if (!days.has(day)) days.set(day, { start: h.start, hours: new Map() })
      days.get(day)!.hours.set(Number(hourOf(h.start)), h)
    }
    return { days: [...days.values()].reverse().slice(0, DAYS_SHOWN), share: captured(all.map(h => h.hour)) }
  }, [data])
  if (share === null) return <p role="status">The first hour&rsquo;s summary arrives at four minutes past the hour.</p>
  return <>
    <p className="chart-subtitle">{fmtShare(share)} of minutes captured over the days shown. Times are Eastern.</p>
    <div className="coverage" onMouseLeave={() => setHover(null)}>
      <span />
      {Array.from({ length: 24 }, (_, h) => <span key={h} className="hour">{h % 3 ? '' : fmtHour(h)}</span>)}
      {days.map(({ start, hours }) => [
        <span key={`d${start}`} className="day">{fmtDay(start)}</span>,
        ...Array.from({ length: 24 }, (_, h) => {
          const cell = hours.get(h)
          if (!cell) return <span key={`${start}-${h}`} className="cell" />
          const { hour } = cell
          const errors = FEEDS.reduce((sum, f) => sum + hour.feeds[f.id].errors, 0)
          const bytes = FEEDS.reduce((sum, f) => sum + hour.feeds[f.id].bytes, 0)
          const title = `${fmtTime(cell.start)}: ${hour.ticks} of ${hour.expected} minutes captured, ${errors} failed ${errors === 1 ? 'request' : 'requests'}, ${fmtBytes(bytes)} saved`
          return (
            <span
              key={`${start}-${h}`} className={`cell l${levelOf(hour.ticks / hour.expected)}`}
              role="img" aria-label={title} tabIndex={0}
              onMouseEnter={e => setHover({ title, anchor: e.currentTarget })}
              onFocus={e => setHover({ title, anchor: e.currentTarget })}
              onBlur={() => setHover(null)}
            />
          )
        }),
      ])}
    </div>
    <ul className="coverage-key" aria-label="Minutes missed in the hour">
      {LEVELS.map(l => <li key={l.level}><span className={`cell l${l.level}`} />{l.label}</li>)}
      <li><span className="cell" />No summary</li>
    </ul>
    {hover && <SDTooltipRenderer title={hover.title} anchor={hover.anchor} />}
  </>
}

/** Past this many hours, the chart totals by day */
const HOURLY_MAX = 72

function Volume({ data }: { data: HealthPayload }) {
  const { ref, width } = useContainerWidth()
  const { narrow } = useBreakpoints(width)
  const { theme } = useTheme()
  const { palette } = useMode()
  const plotRef = useRef<HTMLDivElement>(null)
  const hours = useMemo(() => hoursOf(data.history), [data])
  const daily = hours.length > HOURLY_MAX
  const traces = useMemo((): Partial<PlotData>[] => FEEDS.map(({ id, label }) => {
    const totals = new Map<string, number>()
    for (const { start, hour } of hours) {
      const x = daily ? dayKey(start) : `${dayKey(start)} ${hourOf(start).padStart(2, '0')}:00`
      totals.set(x, (totals.get(x) ?? 0) + hour.feeds[id].bytes / (daily ? 1e9 : 1e6))
    }
    return {
      type: 'bar', name: label, x: [...totals.keys()], y: [...totals.values()],
      marker: { color: palette.feeds[id], line: { color: palette.surface, width: 1 } },
      hovertemplate: daily ? '%{y:.2f} GB' : '%{y:,.1f} MB',
    }
  }), [hours, daily, palette])
  if (!hours.length) return <p role="status">Nothing summarized yet.</p>
  const layout: Partial<Layout> = {
    ...themedLayout(theme),
    title: { text: '' },
    barmode: 'stack',
    bargap: .25,
    hovermode: 'x unified',
    hoverlabel: { bgcolor: theme.annBg, bordercolor: theme.grid, font: { color: theme.font, size: 12 } },
    xaxis: { type: 'date', gridcolor: theme.grid, fixedrange: true },
    yaxis: { title: { text: narrow ? '' : daily ? 'GB' : 'MB', font: { size: 12 } }, gridcolor: theme.grid, fixedrange: true, rangemode: 'tozero' },
    legend: { orientation: 'h', x: .5, xanchor: 'center', y: -.15, yanchor: 'top' },
    margin: { t: 10, r: 10, l: narrow ? 42 : 60, b: 60 },
  }
  const total = hours.reduce((sum, { hour }) => sum + FEEDS.reduce((s, f) => s + hour.feeds[f.id].bytes, 0), 0)
  return (
    <div ref={ref}>
      <p className="chart-subtitle">{daily ? 'Gigabytes per day' : 'Megabytes per hour'}, uncompressed: {fmtBytes(total)} over the days shown</p>
      <div ref={plotRef}><Plot data={traces} layout={layout} style={{ height: narrow ? 300 : 360 }} /></div>
    </div>
  )
}

function Schedules({ data }: { data: HealthPayload }) {
  const now = useNow(30_000)
  return <>
    <p className="chart-subtitle">Every version NJ TRANSIT has posted since the archive began. Checked hourly.</p>
    <div className="scroll">
      <table className="schedules">
        <thead><tr><th scope="col">Schedule</th><th scope="col">Version</th><th scope="col">Saved</th><th scope="col" className="num">Size</th></tr></thead>
        <tbody>
          {[...data.schedules].sort((a, b) => b.stored_at - a.stored_at).map(s => (
            <tr key={s.key}>
              <td>{SOURCES[s.source] ?? s.source}</td>
              <td><a href={`/files/${s.key}`}>{s.version}</a></td>
              <td>{fmtTime(s.stored_at * 1000)}</td>
              <td className="num">{fmtBytes(s.bytes)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    {data.health && (
      <p className="muted">
        {Object.entries(data.health.static).map(([id, s]) => `${SOURCES[id] ?? id}: ${s.error ? `failed (${s.error})` : s.checked_at === null ? 'not checked yet' : `checked ${ago(now - s.checked_at)}`}`).join(' · ')}
      </p>
    )}
  </>
}

export default function HealthPage() {
  const { data, error } = useHealth()
  if (!data) {
    return error
      ? <p role="alert">Couldn&rsquo;t load the health data: {error.message}</p>
      : <p className="loading" role="status">Loading…</p>
  }
  return <>
    <section id="now"><h1>Archive health</h1><Now data={data} /></section>
    <section id="coverage"><h2>Minutes captured, hour by hour</h2><Coverage data={data} /></section>
    <section id="volume"><h2>Data saved</h2><Volume data={data} /></section>
    <section id="schedules"><h2>Schedule files</h2><Schedules data={data} /></section>
  </>
}
