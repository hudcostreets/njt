import type { Period, PeriodMeta } from '../src/lib/corridors'

/** The map panel on a 1200×630 card */
export const MAP_W = 560
export const MAP_H = 630

/** `worker/og-data.json` (`scripts/og-data.ts`). Views are keyed `{period}[_s]`, `_s` counting only buses that stop. */
export interface OgData {
  feedVersion: string
  periods: Record<Period, PeriodMeta>
  county: string
  segments: { d: string, hw: Record<string, number | null> }[]
  streets: Record<string, { street: string, dir: string, hw: number, bph: number }[]>
}
