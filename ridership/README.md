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

Someone who rides one bus counts twice in ons + offs: once getting on, once getting off.

## What's averaged
Each figure is for one kind of day: a `wk` figure averages weekdays only, `sat` Saturdays, `sun` Sundays.

- **`routes.json`:** all the days of that kind in the month. Most routes' weekday averages divide exactly by every weekday on the calendar, holidays included. In months with a weekday holiday, up to 4 in 10 divide by one or two fewer, which would fit routes that don't run on holidays.
- **2019 stops:** about 40 observed runs of each weekday trip and 7-8 of each weekend trip (the report's "Gross Trips" over its "Trips"). April 2019 had 22 weekdays, so this covers more than that one month, or counts something we don't understand yet.
- **2025 stops:** not stated. The file name says "April 2025 pick", and a pick is a schedule season, so it may cover more than April.

## Rebuild
```bash
ridership.py fetch       # source files → ../tmp/ridership/src, checked by sha256
ridership.py build       # needs `pdftotext` (poppler) and the schedules in ../tmp/gtfs
ridership.py top         # busiest stops; -S for streets
```

`build` stops with an error if a 2019 table drifts from its printed total, if ons + offs don't equal a 2025 row's total, or if the files' layout changes.

## Checks
- **2019:** all 64 route / direction / day tables match their printed totals to within 9 riders, which is rounding (each printed row is a whole number). Rows on two pages were compared by eye with the PDF.
- **2025:** ons + offs equal the printed total in every row, and all 1,185 rows with ridership were re-read from the raw XML and match. The file has no grand totals to check against.
- **Coordinates:** all 613 stops from 2025 joined on stop number, and all are in Hudson County. Stop names differ for 21: mostly spellings or landmarks, plus a few that now name a cross street nearby.
- **Route averages:** 94% of route-months agree with the workbook's own monthly totals to within 5% (leaving out the two flagged months below).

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
