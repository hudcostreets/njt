/** `/api/health`'s payload: what the `njt-monitor` Worker keeps in R2 (`../../../workers/monitor/{health,history}.ts`),
 *  gathered by `worker/index.ts`. DOM-free. Times are epoch seconds. */
export type Feed = 'vehicles' | 'trips' | 'alerts'
export const FEEDS: readonly { id: Feed, label: string, every: string }[] = [
  { id: 'vehicles', label: 'Bus positions', every: 'checked every 10 seconds' },
  { id: 'trips', label: 'Trip updates', every: 'checked every minute' },
  { id: 'alerts', label: 'Service alerts', every: 'checked every minute' },
]

export interface FeedHealth {
  header_ts: number | null
  ok_at: number | null
  samples: number
  written: number
  errors: number
  last_error: string | null
}

export interface StaticState {
  version: string | null
  key: string | null
  bytes: number | null
  checked_at: number | null
  stored_at: number | null
  error: string | null
}

export interface Health {
  computed_at: number
  poller: { started_at: number | null, last_tick: number | null, window_min: number, skipped: number, died: number }
  feeds: Record<Feed, FeedHealth>
  static: Record<string, StaticState>
}

export interface HourSummary {
  expected: number
  ticks: number
  skipped: number
  died: number
  feeds: Record<Feed, { samples: number, written: number, errors: number, bytes: number }>
}

export interface DayHistory { date: string, hours: Record<string, HourSummary> }

export interface HealthPayload {
  health: Health | null
  /** When each feed was last fetched, from the newest minute's record (`health` is up to 5 minutes older) */
  fetched: Partial<Record<Feed, number>>
  /** Ids of the alerts now firing in Slack */
  firing: string[]
  /** Oldest first */
  history: DayHistory[]
  schedules: { source: string, version: string, key: string, bytes: number, stored_at: number }[]
}

/** `history`'s hours in order, each with its start (epoch ms) */
export function hoursOf(history: readonly DayHistory[]): { start: number, hour: HourSummary }[] {
  return history
    .flatMap(({ date, hours }) => Object.entries(hours).map(([h, hour]) => ({ start: Date.parse(`${date}T${h}:00:00Z`), hour })))
    .sort((a, b) => a.start - b.start)
}

/** Share of the minutes in `hours` with a complete record, 0-1; null without any */
export function captured(hours: readonly HourSummary[]): number | null {
  const expected = hours.reduce((sum, h) => sum + h.expected, 0)
  return expected ? hours.reduce((sum, h) => sum + h.ticks, 0) / expected : null
}

/** "99.9%", never rounding a gap up to "100%" */
export function fmtShare(share: number): string {
  if (share === 1) return '100%'
  return `${Math.min(99.9, Math.round(share * 1000) / 10)}%`
}

export function fmtBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)} GB`
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`
  return `${Math.round(n / 1e3)} KB`
}
