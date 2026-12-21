import { useMemo } from 'react'
import { codeParam, llzParam, stringParam, useUrlState } from 'use-prms'
import { useActions } from 'use-kbd'
import { RouteMap, type Layout, type Width } from '../components/RouteMap'
import { Segmented } from '../components/Segmented'
import { countyView } from '../lib/countyView'
import type { Corridors } from '../lib/corridors'
import { useCorridors, useCounty } from '../lib/data'
import type { Palette } from '../lib/palette'
import { routeMap, TRUNK_MIN, type RouteMapData } from '../lib/routeMap'
import { useMode } from '../lib/useMode'

const layoutParam = codeParam<Layout>('side', [['side', 's'], ['overlap', 'o']])
const widthParam = codeParam<Width>('same', [['same', 's'], ['riders', 'r']])
const viewParam = llzParam({ default: countyView() })

function Swatch({ color, width, dashed }: { color: string, width: number, dashed?: boolean }) {
  return (
    <svg width="34" height="12" aria-hidden>
      <line x1="1" x2="33" y1="6" y2="6" stroke={color} strokeWidth={width} strokeDasharray={dashed ? '7 4' : undefined} />
    </svg>
  )
}

function Key({ palette, width }: { palette: Palette, width: Width }) {
  return (
    <div className="map-key">
      <ul>
        {width === 'riders'
          ? <>
            <li>
              <svg width="34" height="16" aria-hidden>
                <line x1="1" x2="33" y1="4" y2="4" stroke={palette.routes[0]} strokeWidth={6} />
                <line x1="1" x2="33" y1="12" y2="12" stroke={palette.routes[1]} strokeWidth={2} />
              </svg>
              Width: weekday riders on board, Jersey City
            </li>
            <li><svg width="34" height="12" aria-hidden><line x1="1" x2="33" y1="6" y2="6" stroke={palette.routes[2]} strokeWidth={1.5} opacity={.4} /></svg>Thin and faded: no counts</li>
          </>
          : <li>
            <svg width="34" height="14" aria-hidden>
              {[0, 3, 6].map((c, i) => <line key={c} x1="1" x2="33" y1={3 + i * 4} y2={3 + i * 4} stroke={palette.routes[c]} strokeWidth={3} />)}
            </svg>
            One line per route. Colors only tell neighbors apart; zoom in for route numbers.
          </li>}
        <li><Swatch color="var(--text-muted)" width={3} dashed />Passing without stopping</li>
        <li><Swatch color={palette.trunk} width={7} />Lincoln Tunnel routes, as one line</li>
        <li><Swatch color={palette.rail} width={2} />Trains and light rail</li>
      </ul>
    </div>
  )
}

export default function RoutesPage() {
  const corridors = useCorridors()
  const county = useCounty()
  const error = corridors.error ?? county.error
  if (error) return <p role="alert">Couldn&rsquo;t load the map&rsquo;s data: {error.message}</p>
  if (!corridors.data || !county.data) return <p className="loading" role="status">Loading the map…</p>
  return <Loaded corridors={corridors.data} county={county.data} />
}

function Loaded({ corridors, county }: { corridors: Corridors, county: NonNullable<ReturnType<typeof useCounty>['data']> }) {
  const { mode, palette } = useMode()
  const data: RouteMapData = useMemo(() => routeMap(corridors), [corridors])
  const [layout, setLayout] = useUrlState('v', layoutParam)
  const [urlWidth, setWidth] = useUrlState('w', widthParam)
  const width: Width = data.hasRiders ? urlWidth : 'same'
  const [route, setRoute] = useUrlState('r', stringParam())
  const [llz, setLlz] = useUrlState('ll', viewParam, { debounce: 300 })
  const routes = useMemo(() => [...data.routes.keys()].filter(r => data.routes.get(r)!.color >= 0), [data])
  useActions({
    'routes:layout': { label: 'Lines side by side / overlapping', group: 'Map', defaultBindings: ['o'], handler: () => setLayout(layout === 'side' ? 'overlap' : 'side') },
    'routes:width': { label: 'Line width: same / by riders', group: 'Map', defaultBindings: ['w'], handler: () => setWidth(width === 'same' ? 'riders' : 'same') },
    ...Object.fromEntries(routes.map(r => [`route:${r}`, {
      label: `Route ${r}`,
      group: 'Routes',
      keywords: ['route', 'bus', 'find', ...data.routes.get(r)!.to],
      handler: () => setRoute(r),
    }])),
  })
  const meta = corridors.metadata
  return <>
    <section id="routes">
      <h1>Every bus route, one line each</h1>
      <p className="chart-subtitle">
        {width === 'riders'
          ? <>Width: weekday riders on board, both directions together, from Jersey City&rsquo;s April 2025 stop counts, at the same scale as the{' '}
            frequency map&rsquo;s riders. Outside Jersey City there are no counts.</>
          : <>Hudson County&rsquo;s {meta.routes_in_county} NJ TRANSIT bus routes, {layout === 'side' ? 'side by side where they share a street' : 'on top of each other where they share a street'},{' '}
            from the schedule for {meta.service_day_label}</>}
      </p>
      <div className="map-controls">
        <Segmented
          name="layout" legend="Where routes share a street" value={layout} onChange={setLayout}
          options={[{ value: 'side', label: 'Side by side' }, { value: 'overlap', label: 'Overlapping' }]}
        />
        <Segmented
          name="width" legend="Line width" value={width} onChange={setWidth}
          options={[
            { value: 'same', label: 'Same for every route' },
            data.hasRiders
              ? { value: 'riders', label: 'By riders', note: 'Jersey City' }
              : { value: 'riders', label: 'By riders', note: 'no counts', disabled: true, title: 'Needs riders on board street by street (`corridors.py riders`)' },
          ]}
        />
      </div>
      <RouteMap
        data={data} county={county} layout={layout} width={width} mode={mode} palette={palette}
        llz={llz} onMove={setLlz} route={route ?? null} onRoute={r => setRoute(r ?? undefined)}
      />
      <Key palette={palette} width={width} />
    </section>
    <section id="about-routes" className="prose">
      <h2>About the route map</h2>
      <p>
        The <a href="/">frequency map</a> adds up every route on a street into one line. This one keeps each route separate. Where routes share a
        street, they run side by side, ordered across it by where each goes next: a route that will turn left already runs on the left. Up to{' '}
        {data.most.n} lines share one street, at {data.most.name ?? 'one place'}.
      </p>
      <p>
        Two choices shape a map like this, and they&rsquo;re separate: whether routes sharing a street sit side by side or on top of each other, and
        whether a line&rsquo;s width is the same for every route or shows how many ride it. A subway map does the first and not the second; a flow
        map, like the Port Authority crossings map on <a href="https://pa.hccs.dev">pa.hccs.dev</a>, sizes its lines by volume.
      </p>
      <p>
        By riders, a line&rsquo;s width is its weekday riders on board, both directions together, at the same scale as the frequency map&rsquo;s
        riders view. The counts are Jersey City&rsquo;s, from April 2025; elsewhere lines are thin and faded. Where a route passes through Jersey
        City, riders riding straight through weren&rsquo;t counted, so its numbers are lower bounds: the card says &ldquo;at least&rdquo;.
      </p>
      <p>
        The 68 routes through the Lincoln Tunnel are drawn as one gray line wherever {TRUNK_MIN} or more of them share a street: on the helix and its
        approaches, and on 30th and 31st Streets in Union City. Elsewhere, on Bergenline Avenue or Boulevard East, they&rsquo;re drawn as themselves.
      </p>
      <p>
        With about 100 routes and eight colors, colors repeat. They&rsquo;re chosen so that routes side by side differ, in colors that stay distinct
        with color blindness wherever the coloring can manage it. Route numbers on the lines, and the card when you point at one, say which is which.
      </p>
    </section>
  </>
}
