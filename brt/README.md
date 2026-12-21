# Draft BRT lines

**A draft for discussion among HCCS volunteers, not a proposal.** Candidate bus rapid transit lines for Hudson County, picked from this repo's own data, shown at [`/brt`] (left out of the site's nav, and `noindex`).

- [`lines.yml`]: the lines. Each is one or more pieces of existing routes' busiest stop patterns (`route`, `direction`, optionally cut `from`/`to` a stop code), with a name, end labels, a color slot and a one-line rationale. Also the streets looked at and not drawn, with a note on each.
- [`brt.py`]`build`: reads `lines.yml`, the G2 schedule (`tmp/gtfs/g2/bus_g2.zip`, which must be the version [`corridors.geojson`] was built from) and Jersey City's stop counts ([`stops.geojson`]), and writes [`lines.geojson`]:
  - each line's geometry (the pieces' schedule shapes, cut between their stops and joined), streets, length, stopping buses an hour by period and direction, a quarter-mile midday profile, the routes along it and the share of its length each runs, and Jersey City riders of its main routes (those running at least 25% of it) at stops within 35 m;
  - stations about every 0.4-0.6 mi: the busiest stop in each stretch, by riders where they're counted (Jersey City) and by buses using it elsewhere;
  - for each street not drawn, its midday buses an hour and Jersey City riders.

```bash
brt/brt.py build   # ~35 s; rerunning gives a byte-identical lines.geojson
```

The site loads `lines.geojson` from one path, `/brt/lines.geojson` (served and copied into `dist/` by `www/vite.config.ts`), so the page and its data can be gated or moved together.

## Caveats

- Riders are Jersey City only (April 2025 average weekday ons + offs); Bayonne, Hoboken and North Hudson have no stop counts. Journal Square's terminal stop codes don't match the schedule's, so it shows no riders.
- Buses an hour are NJ TRANSIT's scheduled buses that stop, on the service day `corridors.geojson` uses; no private jitneys.
- Each line is drawn along one direction's path; where buses use different streets each way, only one is shown.

[`/brt`]: https://njt.hccs.dev/brt
[`lines.yml`]: lines.yml
[`brt.py`]: brt.py
[`lines.geojson`]: lines.geojson
[`corridors.geojson`]: ../corridors/corridors.geojson
[`stops.geojson`]: ../ridership/stops.geojson
