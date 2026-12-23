/** `/data`'s list: NJ TRANSIT and PATH data by mode and level of detail, and who has it cleaned. DOM-free. */

export type Holder = 'here' | 'explorer' | 'path' | 'drive'

export const HOLDERS: Record<Holder, { name: string, href: string }> = {
  here: { name: 'This site', href: '/files' },
  explorer: { name: 'NJ Ridership Explorer', href: 'https://njridership.jimmybot.com/' },
  path: { name: 'PATH ridership', href: 'https://pa.hccs.dev/' },
  drive: { name: 'HCCS Drive', href: 'https://drive.google.com/drive/folders/1IkeX8EOavWC1uUa1eHIIbVmE8i5tDuwE' },
}

export interface Link {
  label: string
  href: string
}

export interface Dataset {
  what: string
  /** Years, and where */
  covers: string
  /** Where the numbers come from */
  source: string
  holder: Holder
  /** The first opens or previews it */
  links: Link[]
}

export interface Mode {
  /** Its `<section id>` (`sections.ts`) */
  id: 'bus' | 'rail' | 'light-rail' | 'path'
  title: string
  rows: Dataset[]
}

const REPO = 'https://github.com/hudcostreets/njt/blob/main'
const EXPLORER_FILES: Link = { label: 'SQLite + CSVs', href: 'https://github.com/jimmybot/njtransit-ridership/tree/trunk/data/derived' }
const EXPLORER: Link = { label: 'Charts', href: 'https://njridership.jimmybot.com/overview' }
const DRIVE: Link = { label: 'Drive folder', href: HOLDERS.drive.href }
const BUDGET = 'NJ TRANSIT’s budget answers to the Legislature, and its ridership reports'
const SCHEDULE = 'NJ TRANSIT’s schedules'
const latest = (product: string): Link => ({ label: `${product}.json`, href: `/api/schedule/latest/${product}.json` })

export const CATALOG: Mode[] = [
  {
    id: 'bus',
    title: 'Bus',
    rows: [
      {
        what: 'Riders by route, each fiscal year, with fare recovery',
        covers: 'FY2018–2026, about 266 routes statewide',
        source: BUDGET,
        holder: 'explorer',
        links: [EXPLORER, EXPLORER_FILES],
      },
      {
        what: 'Riders by route, each month: the average weekday, Saturday and Sunday, and the month’s total',
        covers: '2018–2023, 276 routes statewide',
        source: 'Public-records request (OPRA): “NJT Bus Ridership 2018-2023”',
        holder: 'here',
        links: [{ label: 'routes.csv', href: '/files/data/routes.csv' }, { label: 'JSON', href: '/data/routes.json' }, { label: 'About', href: `${REPO}/ridership/README.md#outputs` }],
      },
      {
        what: 'Ons and offs at each stop, by route: the average weekday, Saturday and Sunday',
        covers: 'Jersey City, April 2025 (613 stops, 24 routes); 12 Newark-area routes end to end, April 2019',
        source: 'Public-records requests (OPRA)',
        holder: 'here',
        links: [{ label: 'stops.csv', href: '/files/data/stops.csv' }, { label: 'GeoJSON', href: '/data/stops.geojson' }, { label: 'About', href: `${REPO}/ridership/README.md` }],
      },
      {
        what: 'Riders on board, street by street',
        covers: 'Jersey City, an average weekday in April 2025',
        source: 'Added up from the stop counts, along each route',
        holder: 'here',
        links: [{ label: 'Map', href: '/?p=r' }, { label: 'corridors.geojson', href: '/files/data/corridors.geojson' }, { label: 'Method', href: `${REPO}/ridership/README.md#riders-on-board-street-by-street-jersey-city` }],
      },
      {
        what: 'Buses per hour, street by street, by time of day',
        covers: 'Hudson County, today’s schedule',
        source: SCHEDULE,
        holder: 'here',
        links: [{ label: 'Map', href: '/' }, { label: 'corridors.geojson', href: '/files/data/corridors.geojson' }],
      },
      {
        what: 'Buses per hour at every stop, and every route’s path',
        covers: 'Statewide, rebuilt for each new schedule',
        source: SCHEDULE,
        holder: 'here',
        links: [latest('bus-stops'), latest('bus-map'), { label: 'Every build', href: '/files/derived/schedule/v1/' }, { label: 'About', href: 'https://github.com/hudcostreets/njt#statewide-schedule-products' }],
      },
      {
        what: 'Schedules (GTFS), every version',
        covers: 'Statewide, since December 2026',
        source: SCHEDULE,
        holder: 'here',
        links: [{ label: 'Files', href: '/files/static/' }, { label: 'Versions', href: '/health?p=s' }],
      },
      {
        what: 'Every bus’s position, trip predictions and service alerts (GTFS-realtime), as published',
        covers: 'Statewide, since December 19, 2026: every position update; trips and alerts each minute',
        source: 'NJ TRANSIT’s live feeds',
        holder: 'here',
        links: [{ label: 'Files', href: '/files/wal/' }, { label: 'Replay', href: '/replay' }],
      },
      {
        what: 'The same as hourly tables: each trip, with its cancellation and delay; each stop’s predictions as they changed; each alert',
        covers: 'Statewide, since December 21, 2026',
        source: 'Built here from the live feeds',
        holder: 'here',
        links: [{ label: 'Files', href: '/files/derived/trips/' }, { label: 'Columns', href: `${REPO}/specs/gtfs-archive.md#tables` }],
      },
      {
        what: 'Not extracted yet: weekday, Saturday and Sunday averages by route (December 2018 – October 2021); monthly averages (2019, 2022); private carriers (2023)',
        covers: 'Statewide',
        source: 'Public-records requests (OPRA), as received',
        holder: 'drive',
        links: [DRIVE],
      },
    ],
  },
  {
    id: 'rail',
    title: 'Commuter rail',
    rows: [
      {
        what: 'Riders by line, each fiscal year, with fare recovery',
        covers: 'FY2018–2026: 8 lines or groups of lines, 11 from FY2023',
        source: BUDGET,
        holder: 'explorer',
        links: [EXPLORER, EXPLORER_FILES],
      },
      {
        what: 'Trains per hour at each station, and travel times between stations',
        covers: 'Statewide, rebuilt for each new schedule',
        source: SCHEDULE,
        holder: 'here',
        links: [latest('rail-stations'), latest('rail-times'), { label: 'About', href: 'https://github.com/hudcostreets/njt#statewide-schedule-products' }],
      },
      {
        what: 'Schedules (GTFS), every version',
        covers: 'Statewide, since December 2026',
        source: SCHEDULE,
        holder: 'here',
        links: [{ label: 'Files', href: '/files/static/rail-public/' }],
      },
      {
        what: 'Not extracted yet: average weekday boardings by station, each quarter (late 2020 – 2022); weekend boardings (FY2020–2022)',
        covers: 'Statewide',
        source: 'Public-records requests (OPRA), as received',
        holder: 'drive',
        links: [DRIVE],
      },
    ],
  },
  {
    id: 'light-rail',
    title: 'Light rail',
    rows: [
      {
        what: 'Riders on each system (Hudson-Bergen, Newark, River LINE), each fiscal year, with fare recovery',
        covers: 'FY2018–2026',
        source: BUDGET,
        holder: 'explorer',
        links: [EXPLORER, EXPLORER_FILES],
      },
      {
        what: 'Trains per hour at each stop, and schedules',
        covers: 'All three systems, in the rail files above',
        source: SCHEDULE,
        holder: 'here',
        links: [latest('rail-stations'), { label: 'Schedules', href: '/files/static/rail-public/' }],
      },
      {
        what: 'Not extracted yet: riders by line (FY2019); average weekday boardings (2020, 2021)',
        covers: 'All three systems',
        source: 'Public-records requests (OPRA), as received',
        holder: 'drive',
        links: [DRIVE],
      },
    ],
  },
  {
    id: 'path',
    title: 'PATH',
    rows: [
      {
        what: 'Riders entering each station, each month: the total, and the average weekday, Saturday, Sunday and holiday',
        covers: 'January 2012 to the latest report, all 13 stations',
        source: 'The Port Authority’s monthly ridership reports',
        holder: 'path',
        links: [{ label: 'Charts', href: 'https://pa.hccs.dev/' }, { label: 'Google Sheet', href: 'https://docs.google.com/spreadsheets/d/1HMrVNcRzYryUtI5mnPc5K5hrt2UT1w78MwzexXinqys/edit' }, { label: 'Parquet', href: 'https://github.com/hudcostreets/path#data' }],
      },
      {
        what: 'Entries and exits at each station, by hour: the average weekday, Saturday, Sunday and holiday',
        covers: '2017 to the latest report',
        source: 'The Port Authority’s hourly ridership reports',
        holder: 'path',
        links: [{ label: 'Charts', href: 'https://pa.hccs.dev/' }, { label: 'Parquet', href: 'https://github.com/hudcostreets/path#data' }],
      },
      {
        what: 'The Port Authority’s reports and federal transit database (NTD) files, as published',
        covers: 'Monthly reports 2012–2026; NTD files back to 1997',
        source: 'The Port Authority; the Federal Transit Administration',
        holder: 'explorer',
        links: [{ label: 'Files', href: 'https://github.com/jimmybot/njtransit-ridership/tree/trunk/data/raw/path-2026-12-14' }],
      },
    ],
  },
]
