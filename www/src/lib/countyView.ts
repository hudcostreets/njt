import type { LLZ } from 'use-prms'

const { cos, floor, log2, max, min, PI } = Math

/** West, east, south and north edges, in degrees */
type Bounds = readonly [west: number, east: number, south: number, north: number]

/** Hudson County */
const COUNTY: Bounds = [-74.167, -73.984, 40.641, 40.824]
/** Newark to the Hudson, for the replay's buses statewide: Hudson County with Essex and Union's busiest routes, and
 *  only an edge of Manhattan */
const REPLAY: Bounds = [-74.312, -73.978, 40.659, 40.819]

/** `bounds`, as large as fits in a map of about the size `.bus-map` gets (`App.scss`) */
function fitView([west, east, south, north]: Bounds): LLZ {
  const lat = (south + north) / 2
  const phone = innerWidth <= 640
  const width = min(innerWidth, 1200) - (phone ? 24 : 32)
  const height = phone ? innerHeight * .64 : max(380, min(innerHeight * .74, 760))
  // Px per degree of longitude at zoom 0, where the world is 512px wide; latitude is stretched by 1/cos
  const scale = min(width / (east - west), height * cos(lat * PI / 180) / (north - south)) / (512 / 360)
  return { lat, lng: (west + east) / 2, zoom: floor(log2(scale) * 10) / 10 }
}

/** The whole county */
export const countyView = (): LLZ => fitView(COUNTY)

/** The replay's default view */
export const replayView = (): LLZ => fitView(REPLAY)
