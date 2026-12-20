import { useEffect, useMemo, useState } from 'react'
import GtfsRealtimeBindings from 'gtfs-realtime-bindings'
import type { ViewerProps } from '@rdub/file-tree/react'

const { FeedMessage, VehiclePosition, Alert } = GtfsRealtimeBindings.transit_realtime
const ROWS = 200

type Cell = string | number | null
interface Table { columns: string[], rows: Cell[][] }

const time = (t: unknown): string | null => {
  const s = Number(t)
  return s ? new Date(s * 1000).toLocaleTimeString('en-US', { timeZone: 'America/New_York' }) : null
}
const text = (t: { translation?: { text?: string | null }[] | null } | null | undefined) => t?.translation?.[0]?.text ?? null

/** One row per bus, per predicted stop, or per alert, depending on which feed this is */
function toTable(message: InstanceType<typeof FeedMessage>): Table {
  const { entity } = message
  if (entity.some(e => e.vehicle)) return {
    columns: ['Route', 'Trip', 'Bus', 'Latitude', 'Longitude', 'Bearing', 'Stop', 'Crowding', 'Reported (ET)'],
    rows: entity.flatMap(({ vehicle: v }) => v ? [[
      v.trip?.routeId ?? null, v.trip?.tripId ?? null, v.vehicle?.id ?? null,
      v.position?.latitude.toFixed(5) ?? null, v.position?.longitude.toFixed(5) ?? null, v.position?.bearing ?? null,
      v.stopId || null,
      Object.hasOwn(v, 'occupancyStatus') ? VehiclePosition.OccupancyStatus[v.occupancyStatus!]?.replaceAll('_', ' ').toLowerCase() ?? null : null,
      time(v.timestamp),
    ]] : []),
  }
  if (entity.some(e => e.tripUpdate)) return {
    columns: ['Route', 'Trip', 'Stop', 'Sequence', 'Arrives (ET)', 'Departs (ET)', 'Delay (s)'],
    rows: entity.flatMap(({ tripUpdate: t }) => (t?.stopTimeUpdate ?? []).map(s => [
      t!.trip.routeId ?? null, t!.trip.tripId ?? null, s.stopId ?? null, s.stopSequence ?? null,
      time(s.arrival?.time), time(s.departure?.time), s.arrival?.delay ?? s.departure?.delay ?? null,
    ])),
  }
  return {
    columns: ['Routes', 'Headline', 'Details', 'Effect'],
    rows: entity.flatMap(({ alert: a }) => a ? [[
      [...new Set((a.informedEntity ?? []).map(i => i.routeId).filter(Boolean))].join(', ') || null,
      text(a.headerText), text(a.descriptionText),
      a.effect ? Alert.Effect[a.effect].replaceAll('_', ' ').toLowerCase() : null,
    ]] : []),
  }
}

/** A saved GTFS-realtime response, as a table */
export default function GtfsRtViewer({ store, path }: ViewerProps) {
  const [loaded, setLoaded] = useState<{ path: string, message?: InstanceType<typeof FeedMessage>, error?: string } | null>(null)
  const [q, setQ] = useState('')
  const [shown, setShown] = useState(ROWS)
  useEffect(() => {
    let live = true
    store.get(path)
      .then(({ bytes }) => { if (live) setLoaded({ path, message: FeedMessage.decode(bytes) }) })
      .catch((e: Error) => { if (live) setLoaded({ path, error: e.message }) })
    return () => { live = false }
  }, [store, path])
  const current = loaded?.path === path ? loaded : null
  const table = useMemo(() => current?.message && toTable(current.message), [current])
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase()
    if (!table || !needle) return table?.rows ?? []
    return table.rows.filter(r => r.some(c => c !== null && String(c).toLowerCase().includes(needle)))
  }, [table, q])

  if (current?.error) return <p role="alert">Couldn&rsquo;t read this file: {current.error}</p>
  if (!current?.message || !table) return <p role="status">Loading…</p>
  return (
    <div className="gtfs-rt">
      <p>
        NJ TRANSIT&rsquo;s timestamp: {new Date(Number(current.message.header.timestamp) * 1000).toLocaleString('en-US', { timeZone: 'America/New_York' })} ET
        {' · '}{current.message.entity.length.toLocaleString()} {current.message.entity.length === 1 ? 'entry' : 'entries'}
        {' · '}{rows.length.toLocaleString()} {rows.length === 1 ? 'row' : 'rows'}
      </p>
      <input type="search" value={q} onChange={e => { setQ(e.target.value); setShown(ROWS) }} placeholder="Filter, e.g. a route number" aria-label="Filter rows" />
      <div className="scroll">
        <table>
          <thead><tr>{table.columns.map(c => <th key={c} scope="col">{c}</th>)}</tr></thead>
          <tbody>{rows.slice(0, shown).map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c ?? '–'}</td>)}</tr>)}</tbody>
        </table>
      </div>
      {rows.length > shown && <button type="button" className="more" onClick={() => setShown(shown + 1000)}>Show more ({(rows.length - shown).toLocaleString()} left)</button>}
    </div>
  )
}
