/** Drawing the newest positions (`/api/live`) as they arrive: on the home page, and `/replay` once it catches up. DOM-free. */

/**
 * Seconds behind real time. A position takes up to about 45 to reach a browser: buses report every ~16 seconds, the
 * archive polls every 10, then the edge cache (5) and the page's refresh (10). Drawn any closer, buses would run past
 * their newest report.
 */
export const LAG_S = 60
/** A bus that misses a report stays where it was this long, rather than vanishing */
export const HOLD_S = 60
export const TRAIL_S = 60
/** With no report this recent, the feed has stopped, and the map says so */
export const STALE_S = 180
/**
 * `/replay` goes live when it plays past its newest data, if that's this recent (epoch seconds behind real time): the
 * hour so far is added every five minutes, and a whole hour a few minutes after it ends
 */
export const CATCH_UP_S = 75 * 60

export const nowS = (): number => Date.now() / 1000
/** The moment live drawing shows */
export const liveT = (): number => nowS() - LAG_S
