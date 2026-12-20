import type { LLZ } from 'use-prms'

const { cos, floor, log2, max, min, PI } = Math

/** The whole county, in a map of about the size `.bus-map` gets (`App.scss`) */
export function countyView(): LLZ {
  const [west, east, south, north] = [-74.167, -73.984, 40.641, 40.824]
  const lat = (south + north) / 2
  const phone = innerWidth <= 640
  const width = min(innerWidth, 1200) - (phone ? 24 : 32)
  const height = phone ? innerHeight * .64 : max(380, min(innerHeight * .74, 760))
  // Px per degree of longitude at zoom 0, where the world is 512px wide; latitude is stretched by 1/cos
  const scale = min(width / (east - west), height * cos(lat * PI / 180) / (north - south)) / (512 / 360)
  return { lat, lng: (west + east) / 2, zoom: floor(log2(scale) * 10) / 10 }
}
