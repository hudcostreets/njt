/** Each page's sections (`<section id>`s, in page order), with titles for link unfurls. DOM-free: the Worker imports
 *  it too. As hbt's and path's `sections.ts`: the scroll spy names the section in view as `?p=<code>`, which, unlike a
 *  `#fragment`, reaches the server, so a link to a section can unfurl with its title. */
import type { Page } from './pages'

export const SECTION_KEY = 'p'

export interface Section {
  id: string
  /** In `?p=`; unique across pages, so one table decodes any page's. */
  code: string
  title: string
}

export const PAGE_SECTIONS: Record<Page, readonly Section[]> = {
  map: [
    { id: 'live', code: 'y', title: 'Every bus, live' },
    { id: 'map', code: 'm', title: 'How often the bus comes' },
    { id: 'busiest', code: 'b', title: 'Busiest streets' },
    { id: 'slowest', code: 'f', title: 'Slowest streets' },
    { id: 'riders', code: 'r', title: 'Where people ride' },
    { id: 'about', code: 'a', title: 'About these numbers' },
  ],
  routes: [
    { id: 'routes', code: 'l', title: 'Every bus route, one line each' },
    { id: 'about-routes', code: 'x', title: 'About the route map' },
  ],
  replay: [
    { id: 'replay', code: 'w', title: 'Bus replay' },
    { id: 'about-replay', code: 'd', title: 'About this replay' },
  ],
  data: [
    { id: 'bus', code: 'u', title: 'Bus data' },
    { id: 'rail', code: 'i', title: 'Rail data' },
    { id: 'light-rail', code: 'g', title: 'Light rail data' },
    { id: 'path', code: 'k', title: 'PATH data' },
    { id: 'about-data', code: 'e', title: 'About this list' },
  ],
  files: [],
  brt: [
    { id: 'lines', code: 't', title: 'Draft BRT lines' },
    { id: 'also', code: 'o', title: 'Streets looked at, not drawn' },
    { id: 'about-brt', code: 'q', title: 'About this draft' },
  ],
  health: [
    { id: 'now', code: 'n', title: 'Right now' },
    { id: 'coverage', code: 'c', title: 'Minutes captured, hour by hour' },
    { id: 'volume', code: 'v', title: 'Data saved' },
    { id: 'schedules', code: 's', title: 'Schedule files' },
  ],
}

const SECTIONS = Object.values(PAGE_SECTIONS).flat()
const BY_ID = new Map(SECTIONS.map(s => [s.id, s]))
const BY_CODE = new Map(SECTIONS.map(s => [s.code, s]))

/** A page's section ids, for the spy (one array per page, so it binds once). */
export const PAGE_SECTION_IDS = Object.fromEntries(
  Object.entries(PAGE_SECTIONS).map(([page, sections]) => [page, sections.map(s => s.id)]),
) as unknown as Record<Page, readonly string[]>

/** A section's `?p=` value. */
export const sectionCode = (id: string): string => BY_ID.get(id)?.code ?? id

/** The section a `?p=` value names: a code, or an id. */
export const sectionId = (value: string): string => BY_CODE.get(value)?.id ?? value

/** The section a `?p=` value names on `page`, if it's one of that page's. */
export function pageSection(page: Page, value: string | null): Section | undefined {
  if (value === null) return undefined
  const id = sectionId(value)
  return PAGE_SECTIONS[page].find(s => s.id === id)
}
