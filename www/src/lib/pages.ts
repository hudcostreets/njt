/** DOM-free (the Worker imports it). */
export type Page = 'map' | 'routes' | 'replay' | 'files' | 'health'

export const PAGES: { page: Page, href: string, label: string, key: string, keywords: string[] }[] = [
  { page: 'map', href: '/', label: 'Map', key: 'm', keywords: ['bus', 'frequency', 'headway', 'ridership', 'streets', 'home'] },
  { page: 'routes', href: '/routes', label: 'Routes', key: 'l', keywords: ['lines', 'subway', 'route map', 'side by side', 'transit map'] },
  { page: 'replay', href: '/replay', label: 'Replay', key: 'r', keywords: ['animation', 'movement', 'movie', 'positions', 'speed', 'live'] },
  { page: 'files', href: '/files', label: 'Raw data', key: 'f', keywords: ['files', 'download', 'gtfs', 'protobuf', 'archive', 'zip'] },
  { page: 'health', href: '/health', label: 'Health', key: 'h', keywords: ['pipeline', 'status', 'archive', 'coverage', 'alerts'] },
]

export function pageOf(pathname: string): Page {
  return /^\/health\/?$/.test(pathname) ? 'health'
    : /^\/routes\/?$/.test(pathname) ? 'routes'
    : /^\/replay\/?$/.test(pathname) ? 'replay'
    : pathname.startsWith('/files') ? 'files'
    : 'map'
}
