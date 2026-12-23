# Bus ridership

How many people get on and off NJ TRANSIT buses, by stop and by route, from files released under New Jersey's public-records law (OPRA). The originals are in HCCS's [Drive folder][drive].

| Release | Covers | Output |
|---|---|---|
| **Jersey City Stop Activity**, April 2025 pick (xlsx) | 24 routes, at 613 stops in Jersey City only | `stops.geojson`, `source: "jc-2025-04"` |
| **Ridership by Route and Stop**, April 2019 (3 PDFs) | 12 Newark-area routes (1, 13, 25, 27, 28, 29, 59, 70, 90, 250, 258, 375), end to end; only route 1 has stops in Hudson County (57) | `stops.geojson`, `source: "rt-2019-04"` |
| **NJT Bus Ridership 2018-2023** (xlsx) | 276 routes statewide, by month | `routes.json` |

**Don't add up or compare the two stop releases.** They cover different places and routes, so each stop has one point per release; filter on `source`. Neither covers the rest of Hudson County: there are no stop-level figures here for Hoboken, Union City, West New York, North Bergen or Bayonne.

## Outputs
- **`stops.geojson`**: average ons and offs per day. `wk` / `sat` / `sun` are ons + offs, with `_on` and `_off` beside them; `null` means the release has no figures for that day type. `routes` lists `{route, wk: [ons, offs], sat, sun}`. `name` and coordinates come from NJT's current schedule, `source_name` from the release. `town`, `street` and `at` are only in the 2025 release. `hudson` says whether the stop is in Hudson County. The top-level `meta` has each release's coverage, totals and unplaced stops.
- **`routes.json`**: `by_month` has each year's 12 monthly figures: average riders on a weekday, Saturday and Sunday, and the month's `total`. `by_year` is the plain mean of those averages, computed here.
- **`stops.csv`** and **`routes.csv`**: the same figures as flat tables, for spreadsheets. `stops.csv` has a row per stop and route (sum a stop's rows for its total); `routes.csv` a row per route and month, with `flag` marking the `excluded` and `suspect` months below. The stops with no coordinates are in neither file, so the 2019 release's totals there are 3,684 weekday ons + offs short of `meta`'s.

Someone who rides one bus counts twice in ons + offs: once getting on, once getting off.

## What's averaged
Each figure is for one kind of day: a `wk` figure averages weekdays only, `sat` Saturdays, `sun` Sundays.

- **`routes.json`:** all the days of that kind in the month. Most routes' weekday averages divide exactly by every weekday on the calendar, holidays included. In months with a weekday holiday, up to 4 in 10 divide by one or two fewer, which would fit routes that don't run on holidays.
- **2019 stops:** about 40 observed runs of each weekday trip and 7-8 of each weekend trip (the report's "Gross Trips" over its "Trips"). April 2019 had 22 weekdays, so this covers more than that one month, or counts something we don't understand yet.
- **2025 stops:** not stated. The file name says "April 2025 pick", and a pick is a schedule season, so it may cover more than April.

## Rebuild
```bash
ridership.py fetch       # source files → ../tmp/ridership/src, checked by sha256
ridership.py build       # needs `pdftotext` (poppler) and the schedules in ../tmp/gtfs; also writes the CSVs
ridership.py csv         # just the CSVs, from the JSON and GeoJSON
ridership.py top         # busiest stops; -S for streets
```

`build` stops with an error if a 2019 table drifts from its printed total, if ons + offs don't equal a 2025 row's total, or if the files' layout changes.

## Checks
- **2019:** all 64 route / direction / day tables match their printed totals to within 9 riders, which is rounding (each printed row is a whole number). Rows on two pages were compared by eye with the PDF.
- **2025:** ons + offs equal the printed total in every row, and all 1,185 rows with ridership were re-read from the raw XML and match. The file has no grand totals to check against.
- **Coordinates:** all 613 stops from 2025 joined on stop number, and all are in Hudson County. Stop names differ for 21: mostly spellings or landmarks, plus a few that now name a cross street nearby.
- **Route averages:** 94% of route-months agree with the workbook's own monthly totals to within 5% (leaving out the two flagged months below).

## Riders on board, street by street (Jersey City)
`corridors.py riders` turns the 2025 ons and offs into the number of riders on board on each Jersey City street segment, all day on an average weekday, and adds them to [`corridors.geojson`](../corridors/corridors.geojson) as `riders` (with `riders_routes`, `riders_at_least` and `riders_uncounted`). No modeling is needed: along each route's stops, riders on board after a stop are the riders before it, plus its ons, minus its offs.

```bash
ridership.py fetch                   # also gets the April 2025 schedule (below) into ../tmp/gtfs
../corridors/corridors.py riders     # after `corridors.py build`, which drops the riders; prints the checks below
```

### Method
1. **Stop order comes from the schedule in force when the counts were taken:** NJT's public bus GTFS of April 1, 2025 (service from March 31), as the [Wayback Machine][wb-gtfs] saved it on April 6. Its stop codes are the counts' stop numbers, including Journal Square's terminal stops (31731, 31732, 20883), which today's G2 schedule doesn't use. Every route and stop in the counts matches a stop that route served on Wednesday, April 9, 2025.
2. **Each stop's figures are per route, not per direction or branch**, so they're split among the stop patterns (trips with the same stops in the same order) that serve it. Ons go to the patterns that leave from the stop, in proportion to their trips. Offs go to the patterns arriving there, in proportion to the riders each brings. That depends on how offs were split upstream, so the split is repeated until it settles. Splitting offs by trips instead puts route 6's short Lafayette loop 100 riders below zero at Journal Square, and leaves its main branch with 80 still on board.
3. **Riders already on board at the city line aren't in the counts.** A bus that ends in Jersey City must arrive with exactly the riders who get off there and boarded outside, so that number is known. A bus that starts in Jersey City has none. A bus that passes through (routes 63, 64, 68, 85, and the 119's trips from Bayonne to New York) also carries riders who never get on or off in Jersey City. For those, the figure is the least that keeps the load from going negative, and segments they use are marked `riders_at_least`.
4. **Segments:** the riders of every pattern that crosses a segment's gate there are added up. A segment gets riders only if every counted bus crossing it is somewhere its load is known (in Jersey City, or between its last stop there and its next stop outside), and the counted routes run at least 90% of the 2025 buses crossing it. Past the city line, a known stretch can share the street with routes that weren't counted, such as in the Lincoln Tunnel, so those segments get none.

**Coverage:** 289 segments. Of the 248 in Hudson County with a counted stop within 150 m, 14 get no riders, all on streets that no counted bus used in April 2025 (today's routes 16, 22 and 120, and stubs of route 6 at the Bayonne line).

### Checks
`riders` prints these for each route and direction, and stops with an error if riders left on board at a terminus in Jersey City, or the most negative load anywhere, exceed both 15% of that direction's ons and 50 riders. Combined by route, weekday riders:

| Route | Ons | Offs | Carried in | Carried out | Left on at the end, each direction | Lowest load |
|---|---:|---:|---:|---:|---:|---:|
| 1 | 1,320 | 1,524 | 1,061 | 857 | 0 / 0 | 1 |
| 2 | 1,036 | 987 | 725 | 774 | 0 / 0 | 4 |
| 6 | 1,188 | 1,188 | 0 | 0 | −23 / +23 | −57 |
| 8 | 1,457 | 1,594 | 107 | 0 | 0 / −30 | 37 |
| 9 | 548 | 539 | 0 | 0 | −1 / +10 | 10 |
| 10 | 4,756 | 4,962 | 1,501 | 1,295 | 0 / 0 | 2 |
| 14 | 511 | 494 | 0 | 0 | −31 / +48 | 13 |
| 63 | 28 | 34 | ≥ 24 | ≥ 17 | 0 / 0 | 0 |
| 64 | 354 | 334 | ≥ 185 | ≥ 205 | 0 / 0 | 0 |
| 68 | 276 | 251 | ≥ 126 | ≥ 151 | 0 / 0 | 0 |
| 80 | 7,916 | 7,929 | 0 | 0 | +3 / −16 | −118 |
| 81 | 2,406 | 2,401 | 512 | 429 | +2 / +86 | 0 |
| 82 | 207 | 202 | 0 | 0 | +2 / +3 | 4 |
| 83 | 795 | 802 | 525 | 518 | 0 / 0 | 19 |
| 84 | 1,123 | 1,092 | 789 | 820 | 0 / 0 | 190 |
| 85 | 400 | 339 | ≥ 87 | ≥ 148 | 0 / 0 | 0 |
| 86 | 377 | 393 | 166 | 150 | 0 / 0 | 3 |
| 87 | 9,601 | 9,856 | 1,451 | 1,062 | +134 / 0 | 3 |
| 88 | 1,742 | 1,511 | 920 | 1,151 | 0 / 0 | 125 |
| 119 | 6,152 | 5,376 | ≥ 2,391 | ≥ 3,167 | 0 / 0 | −50 |
| 123 | 619 | 853 | 755 | 518 | 0 / +3 | 0 |
| 125 | 722 | 897 | 574 | 399 | 0 / 0 | 89 |
| 126 | 69 | 94 | 69 | 44 | 0 / 0 | 1 |
| 319 | 28 | 7 | 7 | 28 | 0 / 0 | 7 |

- **Every bus empties at the end of its route:** where a route starts and ends in Jersey City (6, 9, 14, 80, 82, and route 8 toward Bayonne), it ends within 31 riders of empty, except route 14 to Hudson Mall: 48 still on board, 20% of its 244 ons. Elsewhere, a terminus in Jersey City is what sets the riders carried in, so it's empty by construction; there the check is that the load never goes negative before it.
- **Ons and offs balance:** 43,631 ons and 43,659 offs in all. Routes wholly inside Jersey City balance within 4% (route 14) or better.
- **What comes in goes out:** a route's riders carried in one way roughly match those carried out the other (route 83: 525 in, 518 out; route 2: 725 and 774). Nothing forces this, so it's an independent check. The biggest gaps are the 87 (1,451 in, 1,062 out) and the 123 and 125 (about 1.4 to 1).
- **Negative loads** (route 6's −57, the 80's −118, the 119's −50) appear where one branch takes more of a shared stop's offs than it carries, and are offset by another branch ending with riders on board. Segments count them as zero.
- Two stops between Jersey City stops aren't in the counts, so they're taken as having no riders: 20610 (Central Ave at Hoboken Ave: routes 87, 88, 119) and 30232 (JFK Blvd east of Tonnelle Ave: 119).

### Limits
- **All day, weekdays only:** no peak and off-peak split, so riders per bus can't be read off the frequency map's periods.
- **Through riders are missing** where `riders_at_least` is set. On JFK Blvd that's the 119's riders from Bayonne to New York.
- **2025 riders on today's streets:** segments come from `corridors.py build`'s current schedule, and the counts' own routes decide what crosses them. Where routes changed since April 2025, a street can have riders but no buses today, or buses but no riders.

## Known gaps
- **45 of the 1,291 stops from 2019 aren't in today's schedules**, so they have no point. They hold 2.4% of that release's weekday ons + offs. Four are on route 1 in Jersey City or Kearny.
- **October 2018 averages are left out:** the workbook lists them against the wrong routes (route 94's row holds route 67's numbers). Its monthly totals are fine, and kept.
- **November 2019 averages run about 11% below the monthly totals** on nearly every route, and March 2020's don't match either, as ridership collapsed mid-month. Both are kept, and listed under `suspect`.
- **The 2019 stop counts and the workbook measure different things:** 2019 weekday boardings are 1-21% higher than the workbook's April 2019 averages for the same routes.
- **Route 80 looks high:** 7,916 weekday ons in Jersey City alone in April 2025, against 5,434 for the whole route in April 2023. The ridership may have grown, or the two may count differently.
- **Not extracted yet from the 2019 PDFs:** separate AM peak, midday and PM peak columns (trips, ons, offs), and the average and maximum number of riders on board at each stop. The three periods hold about 80% of route 1's weekday ons; the report doesn't say which hours they cover.
- 14 rows in the 2025 file list a stop with no route or ridership, and 20 stop numbers end in an unexplained `#` (dropped here).
- "April 2019" and "April 2025 pick" come from the file names; the files themselves don't give the period.

[drive]: https://drive.google.com/drive/folders/1IkeX8EOavWC1uUa1eHIIbVmE8i5tDuwE
[wb-gtfs]: https://web.archive.org/web/20250406120428/https://content.njtransit.com/sites/default/files/developers-resources/bus_data.zip
