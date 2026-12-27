/**
 * PATH trains, as pa.hccs.dev places them from the Port Authority's arrival predictions (`/api/live/trains`). This
 * site only reads that API; the archive and the placing are path's. DOM-free.
 */

export const PATH_TRAINS = 'https://pa.hccs.dev/api/live/trains'
/** pa archives PATH's predictions from this moment (2026-12-27 17:11 UTC), so `?t=` can answer from then on */
export const PATH_FROM = Date.UTC(2026, 11, 27, 17, 11) / 1000
/** Seconds between the moments asked for: a train moves about 200 m in that time, a few pixels at county zoom */
export const PATH_STEP_S = 15

export interface PathTrain {
  /** e.g. `NWK-WTC` */
  line: string
  /** e.g. `Newark – World Trade Center` */
  name: string
  /** Hex, without `#`: the line's, or two for a line that runs as two at night */
  colors: string[]
  headsign: string
  lon: number
  lat: number
  /** Stopped at, or waiting at a terminal (pa from path b082076; absent before) */
  stationName?: string
  /** Between these two */
  fromName?: string
  toName?: string
}

export interface PathTrains {
  /** The moment, epoch seconds */
  t: number
  trains: PathTrain[]
}

/** `t` rounded down to `PATH_STEP_S`: each moment asked for is past, and the same for everyone */
export const pathMoment = (t: number) => Math.floor(t / PATH_STEP_S) * PATH_STEP_S

export const pathTrainsUrl = (t: number) => `${PATH_TRAINS}?t=${pathMoment(t)}`

function fail(path: string, what: string): never {
  throw new Error(`pa.hccs.dev trains: ${path} ${what}`)
}

const str = (v: unknown, path: string): string => typeof v === 'string' && v ? v : fail(path, 'isn’t a string')
const num = (v: unknown, path: string): number => typeof v === 'number' && isFinite(v) ? v : fail(path, 'isn’t a number')
const optStr = (v: unknown, path: string): string | undefined => v === undefined || v === null ? undefined : str(v, path)

/** The fields this site uses, checked; throws for a response it can't draw */
export function parsePathTrains(json: unknown): PathTrains {
  if (typeof json !== 'object' || json === null) fail('the response', 'isn’t an object')
  const { t, trains } = json as Record<string, unknown>
  if (!Array.isArray(trains)) fail('trains', 'isn’t a list')
  return {
    t: num(t, 't'),
    trains: trains.map((train: Record<string, unknown>, i) => {
      const at = `trains[${i}]`
      const colors = train.colors
      if (!Array.isArray(colors) || !colors.length || !colors.every(c => typeof c === 'string' && /^[0-9a-f]{6}$/i.test(c))) fail(`${at}.colors`, 'aren’t hex colors')
      const names = {
        stationName: optStr(train.stationName, `${at}.stationName`),
        fromName: optStr(train.fromName, `${at}.fromName`),
        toName: optStr(train.toName, `${at}.toName`),
      }
      return {
        line: str(train.line, `${at}.line`),
        name: str(train.name, `${at}.name`),
        colors,
        headsign: str(train.headsign, `${at}.headsign`),
        lon: num(train.lon, `${at}.lon`),
        lat: num(train.lat, `${at}.lat`),
        ...Object.fromEntries(Object.entries(names).filter(([, v]) => v !== undefined)),
      }
    }),
  }
}

/** Where a train is, in words, when pa names its stations: "At Grove Street", "Between Grove Street and Exchange
 *  Place" */
export function trainWhere({ stationName, fromName, toName }: PathTrain): string | null {
  if (stationName) return `At ${stationName}`
  if (fromName && toName) return `Between ${fromName} and ${toName}`
  return null
}

/** The key's rows: each line on the map once, by name */
export function pathLines(trains: readonly PathTrain[]): { line: string, name: string, color: string }[] {
  const lines = new Map(trains.map(({ line, name, colors }) => [line, { line, name, color: `#${colors[0]}` }]))
  return [...lines.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** The train in `trains` on `line` toward `headsign` nearest to where one was (a pinned card follows it across
 *  refreshes, as trains have no ids), unless none is within ~3 km */
export function sameTrain(trains: readonly PathTrain[], { line, headsign, lon, lat }: PathTrain): PathTrain | null {
  const kx = Math.cos(lat * Math.PI / 180)
  let best: PathTrain | null = null
  let bestD = 0.03
  for (const train of trains) {
    if (train.line !== line || train.headsign !== headsign) continue
    const d = Math.hypot((train.lon - lon) * kx, train.lat - lat)
    if (d < bestD) [best, bestD] = [train, d]
  }
  return best
}
