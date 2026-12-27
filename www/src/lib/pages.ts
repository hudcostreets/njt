/** DOM-free (the Worker imports it). */
export type Page = 'map' | 'routes' | 'replay' | 'data' | 'files' | 'health' | 'brt'

/** The site's nav. `brt` (draft lines, for discussion) is left out on purpose: it's reached by its URL only. */
export const PAGES: { page: Page, href: string, label: string, key: string, keywords: string[] }[] = [
  { page: 'map', href: '/', label: 'Map', key: 'm', keywords: ['bus', 'live', 'now', 'positions', 'frequency', 'headway', 'ridership', 'streets', 'home'] },
  { page: 'routes', href: '/routes', label: 'Routes', key: 'l', keywords: ['lines', 'subway', 'route map', 'side by side', 'transit map'] },
  { page: 'replay', href: '/replay', label: 'Replay', key: 'r', keywords: ['animation', 'movement', 'movie', 'positions', 'speed', 'history'] },
  { page: 'data', href: '/data', label: 'Data', key: 'd', keywords: ['catalog', 'ridership', 'sources', 'path', 'rail', 'light rail', 'opra', 'csv'] },
  { page: 'files', href: '/files', label: 'Files', key: 'f', keywords: ['raw', 'download', 'gtfs', 'protobuf', 'archive', 'zip', 'parquet'] },
  { page: 'health', href: '/health', label: 'Health', key: 'h', keywords: ['pipeline', 'status', 'archive', 'coverage', 'alerts'] },
]

export function pageOf(pathname: string): Page {
  return /^\/health\/?$/.test(pathname) ? 'health'
    : /^\/routes\/?$/.test(pathname) ? 'routes'
    : /^\/brt\/?$/.test(pathname) ? 'brt'
    : /^\/replay\/?$/.test(pathname) ? 'replay'
    : /^\/data\/?$/.test(pathname) ? 'data'
    : pathname.startsWith('/files') ? 'files'
    : 'map'
}
