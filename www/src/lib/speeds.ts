/** Speed bins, shared by the replay's moving buses and the frequency map's average speeds. DOM-free. */

/** Slowest first; mph. Colors are `palette.speeds`. */
export const SPEEDS = [
  { max: 6, label: 'Under 6 mph' },
  { max: 12, label: '6 to 12' },
  { max: 25, label: '12 to 25' },
  { max: Infinity, label: 'Over 25' },
] as const

export const speedBin = (mph: number): number => SPEEDS.findIndex(s => mph < s.max)
