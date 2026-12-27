/** Eastern time, whatever the viewer's time zone. Times are epoch seconds; days are `YYYY-MM-DD`. DOM-free. */
const { floor } = Math

const PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
})

/** Eastern wall-clock time, as if it were UTC */
function wall(t: number): number {
  const p = Object.fromEntries(PARTS.formatToParts(t * 1000).map(({ type, value }) => [type, value]))
  return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`) / 1000
}

/** Inverse of `wall` */
function unwall(w: number): number {
  const guess = w - (wall(w) - w)
  // Again, in case the clocks changed between `w` and `guess`
  return w - (wall(guess) - guess)
}

export const etDay = (t: number): string => new Date(wall(floor(t)) * 1000).toISOString().slice(0, 10)

/** Midnight at the start of `day` */
export const dayStart = (day: string): number => unwall(Date.parse(`${day}T00:00:00Z`) / 1000)

/** `day`'s length varies by an hour when the clocks change */
export const dayEnd = (day: string): number => unwall(Date.parse(`${day}T00:00:00Z`) / 1000 + 86400)

/** For URLs: `261220T0830` */
export function encodeEt(t: number): string {
  return new Date(wall(floor(t)) * 1000).toISOString().slice(2, 16).replace(/[-:]/g, '')
}

export function decodeEt(s: string): number | null {
  const m = s.match(/^(\d{2})(\d{2})(\d{2})T(\d{2})(\d{2})$/)
  const w = m ? Date.parse(`20${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00Z`) : NaN
  return isNaN(w) ? null : unwall(w / 1000)
}

const format = (options: Intl.DateTimeFormatOptions) => {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', ...options })
  return (t: number): string => f.format(t * 1000)
}
/** `8:30 AM` */
export const clock = format({ hour: 'numeric', minute: '2-digit' })
/** `8:30:05 AM` */
export const clockSeconds = format({ hour: 'numeric', minute: '2-digit', second: '2-digit' })
/** `Sunday, December 20, 2026` */
export const longDay = format({ weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
/** `Sun, Dec 20` */
export const shortDay = format({ weekday: 'short', month: 'short', day: 'numeric' })
/** `8 AM` */
export const hourLabel = format({ hour: 'numeric' })
