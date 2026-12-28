/** Map and chart colors per theme. DOM-free: the Worker's cards use them too. */
export type Mode = 'light' | 'dark'

export interface Palette {
  /** Page background behind charts and cards */
  surface: string
  /** Text, and outlines that must stand out on `surface` (`--text`) */
  ink: string
  /** `BUCKETS`, most frequent first: strongest against the background */
  ramp: readonly [string, string, string, string, string]
  /** `MIXES`, then rare */
  mix: readonly [string, string, string]
  rare: string
  /** `vehicles`, `trips`, `alerts` */
  feeds: { vehicles: string, trips: string, alerts: string }
  /** Ridership circles */
  riders: string
  /** Riders on board, along streets: a lighter shade of `riders`, so the circles stand out on top */
  ridersLine: string
  /** `SPEEDS` (`replay.ts`), slowest first, then parked */
  speeds: readonly [string, string, string, string, string]
  hover: string
  /** Over everything outside the county */
  fade: string
  /** Railroads, PATH, subway and light rail */
  rail: string
  /** The county line */
  border: string
  /** Route map lines (`routeMap.ts`): the dataviz reference palette's eight categorical slots, as stepped for each theme */
  routes: readonly string[]
  /** Labels on each of `routes`: whichever of near-black and white contrasts more */
  routeInk: readonly string[]
  /** The Lincoln Tunnel trunk, and its label */
  trunk: string
  trunkInk: string
  /**
   * The replay's buses by route (`SERVICES`, `routeShade` in `replay.ts`): a family per kind of service (blues to New
   * York, oranges local, grays for the rest) of four shades, darkest first. Checked with the dataviz skill's validator:
   * every pair across families at least ΔE 9 for protan and deutan vision and 15 for normal; neighboring shades 7–8.5
   */
  services: readonly [readonly string[], readonly string[], readonly string[]]
}

export const PALETTES: Record<Mode, Palette> = {
  light: {
    surface: '#ffffff',
    ink: '#333333',
    ramp: ['#4f0a3d', '#8a1560', '#bf2f7b', '#d95f99', '#e38cb3'],
    mix: ['#257de0', '#00b894', '#f47230'],
    rare: '#a9a9a6',
    feeds: { vehicles: '#257de0', trips: '#00b894', alerts: '#f47230' },
    riders: '#1f6fd1',
    ridersLine: '#8dbcec',
    speeds: ['#c22f12', '#d98a1f', '#4f9ad6', '#1b55b3', '#8d8f99'],
    hover: '#ffc400',
    fade: '#f2f3f0',
    rail: '#5d8f8b',
    border: '#8a8c93',
    routes: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'],
    routeInk: ['#0b0b0b', '#0b0b0b', '#0b0b0b', '#0b0b0b', '#0b0b0b', '#ffffff', '#ffffff', '#0b0b0b'],
    trunk: '#5b6070',
    trunkInk: '#ffffff',
    services: [
      ['#00468c', '#005cb3', '#1773d5', '#378cf1'],
      ['#a24103', '#c75002', '#e76620', '#ff8349'],
      ['#747474', '#898989', '#9e9e9e', '#b4b4b4'],
    ],
  },
  dark: {
    surface: '#1a1a2e',
    ink: '#e0e0e0',
    ramp: ['#ffe1f0', '#ff9fd0', '#f468ae', '#cf4f95', '#a8477f'],
    mix: ['#3987e5', '#0fa588', '#e06a2c'],
    rare: '#6f7285',
    feeds: { vehicles: '#3987e5', trips: '#0fa588', alerts: '#e06a2c' },
    riders: '#5cb6ff',
    ridersLine: '#2a65a8',
    speeds: ['#ff6b4a', '#ffc266', '#86c5ff', '#3d8bff', '#9a9fb8'],
    hover: '#ffc400',
    fade: '#1a1a2e',
    rail: '#6fb5ae',
    border: '#8d93b5',
    routes: ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'],
    routeInk: ['#0b0b0b', '#0b0b0b', '#0b0b0b', '#0b0b0b', '#0b0b0b', '#0b0b0b', '#0b0b0b', '#0b0b0b'],
    trunk: '#b4b8cc',
    trunkInk: '#0b0b0b',
    services: [
      ['#025daf', '#1374d3', '#348dee', '#5da7fe'],
      ['#ac4403', '#d15303', '#ee6c2c', '#ff8e5d'],
      ['#868686', '#9b9b9b', '#b1b1b1', '#c7c7c7'],
    ],
  },
}
