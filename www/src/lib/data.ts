import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type { FeatureCollection, Point, Polygon } from 'geojson'
import corridorsUrl from '../../../corridors/corridors.geojson?url'
import hudsonUrl from '../../../corridors/hudson.geojson?url'
import stopsUrl from '../../../ridership/stops.geojson?url'
import { BRT_DATA, type Brt } from './brt'
import type { Corridors } from './corridors'
import { decodeTracks } from '../../../workers/lib/tracks'
import type { HealthPayload } from './health'
import { parsePathTrains, PATH_FROM, pathMoment, pathTrainsUrl } from './path'
import { coverage, growing, withSpeeds, type Hour, type TracksIndex } from './replay'
import { jerseyCity, type StopProps } from './ridership'

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return res.json()
}

const forever = { staleTime: Infinity, gcTime: Infinity }

export const useCorridors = () => useQuery({ queryKey: ['corridors'], queryFn: () => getJson<Corridors>(corridorsUrl), ...forever })
export const useCounty = () => useQuery({ queryKey: ['county'], queryFn: () => getJson<FeatureCollection<Polygon>>(hudsonUrl), ...forever })
export const useStops = () => useQuery({ queryKey: ['stops'], queryFn: async () => jerseyCity(await getJson<FeatureCollection<Point, StopProps>>(stopsUrl)), ...forever })
export const useBrt = () => useQuery({ queryKey: ['brt'], queryFn: () => getJson<Brt>(BRT_DATA), ...forever })
export const useHealth = () => useQuery({ queryKey: ['health'], queryFn: () => getJson<HealthPayload>('/api/health'), refetchInterval: 60_000 })

/** What there is to replay (`/api/tracks`), checked every minute, as the hour so far grows every five */
const tracksIndex = { queryKey: ['tracks'], queryFn: () => getJson<TracksIndex>('/api/tracks'), refetchInterval: 60_000 }
/** Average buses on the road, by five minutes, over everything there is to replay */
export const useCoverage = () => useQuery({ ...tracksIndex, select: coverage })
/** Hours still going (`growing`) */
export const useGrowing = () => useQuery({ ...tracksIndex, select: growing })

/** The last five minutes of bus movement (`/api/live`), refreshed as new positions arrive; only while `on` */
export const useLive = (on: boolean) => useQuery({
  queryKey: ['live'],
  queryFn: async (): Promise<Hour> => {
    // Never from the browser's cache: the edge's (5 s) is enough
    const res = await fetch('/api/live', { cache: 'no-store' })
    if (!res.ok) throw new Error(`/api/live: HTTP ${res.status}`)
    return withSpeeds(decodeTracks(new Uint8Array(await res.arrayBuffer())))
  },
  enabled: on,
  refetchInterval: 10_000,
})

/**
 * The hour of bus movement starting at `start` (epoch seconds); for an hour still going, as of `until` (`growing`), each
 * version its own URL, so that no cache holds an older one
 */
export const hourQuery = (start: number, until?: number) => ({
  queryKey: ['tracks', start, until ?? null],
  queryFn: async (): Promise<Hour> => {
    const url = `/api/tracks/${new Date(start * 1000).toISOString().slice(0, 13).replace('T', '/')}${until === undefined ? '' : `?v=${until}`}`
    const res = await fetch(url)
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
    return withSpeeds(decodeTracks(new Uint8Array(await res.arrayBuffer())))
  },
  staleTime: Infinity,
  // A few MB each once decoded
  gcTime: 5 * 60_000,
  // An hour so far's last version shows while its newest loads
  placeholderData: (previous: Hour | undefined, query: { queryKey: readonly unknown[] } | undefined) => query?.queryKey[1] === start ? previous : undefined,
})

/** PATH's trains at `t` (epoch seconds), from pa.hccs.dev, a moment every `PATH_STEP_S`; only while `on` */
export const usePathTrains = (t: number, on: boolean) => {
  const moment = pathMoment(t)
  return useQuery({
    queryKey: ['path-trains', moment],
    queryFn: async () => parsePathTrains(await getJson(pathTrainsUrl(moment))),
    enabled: on && moment >= PATH_FROM,
    // A past moment's trains don't change
    staleTime: Infinity,
    gcTime: 60_000,
    // The last moment's stay up while the next loads
    placeholderData: keepPreviousData,
    retry: 1,
  })
}
