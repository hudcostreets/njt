# Statewide schedule products for other sites (cars.dont.fit first)

Requested by the cars.dont.fit session (`~/c/cdf/www`), 2026-12-21.

## Outcome (2026-12-22)

Built: Worker `njt-schedule` ([`workers/schedule/`](../../workers/schedule), [`workers/lib/schedule.ts`](../../workers/lib/schedule.ts)), served by the site at [`/api/schedule`](https://njt.hccs.dev/api/schedule) (see the README's "Statewide schedule products").

- **Products 1–4** are `rail-stations`, `rail-times`, `bus-map` and `bus-stops`, at `/api/schedule/latest/{name}.json` and `/api/schedule/{build}/{name}.json`. A build is one bus (G2) and one rail version, id `{bus}_{rail}`; `/api/schedule` lists builds, newest first, with their versions (`key`, `published`, `stored`) and days. Each file names its schedule and day(s).
- **Port, not a rewrite.** `workers/lib/schedule.ts` ports `rail`, `rail_times` and `bus_map` from `hhvs/transit.py`@285bb59, streaming the bus schedule (128 MB of `stop_times.txt`, 93 MB of `shapes.txt`) so a build fits a Worker: ~10 s of CPU, ~70 MB of heap. Built from the same two zips for 2027-01-12/16/17, all four match CDF's `bus_34.json`, `rail_34.json` (its NJ TRANSIT stations and lines) and `rail_times_34.json` exactly, every coordinate included (shapes are rounded as numpy rounds, stations and stops as Python does).
- **Additions to CDF's formats:** stations have `id` and `lines`; rail lines have `route` and `name`; files have `about`, `schedule`, `day`/`days` and `midday`. `bus-stops` has `cols` and `stops` as `[id, lon, lat, perHour, trips]`, `routes` (`short`, `name`, `trips`), and `patterns`: each route's distinct sets of stops where buses pick up (indices into `stops`) with how many buses make them, which is enough to count a region's routes and their buses as `hhvs transit` does, without the schedule.
- **Product 5** already existed: [`/data/routes.json`](https://njt.hccs.dev/data/routes.json) `routes[r].by_year[y].wk` (and `sat`, `sun`), 2018–2023, from the same workbook CDF's `bus_riders.json` was tidied from.
- **Service days:** the first week in both schedules whose Tuesday–Thursday, Saturday and Sunday each run their day of the week's most common set of services. Holidays run services of their own (Dec 24 and 31; rail's Jan 3 and 17), so this skips them without a holiday list. For the first build that's 2027-01-05/09/10.
- **Refresh:** hourly at :17, after the monitor stores new versions at :07; a run with nothing new reads `index.json` and stops.
- **PATH and PATCO** stay in CDF.

## Why

cars.dont.fit (CDF) shows, for every NJ region and elected official's district, how well homes are served by transit next to how many households do without a car. It also shows each station's train times, and an optional map layer of bus routes and stops. Today CDF builds all that itself (`hhvs transit`, `hhvs rail-times`, `hhvs bus-map` in `~/c/cdf/www/hhvs/transit.py`) from G2 bus and public rail GTFS zips that were downloaded by hand on 2026-12-18. That copy goes stale, and it duplicates what njt already archives (`static/…` in `specs/gtfs-archive.md`).

Ryan's direction (2026-12-21): NJ TRANSIT data should come from endpoints njt owns, the way officials come from electeds and crash numbers will come from crashes (`~/c/hccs/crashes/specs/region-stats-api.md`). njt serves statewide transit facts; CDF keeps only what's about homes and its own regions (Census blocks, distances, `juris` keys).

## Products

Each built from one archived schedule version (bus G2 + public rail), describing named service days, statewide. Served from `njt.hccs.dev` with CORS `*`, at a versioned path plus a `latest` alias, with the schedule `key`s and service days inside.

1. **Rail stations and lines** (CDF's `rail_34.json`): each station with name, coordinates, kind (`rail` / `light`), lines, and trains on the service day; each line's shapes (one per distinct run of stops, simplified). PATH and PATCO stations aren't in NJT's feeds; CDF adds those from its own `data/transit/stations.yml` unless njt wants them.
2. **Station timetables** (CDF's `rail_times_34.json`, ~320 KB): per station, for a weekday, Saturday and Sunday, departures by direction. A direction is a line's `direction_id`, merged across lines that mostly end at the same terminal (Newark Penn's "New York Penn" holds Northeast Corridor, Coast Line and Raritan Valley trains). Each departure carries its terminal, and each direction has the median ride to its main terminal. CDF's `transit.rail_times` is a working reference implementation.
3. **Bus map** (CDF's `bus_34.json`, 1.7 MB, ~300 KB gzipped): each route's distinct shapes (simplified) with its buses that day, and every stop with buses that day and buses an hour in the midday hours (9am–4pm). CDF's `transit.bus_map` is the reference.
4. **Bus stops for proximity analysis**: every stop with coordinates, buses that day, and midday buses an hour, so CDF can compute "homes within ¼ mile of a (frequent) stop" from it. (Could be the same file as 3.)
5. **Riders by route**: average weekday riders by route and year. njt's `/data/routes.json` has riders by route and month; CDF currently uses its own `data/transit/bus_riders.json`. One source, please, with the year(s) it covers.

## Details to agree on (as requested; see Outcome for what was decided)

- **Service days**: "an ordinary Tuesday–Thursday" in the schedule's span, avoiding holidays; plus the following Saturday and Sunday. Name them in the files.
- **Refresh**: on each new schedule version, or weekly; CDF can follow `latest`, or pin a version for reproducible builds.
- **Formats**: JSON for 1–3 (browsers fetch them directly); parquet is fine for 4–5 if njt prefers.
- **Terms**: CDF's sources page cites NJ TRANSIT's developer terms; njt's README already says how to credit the data. The files should carry the schedule's `key` and publication date so CDF can cite the version.

## What CDF does after

Replace `hhvs rail-times` / `hhvs bus-map` and the GTFS reading in `hhvs transit` with fetches of these, keeping CDF's own block-level proximity analysis and region joins.
