# NJT data

**[njt.hccs.dev](https://njt.hccs.dev)**

Kitchen-sink for exploring NJ Transit data (bus, light rail, commuter rail).

## Site
[`www/`](www): a live map of every bus and PATH train (about a minute behind; the trains from [pa.hccs.dev]'s [`/api/live/trains`][pa-trains]), a map of how often buses run, how fast they really go and where people ride, a route map with every route side by side, a replay of where every bus went, a [list of NJ TRANSIT and PATH data by mode][data page] (here and elsewhere), a browser for the archive and the cleaned files, and the archive's health. Vite + React, served by a Cloudflare Worker that also draws the link-preview cards.

```bash
cd www && pnpm install
pnpm dev          # http://localhost:8466
pnpm dev:worker   # the API (port 8467), reading the live bucket; the live map, /replay, /files and /health need it. Serves the last `pnpm build`
```

`pnpm test`, `pnpm lint` and `pnpm typecheck:worker` check it; `pnpm deploy:worker` builds and deploys it. `pnpm data` copies the cleaned files (`src/lib/dataFiles.ts`) into `dist/data/` and lists them in `dist/data/index.json`, which `/files` reads for its `data/` folder. It also writes the [data page]'s list (`src/lib/catalog.ts`) to `dist/catalog.json`, in [`tk-catalog`]'s format.

A build file that's missing, as when a page from a new deploy asks an edge still serving the old one, is a 404 that nothing caches, not the app's `index.html`; and a page whose lazy chunk fails to load reloads once (at most once a minute).

`/replay` has a movie mode that draws a whole video from its URL: `?mv&clip=<from>-<to>&mlen=<seconds>&cfps=<fps>`, Eastern times, plus the view's own params (`ll`, `r`, `x`, `T`, and `f`). `f=<vehicle>` follows one bus, as the page's Follow button does: the camera stays on it, at `ll`'s zoom, across its trips and hours, holding where it was last seen while it's off the road. Visitors record it in their own browser with the Download video button. [`tk-movie-render`] records it with Playwright (installed Chrome here, `-c chrome`) and ffmpeg, as an MP4, or as PNG frames in a directory, to compare two builds byte for byte. `-s 1.5` draws at 1.5 canvas pixels per CSS pixel, and `-g` uses this machine's GPU:

```bash
npx tk-movie-render -w 1080 -h 1350 -s 1.5 -g -c chrome 'http://localhost:8466/replay?mv&clip=261219T1600-261219T2000&mlen=40&cfps=30&ll=40.7420-74.0600+11.35' tmp/movies/evening.mp4
# Bus 22048, on the 166, from Port Authority through the Lincoln Tunnel
npx tk-movie-render -w 1080 -h 1920 -s 2.5 -g -c chrome 'http://localhost:8466/replay?mv&clip=261230T1330-261230T1345&mlen=15&cfps=30&f=22048&ll=40.7610-74.0028+15' tmp/movies/bus-22048.mp4
```

### Using the data elsewhere
Any site or script can read these from `https://njt.hccs.dev`:

| Address | What |
|---|---|
| [`/data/corridors.geojson`](https://njt.hccs.dev/data/corridors.geojson) | scheduled buses an hour on each Hudson County street, by direction and time of day, and how fast buses really went there ([about](#bus-frequency-map)); street names from [OpenStreetMap][osm-copyright], so it's under the [ODbL] |
| [`/data/stops.geojson`](https://njt.hccs.dev/data/stops.geojson), [`/data/routes.json`](https://njt.hccs.dev/data/routes.json) | riders by stop, and by route and month ([about](ridership/README.md)) |
| [`/data/stops.csv`](https://njt.hccs.dev/data/stops.csv), [`/data/routes.csv`](https://njt.hccs.dev/data/routes.csv) | the same as flat tables: a row per stop and route, and per route and month |
| [`/catalog.json`](https://njt.hccs.dev/catalog.json) | the [data page]'s list, for other sites' Data pages ([format][`tk-catalog`]): each dataset links to its row, `https://njt.hccs.dev/data#{id}` |
| [`/api/health`](https://njt.hccs.dev/api/health) | the archive's health; `schedules` lists every schedule version saved, with its `key` |
| [`/api/files/get?path=…`](https://njt.hccs.dev/api/files/get?path=history/2026-12-19.json) | any file in [Files](https://njt.hccs.dev/files), such as a schedule's `key` |
| [`/api/tracks`](https://njt.hccs.dev/api/tracks), `/api/tracks/{date}/{hour}` | every bus's movement, by UTC hour ([format](workers/lib/tracks.ts)) |
| [`/api/live`](https://njt.hccs.dev/api/live) | the last five minutes of every bus's movement, in the same format, from the newest positions (refreshed every few seconds) |
| `/api/files/get?path=derived/{table}/v1/{date}/{HH}.parquet` | trips, stop predictions and alerts, by UTC hour ([columns](specs/gtfs-archive.md#tables)) |
| [`/api/schedule`](https://njt.hccs.dev/api/schedule) | statewide products from the latest schedules, rebuilt for each new version ([below](#statewide-schedule-products)) |

`corridors.geojson` names its streets after [OpenStreetMap][osm-copyright], so it's a derivative database under the [Open Database License][ODbL]: credit "© OpenStreetMap contributors", and share what you build from its data under the same license (its `metadata.names` says so too).

From Python's built-in `urllib`, send a `User-Agent` header of your own: Cloudflare turns away its default one (`Python-urllib/3.x`) with a 403. `requests`, `httpx`, curl and browsers work as they are.

#### Statewide schedule products
Built by `njt-schedule` from the latest bus (G2) and rail schedules, for an ordinary weekday, and the Saturday and Sunday after it: the first week in both schedules whose days each run their day of the week's most common services, which leaves out holidays. Each is at `/api/schedule/latest/{name}.json`, and at `/api/schedule/{build}/{name}.json` for a fixed build; [`/api/schedule`](https://njt.hccs.dev/api/schedule) lists the builds, each with its schedule versions (`key`s in the archive) and days. A build's files never change: when the products do (a field added, a fix), the latest schedules are built again under a new id, ending in the builder's revision (`_r2`).

| Name | What |
|---|---|
| [`rail-stations`](https://njt.hccs.dev/api/schedule/latest/rail-stations.json) | rail and light rail stations (`id`, `name`, `kind`, `at`, `trips` that weekday, `lines`), and each line's shapes, one per distinct run of stops, with `trips`: trains that weekday under the line's name (some lines run under two route ids) |
| [`rail-times`](https://njt.hccs.dev/api/schedule/latest/rail-times.json) | each station's departures on the weekday, Saturday and Sunday, by direction: terminals (`to`), departures in minutes after midnight (`t`), each one's terminal (`e`) and the median ride to the main one (`mins`) |
| [`bus-map`](https://njt.hccs.dev/api/schedule/latest/bus-map.json) | bus routes' shapes with their buses that weekday, and every stop as `[lon, lat, midday buses an hour, buses that day]`; midday is 9am–4pm |
| [`bus-stops`](https://njt.hccs.dev/api/schedule/latest/bus-stops.json) | the same stops with their `stop_id`s, each route's name and buses, and each route's distinct sets of stops with how many buses make them, so a region's routes and buses can be counted |

Riders by route and year are in [`/data/routes.json`](https://njt.hccs.dev/data/routes.json) (`by_year`). These match what cars.dont.fit's `hhvs/transit.py` built from the same schedules, which they port.

If you publish something from it, say that the data came from NJ TRANSIT, but not that NJ TRANSIT endorses it or that it's accurate or real-time (see its [terms][terms]).

## Sources

### 1. Static GTFS (public, no account)
- [`bus_data.zip`] (~50MB zipped, ~205MB unzipped; `shapes.txt` + `stop_times.txt` are most of it)
- [`rail_data.zip`] (~3MB)
- Also mirrored on [Transitland][tl-bus].
- No `calendar.txt`, only `calendar_dates.txt`. The 2026-12-08 bus feed covers service 2026-12-07 – 2027-06-04.
- Bus `stops.txt` `stop_code` (not `stop_id`) = the "Stop Num" in NJT's OPRA stop-activity spreadsheets, so OPRA'd stop ridership joins straight onto stop coordinates.

### 2. Developer API (free account)
Register at [developer.njtransit.com/registration][reg]. Auth is a username/password form-POST that returns a token (~24h). Every call is a `multipart/form-data` POST.

| App | Endpoint | What | Limits (per docs) |
|---|---|---|---|
| GTFS-BUS (G2) | `pcsdata.njtransit.com/api/GTFSG2/` | static GTFS zip; GTFS-RT alerts, trip updates, vehicle positions | none stated |
| BUSDATA | `pcsdata.njtransit.com/api/BUSDV2/` | "DepartureVision" JSON: routes, stops, next departures at a stop, vehicles near a lat/lon, trip stop lists | none stated |
| RailData | `raildata.njt.gov/api/TrainData/` | stations, station messages, next-19 departures, 27h schedule (5 calls/day), train stop lists, vehicle data | token: 10/day; data: 40k/day |
| GTFS-RAIL | `raildata.njt.gov/api/GTFSRT/` | static GTFS; GTFS-RT | token: 10/day; GTFS-RT unlimited |

Docs: [BUSDATA PDF][busdata-pdf], [bus GTFS(-RT) G2 PDF][bus-gtfsrt-pdf], [RailData PDF][raildata-pdf], [rail GTFS-RT PDF][rail-gtfsrt-pdf]; Swagger: [bus][pcs-swagger], [rail][rail-swagger]. (The PDFs say `raildata.njtransit.com`; the portal's current examples use `raildata.njt.gov`.)

**It's real-time only, with no history.** Any longitudinal analysis (speeds, bunching, on-time performance, cancellations) requires polling and archiving it ourselves (see [`specs/gtfs-archive.md`](specs/gtfs-archive.md)).

**The G2 feeds use their own static GTFS, not the public `bus_data.zip`.** RT trip IDs match 0% of the public zip's, but 100% of G2 `getGTFS`'s. In G2, `route_id` = the route's short name (`87`, `HBLR`) and `stop_id` = `stop_code`, so OPRA "Stop Num"s join directly on `stop_id`. G2 adds `calendar.txt`, `feed_info.txt` (a daily `feed_version`, e.g. `20261218-1523-B`) and `trips_internal.txt`, and includes HBLR and AC Rail; `block_id` is empty.

[`api.py`](api.py) wraps it, reading `$NJT_API_USERNAME` and `$NJT_API_PASSWORD` from `.envrc` and caching the token (mode 600) in `~/.cache/njt/`:
- `api.py token`: get (or reuse) a token; prints its age, never its value
- `api.py static`: download the G2 static GTFS to `tmp/gtfs/g2/bus_g2.zip`
- `api.py rt [vehicles|trips|alerts]`: save one RT snapshot to `tmp/rt/` and summarize it

[`workers/`](workers) archives the bus feeds to Cloudflare R2 (design: [`specs/gtfs-archive.md`](specs/gtfs-archive.md)):
- `njt-poller` saves every vehicle-position update, plus trip updates and alerts every minute.
- `njt-monitor` saves each new schedule version (NJT's and the ferries'), totals each hour into `history/`, serves [`/health`][health], and posts problems to Slack.
- `njt-fetch` makes the other two's NJT requests from the US.
- `njt-ferries` saves the [ferry feeds](#4-ferries) the same way, under `ferries/`.
- `njt-tracks` turns each finished hour of vehicle positions into one small file of bus movement, for the site's replay, with each bus following its route's shape between reports, and each track naming its trip (`trip_id`). `pnpm tracks:local <source> <out dir> <first hour> <last hour>` builds the same files on a laptop, without writing to R2: `<source>` is `api`, to read raw snapshots and hourly bundles from the public files API (cached under `tmp/archive/`), or a directory mirroring `wal/vehicles/`; shapes come from `tmp/derived/shapes/v1/` (`pnpm schedule:local shapes`, or copies of R2's).
- `njt-tables` turns each finished hour of trip updates and alerts into parquet tables under `derived/` (about 70× smaller): each trip with its cancellation and delay, each stop's predictions as they changed, and each alert with when it appeared and went away ([columns](specs/gtfs-archive.md#tables)). `pnpm tables:local <hour> [<hour>]` (e.g. `2026-12-20T21`) builds the same files on a laptop from the public archive.

- `njt-schedule` builds the [statewide schedule products](#statewide-schedule-products) whenever a new bus or rail schedule is stored, and each bus version's route shapes for `njt-tracks`. `pnpm schedule:local [<weekday>]` builds them on a laptop from the public archive (`pnpm schedule:local shapes`: the shapes, into `tmp/derived/shapes/`).
- `njt-compact` bundles each hour of raw snapshots, once it's 3 days old, into one file in the same folder, `wal/{feed}/{date}/{HH}.tar.zst`, about 25× smaller (trip updates 23–29×, vehicle positions 13×), and then deletes the snapshots. Before deleting, it reads the bundle back and checks that every snapshot is in it, byte for byte, with its metadata. The other Workers read bundled hours as they read single snapshots ([`workers/lib/wal.ts`](workers/lib/wal.ts)). A bundle is a tar of the hour's snapshots, so `zstd -dc 16.tar.zst | tar --xattrs -xf -` gives them back, with what R2 kept of each (`polled_at`, `header_ts`, its SHA-256) as extended attributes and the time it was written as its modification time ([format](workers/lib/bundle.ts)). [Files](https://njt.hccs.dev/files/wal/) shows each hour older than that as its bundle, not its snapshots. `pnpm compact:local <feed> <hour> [<hour>]` bundles hours on a laptop from the public archive, to measure. `WALS` in [its config](workers/compact/wrangler.toml) lists the folders it works through, each keeping its own place under `state/`: now just NJT's `wal/`; adding the ferry operators' (`ferries/{agency}/wal/`, ~18k snapshots and ~29 MB a day, ~9× smaller bundled) would compact theirs too.

Run `pnpm test` and `pnpm typecheck` there; `pnpm deploy:all` deploys them all, except `njt-compact` (`pnpm deploy:compact`), which deletes raw snapshots. Their bucket and KV namespace are declared in [`infra/`](infra) (`cd infra && pulumi up`).

NJT's [developer terms][terms] allow storing and redistributing the data from our own servers, as-is, at up to 100k requests a day. Published work can say the data came from NJT, but not that NJT endorses it or that it's accurate, and must say it may not be real-time if it's over a minute old.

The bus Swagger ("PCSData V3") also documents NJT-internal ops endpoints: `BUSConsole/*` and `Reports/getOnTimeReportsBy{Route,Garage,Lane,Run}`, `getQuarterlyOTPReport`, `getDelayReasonsReport`, plus starter sheets that log passenger on/off counts at terminals. Developer accounts aren't meant to use these, but they show which reports NJT generates, so they're good OPRA targets.

### 3. OPRA'd data ([Drive: "NJ Transit Ridership"][drive])
Public-records (OPRA) responses gathered by HCCS volunteers, 2022–25. Mostly PDFs (they need table extraction); xlsx files are marked.

- **Bus**
  - Stop-level: Weekday/Sat/Sun "Ridership by Route and Stop" (Apr 2019; 12 Newark-area routes, of which only the 1 enters Hudson County); **Jersey City Stop Activity, April 2025 pick (xlsx)**: county, town, on/at street, direction, stop #, route, and ons/offs for Wk/Sat/Sun; ~1.2k stop×route rows covering 24 routes (plus a JFK Blvd-only version)
  - Route-level: weekday/Sat/Sun averages per line (Dec 2018 – Oct 2021); average by month (2019, 2022; plus the 126 in 2022); Q1 FY23; Q3 2019 comparison; **NJT Bus Ridership 2018–2023 (xlsx)**; annual ridership + fare recovery by line, 2023–24
  - Private carriers (2023, xlsx)
- **Light rail**: per line (HBLR / NLR / River Line) FY2019 and 3Q19; average weekday boardings 2020 and 2021; Q1 FY23
- **Commuter rail**: average weekday boardings by station, quarterly 2020Q4–2022Q4; weekend boardings FY20–FY22; 3QFY19 ticket sales; 2012–15 comparison (xlsx)
- **Quarterly Ridership Trends Reports** (public): 3Q2019–4Q2021

Received but not in Drive yet: FY25 fare recovery + ridership (bus and light rail), and HBLR fare recovery.

### 4. Ferries
NY Waterway's and NYC Ferry's vendor, [Connexionz], publishes both operators' GTFS-RT feeds (vessel positions, predictions for every stop ahead, alerts) and GTFS schedules, with no account needed. Each schedule is rebuilt daily with a rolling calendar.

| Operator | Routes | Live feeds | Schedule |
|---|---|---|---|
| NY Waterway | 14 | `nywaterway.connexionz.net/rtt/public/utility/gtfsrealtime.aspx/{vehicleposition,tripupdate2,alert}` | [`gtfs.zip`][nyww-gtfs] |
| NYC Ferry | 7 | `nycferry.connexionz.net/rtt/public/utility/gtfsrealtime.aspx/{vehicleposition,tripupdate2,alert}` | [`gtfs.zip`][nycf-gtfs] |

- NY Waterway's vehicle feed is re-stamped every 10 s, NYC Ferry's every 5 s. `tripupdate` predicts only each trip's next stop; `tripupdate2` predicts every stop ahead.
- NY Waterway's vehicle positions leave `route_id` empty; its trip IDs match its Connexionz GTFS (not the one on [Transitland][tl-nyww], which also has its buses). NY Waterway posts no alerts in its feed.
- Seastreak publishes a [schedule][seastreak-gtfs] but no live feed, and so does NYC DOT for the [Staten Island Ferry][siferry-gtfs] (we found no live feed for it).
- `njt-ferries` archives the live feeds to `ferries/{agency}/wal/` and `njt-monitor` archives the schedules to `ferries/{agency}/static/`. When a new schedule version arrives, `njt-monitor` compares what runs each day, from today on, with the previous version (Connexionz renumbers every trip and service daily, so the files themselves always differ), and writes any changes for riders to `ferries/{agency}/changes/{version}.json`, e.g. `Weekdays, Mon, Jan 4 – Fri, Dec 31 · ER East River: 61 trips changed (Hunters Point South 6:06a: no longer stops at North Williamsburg, …)`. The site's files API doesn't serve `ferries/` yet: NYC Ferry's [developer terms][nycf-dev] grant use "to test, design, and support your products and services", and don't clearly allow passing the raw data on.

### 5. Related work
- [Hudson County Bus Service][hcbs] (by [@brittanyjeffery], an HCCS volunteer): 54 routes clipped to Hudson County, ranked by scheduled trips (weekday/Sat/Sun, AM/PM peak, peak hour, span), built from the static bus GTFS via Transitland. It uses trips as a stand-in for ridership.
- [njtracks.app] (uses the [`bamnet/njtapi`] Go wrapper): rail; archives its own delay history.

## Bus-frequency map
[`corridors/`](corridors) combines every NJT route on each Hudson County street into one headway, by direction and time of day, from the G2 schedule. It's the evidence layer for proposing a BRT network, and what the [site](#site)'s map draws.
- The site's [`/routes`](https://njt.hccs.dev/routes) draws the same segments as one line per route, side by side where routes share a street, as a subway map does (`www/src/lib/routeMap.ts`).
- `corridors.py build` regenerates `corridors.geojson`; `corridors.py top` ranks streets; `spot_check.sql` counts buses independently from the raw schedule.
- Each segment is named (`street`) after the [OpenStreetMap][osm-copyright] street it runs along for half its length or more: the nearest way within 15 m heading its way (within 30°, and only its way if it's one-way), by name, or else route number ("NJ 495", "US 1/9"). A service road's name (a terminal's bus lane) gives way to its stops', and where OpenStreetMap names nothing there, the segment keeps its stops' street. A segment on ramps is "Ramp from … to …", after the streets the ramps join: those the segments before and after it are on, or else the one a bus turns least onto. Both directions of a street get one name, and one street one spelling. `corridors.py osm-fetch` downloads the streets near the segments from the Overpass API (to `tmp/osm/streets.json`, about 20 MB, not committed), or with `-s <id>` only near some segments (ones an earlier download didn't reach); `osm-extract` merges the downloads it's given (`-i`, repeatable), keeps the stretches within 30 m of a segment, with the tags that name them (`corridors/osm-streets.geojson`, committed, so naming needs no network); `names` renames an existing `corridors.geojson` from it, as `build` does, and rerunning gives a byte-identical file.
- A ramp or lane that runs more than 3 m beside a street for 40 m or more (`SAME_M`, `MIN_NEW_M`), as around the Lincoln Tunnel's helix and on the 495 approach, is a line of its own: its buses count there, not on the street beside it.
- Each segment also has its scheduled speed by time of day (`{period}_sched_mph`): its length over the scheduled time between its ends, interpolated along each trip between its stops' times (whole minutes), summed over the period's trips. The schedule spreads time evenly between stops, so set it against `{period}_mph` over a street, not one short segment.
- `corridors.py riders` adds riders on board to Jersey City's segments, from the 2025 stop counts ([method and checks](ridership/README.md#riders-on-board-street-by-street-jersey-city)).
- `corridors/speeds.py build` adds how fast buses really went on each segment, by time of day (`{period}_mph`, from `{period}_runs` buses), timed from the archive's bus movement ([`/api/tracks`](https://njt.hccs.dev/api/tracks)) on the weekdays it's given (`-d`; now Dec 21–23, 2026, the week before Christmas, the archive's first). Each bus is timed only on segments its trip's route shape runs along (looked up by trip id, so tracks files must be `TRACKS_REV` 3 or later), from where its points along that shape reach one end to where they reach the other; a bus off its shape there (a detour, a road beside it, or a trip id from the bus's previous run) isn't timed, nor is one on a ramp or lane beside the segment (around the Lincoln Tunnel's helix), by the rule the frequency map counts buses by (`corridors.py`'s `runs_along`). Stops, lights and traffic count, and a bus that stood still for 4 minutes or more (laid over) doesn't. `-t <dir>` reads a local build of bus movement (`pnpm tracks:local`) instead. `speeds.py top` ranks the slowest busy segments. It reads `tmp/tracks/` and the schedule versions' shapes (`tmp/derived/shapes/v1/`), downloading what's missing; rerunning gives a byte-identical file. Run it again after `corridors.py build`, as for `riders`.
- Headways are scheduled service, not buses that actually ran, and only NJT's routes.

## Ridership
[`ridership/`](ridership) turns three of the OPRA files into tidy data: ons and offs by stop (Jersey City 2025; Newark-area routes 2019) and riders by route and month statewide (2018–2023). Its README has the coverage, checks and known gaps.

## Ideas
- Rank the [Hudson County Bus Service][hcbs] map's routes by riders instead of trips, from `ridership/routes.json`.
- Archive the GTFS-RT feeds and static GTFS snapshots → speeds, bunching, reliability, cancellations and crowding by corridor (e.g. JFK Blvd, Bergen Ave), plus service changes between "picks": the evidence base for bus lanes and BRT. Design: [`specs/gtfs-archive.md`](specs/gtfs-archive.md).
- Extract the rest of the OPRA PDFs into tidy tables.

## License
The code is [MIT](LICENSE). That doesn't cover the data, which comes from NJ TRANSIT (see [Using the data elsewhere](#using-the-data-elsewhere)). Street names in `corridors.geojson`, and `corridors/osm-streets.geojson`, are © OpenStreetMap contributors, under the [ODbL].

[`bus_data.zip`]: https://www.njtransit.com/bus_data.zip
[osm-copyright]: https://www.openstreetmap.org/copyright
[ODbL]: https://opendatacommons.org/licenses/odbl/
[`rail_data.zip`]: https://www.njtransit.com/rail_data.zip
[tl-bus]: https://www.transit.land/feeds/f-dr5-nj~transit~bus
[health]: https://njt-monitor.hccs-ctbk.workers.dev/health
[Connexionz]: https://www.connexionz.com
[nyww-gtfs]: https://nywaterway.connexionz.net/rtt/public/resource/gtfs.zip
[nycf-gtfs]: http://nycferry.connexionz.net/rtt/public/resource/gtfs.zip
[tl-nyww]: https://www.transit.land/feeds/f-dr7-nywaterway
[seastreak-gtfs]: http://seastreak.com/api/transit/google_transit.zip
[siferry-gtfs]: https://www.transit.land/feeds/f-dr5r7-nycdotsiferry
[nycf-dev]: https://www.ferry.nyc/developer-tools/
[data page]: https://njt.hccs.dev/data
[pa.hccs.dev]: https://pa.hccs.dev/live
[pa-trains]: https://pa.hccs.dev/api/live/trains
[`tk-catalog`]: https://github.com/hudcostreets/tk/tree/main/js/packages/tk-catalog
[terms]: https://developer.njtransit.com/terms/
[reg]: https://developer.njtransit.com/registration/
[busdata-pdf]: https://developer.njtransit.com/registration/files/NJTRANSIT_BUSDATA_V1.pdf
[bus-gtfsrt-pdf]: https://developer.njtransit.com/registration/files/NJTRANSIT_BUS_GTFSRT_G2%203.pdf
[raildata-pdf]: https://developer.njtransit.com/registration/files/NJTRANSIT_RailData_API_V2_1.pdf
[rail-gtfsrt-pdf]: https://developer.njtransit.com/registration/files/NJTRANSIT_Rail_GTFSRT_V1.pdf
[pcs-swagger]: https://pcsdata.njtransit.com/swagger/index.html
[rail-swagger]: https://raildata.njtransit.com/swagger/index.html
[drive]: https://drive.google.com/drive/folders/1IkeX8EOavWC1uUa1eHIIbVmE8i5tDuwE
[hcbs]: https://neon-basbousa-161593.netlify.app/
[@brittanyjeffery]: https://github.com/brittanyjeffery
[njtracks.app]: https://njtracks.app/
[`bamnet/njtapi`]: https://github.com/bamnet/njtapi
[`tk-movie-render`]: https://github.com/hudcostreets/tk/tree/main/js/packages/tk-movie
