# Archiving NJT GTFS and GTFS-RT

**Status:** Phase 1 ([`workers/`](../workers)) is live; the archive starts 2026-12-19 20:40 UTC. Of Phase 3, bus movement for the site's replay (`derived/tracks/`) is built; the rest of Phases 2-4 is not started.

## Why

NJT's Developer API is real-time only. Every day we don't capture is lost for good. The static schedule is regenerated at least daily, and real-time trip IDs mean nothing without the static version they reference. An archive would support:
- Speeds, bunching and headways on Hudson corridors (JFK Blvd, Bergen Ave, Kennedy Blvd, Palisade Ave): the evidence base for the Hudson BRT / rapid-bus map.
- On-time performance and delays by route, stop and time of day.
- Cancellations by route, and their stated reasons (alerts say e.g. "will not operate due to operator availability").
- Crowding: `occupancy_status` is set on about 98% of vehicles.
- Schedule history: service cuts and changes, diffed across static versions.

## Feed facts (measured 2026-12-18, about 5:30pm ET)

All three real-time feeds are `FULL_DATASET` snapshots from `pcsdata.njtransit.com/api/GTFSG2/*`, sharing one token.

| Feed | Size per pull | Entities | Header timestamp advances every | zstd-19 (one) | zstd-19 marginal, consecutive pulls |
|---|---|---|---|---|---|
| vehicles (`getVehiclePositions`) | 119 KB | ~1,670 | ~16 s | 28 KB | ~9 KB |
| trips (`getTripUpdates`) | 5.0 MB | ~2,200 trips, ~98.5k stop-time updates | ~18 s | 950 KB | ~180 KB (30 s apart) |
| alerts (`getAlerts`) | 42 KB | 200 | ~15 s, or not for an hour+ (see below) | 2.2 KB | ≈0 |
| static G2 (`getGTFS`) | 59.6 MB zip | n/a | `feed_version` e.g. `20261218-1523-B` | n/a | n/a |

- **No compression on the wire.** The server ignores `Accept-Encoding: gzip`, so every trips pull moves 5 MB.
- **Vehicles:**
  - Each vehicle has lat/lon only: no bearing, speed or current stop.
  - Each has its own `timestamp`, about 14 s behind the header's.
  - Each has `trip_id`, `route_id` and `start_time`, and `occupancy_status` on about 98%.
  - At midnight (Eastern) the feed can drop buses that are still on a trip: 210 of 275 vanished between 23:59:53 and 00:00:09 on the night of 2026-12-19, the only night checked so far.
  - In the Lincoln Tunnel and some other places, a bus repeats its last position for up to several minutes, then leaps to where it really is.
- **Trips:**
  - Each stop-time update has `arrival`/`departure` `{time, scheduled_time, delay}`.
  - **Stops already passed mostly stay listed with frozen times.** Over 3 minutes: 22,322 unchanged, 270 changed, 3,092 dropped. Observed stop times must therefore be the last value seen across snapshots, not read from one snapshot.
  - Cancelled trips have `schedule_relationship = CANCELED` and no stop updates: 9 at the time of measurement.
  - Some `stop_id`s have suffixes (`26229-321`), probably bays or gates.
- **Alerts:**
  - `header_text` is the route number; `description_text` holds the content.
  - Entity IDs repeat within a snapshot.
  - The header timestamp isn't a freshness signal: it advanced every ~15 s on Friday evening, but was 84 min old on a good response on Saturday 2026-12-19 (5 alerts). Judge this feed by whether polls succeed.
- **IDs refer to the G2 static feed, not the public `bus_data.zip`.** RT trip IDs match 0% of the public zip and 100% of G2.
  - In G2, `route_id` is the short name (`87`, `HBLR`, `NLR`), and `stop_id` is the `stop_code` that OPRA's "Stop Num" uses.
  - G2 also covers HBLR, Newark Light Rail (NLR) and AC Rail.
  - G2 `block_id` is empty.
  - G2 `trip_id`s probably change between versions: verify this. Cross-day analysis then needs a stable trip key, e.g. `(route_id, direction_id, service_date, start_time)`.
- **Tokens last about 24h,** and logging in again doesn't invalidate earlier ones, so `api.py` and the Workers don't interfere. The docs state no rate limits for the bus apps.

## Lessons adopted from ctbk and awair

ctbk's GBFS archive (`~/c/hccs/ctbk/gbfs/`) and awair (`~/c/awair`) both solve "poll a real-time source forever." Adopt these from day one:

1. **Raw data is the archive; derived data must be rebuildable.** Keep lossless originals in a private prefix, separate from public derived data (awair `specs/s3-to-r2-migration.md`).
2. **Keep the cron poller trivial: fetch and write, nothing else.** Writing parquet inside the poller tick correlated with about 10% of cron ticks being dropped (`ctbk/gbfs/worker/src/index.ts` header comment). Do derived work elsewhere.
3. **Key by the feed's own timestamp** (`FeedHeader.timestamp`), and also record `polled_at` (in each object's metadata and in the tick log, so it survives bundling). Sample faster than the feed updates and write only when the timestamp changes. ctbk keyed by poll time first, and fixing that needed a full history rebuild (`ctbk/specs/lu-attribution.md`).
4. **Write a heartbeat at the start of every tick.** A heartbeat without data means the fetch failed. No heartbeat means Cloudflare skipped the cron, which happens for about 1–4% of minutes in ctbk.
5. **Build heavy outputs on Lambda; serve from Workers.** Workers have 128 MB of memory and CPU limits. ctbk's OOMs and multipart crashes are in `ctbk/specs/avail-v3-lambda-cascade.md` and `avail-v3-cascade-oom-fix.md`.
6. **Never insert high-frequency data row by row into a database.** ctbk's per-minute D1 cache cost about $100/mo (`ctbk/specs/gbfs-r2-only.md`). If D1 is used at all, it caches R2 and is never the source of truth.
7. **Settle prefixes once.** ctbk's v2→v6 sequence and storage renames cost a cleanup pass (`ctbk/specs/deversion-clean-slate.md`).
8. **Never treat a 404 or failed read as "empty."** Use conditional writes (R2 returns 412) so retries are idempotent.
9. **Alert only on state changes, after consecutive failures.** ctbk does this in Slack via `@rdub/thrds` (`gbfs/api/src/alerts.ts`); awair does it via Pushover (`cfw/monitor`).
10. **Keep secrets in `wrangler secret`, not in plaintext Lambda env vars.** Awair's plaintext vars end up in CloudFormation templates.
11. **Make cron fetches from the US.** Cloudflare can run a cron anywhere, and placement settings don't apply to crons. In September 2026 ctbk's ran in Asia, where Lyft's feed lags, and lost 51-87 minutes of data a day until fetches went through a US-placed Worker (ctbk commit `d2e9da6a`).

## Design

The bucket and the token's KV namespace are declared in [`infra/`](../infra) (Pulumi). Worker code, crons and bindings are deployed by wrangler.

### Storage: R2 bucket `njt` (HCCS Cloudflare account, alongside `ctbk`)

```
heartbeat/{YYYY-MM-DD}/{HH-MM}.txt             # first write of every poller tick
wal/{feed}/{YYYY-MM-DD}/{HHMMSS}Z-{sha8}.pb    # raw bytes, named by header timestamp (UTC)
ticks/{YYYY-MM-DD}/{HH-MM}.json                # last write of every tick: each sample's polled_at, header_ts, outcome
static/bus-g2/{feed_version}.zip               # every distinct G2 static version
static/bus-public/{last_modified}-{etag}.zip   # public bus_data.zip, on change
static/rail-public/{last_modified}-{etag}.zip  # public rail_data.zip, on change
history/{YYYY-MM-DD}.json                      # per hour: minutes expected/captured/missed; polls, errors and bytes per feed
state/...                                      # latest health snapshot, alert state, static-check state
raw/{feed}/{YYYY-MM-DD}/{HH}.tar.zst           # (Phase 2) permanent hourly bundles of WAL objects (lossless)
derived/tracks/v1/{YYYY-MM-DD}/{HH}.bin.gz      # bus movement, for the site's replay (rebuildable)
derived/{table}/{YYYY-MM-DD}.parquet           # (Phase 3) rebuildable; candidates for public release
```

The content hash in WAL names means two different payloads stamped with the same second can't overwrite each other (NJT's responses name a backend in `x-served-by`, so there may be several), while a rewrite of the same payload is harmless.

A WAL object can land in an **earlier** date or hour than when it was polled, because of `alerts`' old header timestamps. Compaction must allow for late arrivals.

**Bundles are tar files compressed with `zstd --long`.**
- Any machine can read them (`tar --zstd -xf`), and they keep each snapshot's name (its header timestamp) and order.
- The long window exploits the redundancy between consecutive snapshots, which the marginal-size column above shows: about 4× better than compressing each snapshot separately.
- WAL objects are deleted only after their hour's bundle has been written and verified (re-read, member count and hashes), plus a grace period of a few days.

### Collector: Worker `njt-poller`, cron `* * * * *`

Modeled on ctbk's `gbfs/worker`. Each tick:
1. Writes the heartbeat.
2. Samples for a minute. An object is written only when the feed's entities have changed.

   | Feed | Polled every | Captures |
   |---|---|---|
   | vehicles | 10 s | every version (NJT re-stamps it every ~16 s; polling faster than that avoids skipping any) |
   | trips | 60 s | about every third version |
   | alerts | 60 s | every content change that lasts a minute |

   Full-rate trips would pull up to about 24 GB a day from NJT. Stops already passed persist for minutes, so 60 s loses little. Changing a rate is one number in `poller/index.ts`.
3. Writes the tick record: for every sample, `polled_at`, `header_ts`, size, and `written` / `unchanged` / `error`.

That's about 11.5k requests a day, against NJT's limit of 100k. NJT calls go through `njt-fetch`, a tiny Worker pinned to us-east-1, and every sample records the Cloudflare location that reached NJT (from its `cf-ray` header). The API token is shared through KV, and renewed with the `NJT_API_USERNAME`/`NJT_API_PASSWORD` secrets when NJT rejects it (at most one login per tick).

### Static snapshots, health and alerts: Worker `njt-monitor`

A separate Worker, so that none of this can slow the poller down.

**Static snapshots, hourly.** This was going to be a GHA job, but GHA schedules have been unreliable for us, and the 60 MB zip turns out to fit a Worker:
- NJT sends `Content-Length`, so the zip streams straight to R2 without being held in memory.
- `feed_info.txt` sits ~2 KB into the zip, so `feed_version` is known almost immediately, and the download is cancelled if we already have that version. A check with nothing new takes about half a second.
- The public zips work the same way, using their `Last-Modified` and `ETag`.

### Bus movement: Worker `njt-tracks`, hourly

Three minutes past each hour, it turns the last hour's `vehicles` snapshots into one file that a browser can animate ([`workers/lib/tracks.ts`](../workers/lib/tracks.ts) has the format).
- It splits a bus's path where it went quiet for over 2.5 minutes, spreads tunnel leaps over the time GPS was frozen, drops stray points, and drops points that playback would pass within 10 m of anyway.
- It's small enough for a Worker, unlike trip updates: 25-400 KB an hour on the first weekend, from 1-15 MB of snapshots. At about a weekday rush hour's 2,000 buses, it needs ~20 MB of memory.
- It catches up on hours missed in the last 48, up to three per run.
- Each file's `buses` metadata has the average number of buses on the road in each five minutes, so the site can draw its timeline from one listing.

This follows ctbk's ride animation ([`ride-animation.md`](https://github.com/hudcostreets/ctbk.dev/blob/main/specs/ride-animation.md)): time-sorted binary files with a lead-in, drawn by deck.gl's `TripsLayer`. The buses report where they are, so there are no routes to infer.

### Compaction and derived tables: a Python CLI, scheduled daily

The CLI is `njt compact <date>` and `njt derive <date>`. A day of trips is several GB of WAL, too much for a Worker. Run it on Lambda with an EventBridge schedule, as awair does, rather than on a GHA schedule. Derived tables, one parquet file per service date:

| Table | Grain | Columns (sketch) |
|---|---|---|
| `vehicles` | vehicle × vehicle timestamp (deduplicated) | `vehicle_ts`, `vehicle_id`, `trip_id`, `route_id`, `start_time`, `lat`, `lon`, `occupancy`, `feed_version` |
| `stop_times` | trip × stop_sequence | `stop_id`, `sched_arr`/`sched_dep`, `last_pred_arr`/`last_pred_dep` (last value seen at or after passing), `first_seen`, `last_seen`, `n_obs` |
| `trips` | trip × service date | `route_id`, `direction_id`, `start_time`, `schedule_relationship`, `first_seen`, `last_seen`, `canceled_first_seen` |
| `alerts` | distinct alert content | `alert_id`, `route_ids`, `active_period`, `text`, `first_seen`, `last_seen` |

Every row carries the `feed_version` that was in effect, so it joins to the right static snapshot. Analysis-ready datasets built from these (e.g. segment speeds) can be tracked with DVX if useful. ctbk kept its GBFS data outside DVX, and the raw archive should stay outside it here too.

### Monitoring

- `njt-monitor` recomputes a health snapshot every 5 min and serves it at `/health`: the last completed tick, minutes missing in the last hour (skipped by Cloudflare vs. died partway), per-feed freshness and errors, and the latest version of each static feed.
- It posts to Slack `#njtransit-data` (`C0CU1URGTD3`) after two bad evaluations in a row, and replies in the same thread when the problem resolves:
  - No completed tick for 8 min.
  - 6 or more of the last 60 minutes missing.
  - Vehicles or trips more than 6 min old, or no successful alerts poll for 6 min.
  - A static source not successfully checked for 6 h.
- At four minutes past each hour it totals the hour into `history/`, catching up on up to 6 missed hours per run. The site's `/health` page ([`www/`](../www)) draws the last 14 days of these.
- **Gap:** nothing watches `njt-monitor` itself. Its `/health` `computed_at` going stale is the signal, for a watchdog like ctbk's, ideally from [`tk`](https://github.com/hudcostreets/tk), the shared toolkit.

## Cost (rough estimates)

- **R2 storage:**
  - Bundles: vehicles about 50 MB/day, trips about 250–400 MB/day (sampled every 60 s), alerts under 5 MB/day.
  - Static: G2 is about 60 MB per version, so ≥22 GB/yr if it changes daily. Storing it as diffs could shrink that later; pyrmts' `multiscan` encoder fits near-duplicate snapshots.
  - Total: about 0.4–0.5 GB/day, or 150–180 GB/yr. That's about $2.50/mo after year one, growing about $2.50/mo each year.
- **R2 WAL, transient:** about 8 GB/day (mostly trips) × a 2–3 day grace period, so under $0.50/mo.
- **R2 operations:** about 10k Class A operations a day, roughly 300k a month, shared with ctbk under the 1M/mo free tier, then $4.50/M.
- **Workers:** already on the HCCS Paid plan (ctbk); one cron and about 30 subrequests a minute is negligible.
- **Load on NJT:** about 8 GB/day pulled from NJT, almost all of it trip updates. That's the main reason not to sample trips at full rate without asking.

## Phases

1. **Collector and static snapshots to R2, with health checks and alerts.** Done: live since 2026-12-19.
2. **Compaction and WAL cleanup.** WAL can pile up safely for a while, so this can follow Phase 1 by a week or two.
3. **Derived parquet and first analyses:**
   - Speeds and bunching on Hudson corridors.
   - Cancellations by route and reason.
   - Occupancy by route and hour.
   - Schedule diffs between static versions.
4. **Extensions:**
   - Rail GTFS-RT (`raildata` `GTFSRT`, 10 token requests a day, real-time calls unlimited).
   - Backfill public `bus_data.zip` history from [Transitland's archive][tl-bus] (100+ versions).
   - pyrmts pyramids plus a frontend, if we want a live dashboard rather than one-off analyses.

## Terms of use

NJT's [developer terms][njt-terms] (undated; read 2026-12-19) allow this plan:
- Developers may "download and host the Data on the developer's or a third party's server" and make it available to others. No retention limit is stated.
- **At most 100,000 requests a day** without written consent.
- **Use the data as-is**, without modifying or deleting any of it (using a subset is fine). The raw archive keeps NJT's exact bytes. Derived tables should be labelled as our analysis, not as NJT's data. The terms don't mention derived analyses either way.
- Anything we publish must be served from our servers, never straight from NJT's. It may say the data was obtained from NJT, but must not imply that NJT licenses it, or that it's accurate, complete or timely. If it's more than a minute old, it must say it may not be real-time.
- NJT can cut off access at any time, for any reason. Nothing requires deleting stored data if that happens.

## Decisions

- **Repo:** [hudcostreets/njt](https://github.com/hudcostreets/njt), public since 2026-12-20. The raw archive is readable through the [site](https://njt.hccs.dev/files); `state/` isn't.
- **Scheduling:** Workers (and Lambda for heavy jobs), not GHA.
- **Sampling:** vehicles at every version; trips and alerts every minute to start.
- **Alerts:** `#njtransit-data`.

## Open questions

1. **Static cadence:**
   - The public bus zip changes about twice a month: 10 versions between 2026-07-09 and 2026-12-09, 1 to 34 days apart ([Transitland][tl-bus]).
   - G2 is a separate, rolling build: `20261218-1523-B` covers only 2026-12-18 to 2027-01-17, so it must be rebuilt at least monthly. How often it really changes, and whether `trip_id`s change with it, will show in the archive.
   - A check that finds nothing new costs almost nothing, so start hourly and slow down once the pattern is clear.
2. **Bundles or permanent WAL:** ctbk kept per-minute JSON for a long time (about 780k objects), and now deletes it after 90 days. Bundles are about 4× smaller and leave fewer objects, but add a compaction step that can fail.
[njt-terms]: https://developer.njtransit.com/terms/
[tl-bus]: https://www.transit.land/feeds/f-dr5-nj~transit~bus
