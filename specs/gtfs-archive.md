# Archiving NJT GTFS and GTFS-RT

**Status:** Phase 1 ([`workers/`](../workers)) is live; the archive starts 2026-12-19 20:40 UTC. Of Phase 3, bus movement for the site's replay (`derived/tracks/`) is built, and hourly tables of trip updates and alerts (`njt-tables`, [Tables](#tables)) are live since 2026-12-21; the rest of Phases 2-4 is not started.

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
  - At midnight (Eastern) the feed often drops buses that are still on a trip, within one poll. In the raw snapshots (`wal/vehicles/`), between the last before 05:00:00 UTC and the first after it:
    - Nights of Dec 19, 20, 23, 24, 25 and 26: 210 of 275, 156 of 199, 113 of 286, 192 of 266, 141 of 193 and 196 of 262 vanished.
    - Dec 21 and 22: 1 of 278 and 3 of 278.
    - Of those that came back within 30 minutes (35 to 66 a night), none was on the trip it had before midnight: they reappear only on their next trip.
    - `trip.start_date` is empty on every vehicle.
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
wal/{feed}/{YYYY-MM-DD}/{HH}.tar.zst           # an hour over 3 days old: its snapshots in one bundle, which replaces them (lossless)
ticks/{YYYY-MM-DD}/{HH-MM}.json                # last write of every tick: each sample's polled_at, header_ts, outcome
static/bus-g2/{feed_version}.zip               # every distinct G2 static version
static/bus-public/{last_modified}-{etag}.zip   # public bus_data.zip, on change
static/rail-public/{last_modified}-{etag}.zip  # public rail_data.zip, on change
history/{YYYY-MM-DD}.json                      # per hour: minutes expected/captured/missed; polls, errors and bytes per feed
state/...                                      # latest health snapshot, alert state, static-check state
derived/tracks/v1/{YYYY-MM-DD}/{HH}.bin.gz      # bus movement, for the site's replay (rebuildable; `rev` metadata is the builder's)
derived/shapes/v1/{bus version}.json.gz        # each G2 bus schedule's route shapes and each trip's shape, for bus movement (`njt-schedule`; rebuildable)
derived/{table}/v1/{YYYY-MM-DD}/{HH}.parquet   # trips, stop_times, predictions, alerts (rebuildable; candidates for public release)
derived/schedule/v1/{bus}_{rail}_r{rev}/{name}.json   # statewide schedule products (`njt-schedule`; rebuildable; `rev` is the builder's), and `index.json` listing builds
```

The content hash in WAL names means two different payloads stamped with the same second can't overwrite each other (NJT's responses name a backend in `x-served-by`, so there may be several), while a rewrite of the same payload is harmless.

A WAL object can land in an **earlier** date or hour than when it was polled, because of `alerts`' old header timestamps. On 2026-12-29 the longest gap between a snapshot's name and its writing was 82 s (trips), 66 s (vehicles) and 40 s (alerts); alerts headers can be an hour or more stale. Bundling waits 3 days.

### Compaction: Worker `njt-compact`, every 15 minutes

<a id="compaction"></a>Each hour of a feed's snapshots, once it's 3 days old, becomes one bundle beside them, `wal/{feed}/{YYYY-MM-DD}/{HH}.tar.zst`, and the snapshots are deleted. Code: [`workers/lib/bundle.ts`](../workers/lib/bundle.ts) (format), [`workers/compact/`](../workers/compact) (the Worker), [`workers/lib/wal.ts`](../workers/lib/wal.ts) (reading either).

**A bundle is a tar of the hour's snapshots, in key order, compressed with zstd.**
- Any machine can read one (`zstd -dc 16.tar.zst | tar -xf -`), and it keeps each snapshot's name and bytes.
- Each file's pax header keeps the rest of what R2 knew of it: when it was written (`mtime`, to the millisecond), its `customMetadata` (`SCHILY.xattr.user.r2.polled_at`, `….header_ts`), its content type (`SCHILY.xattr.user.mime_type`) and its SHA-256 (`SCHILY.xattr.user.sha256`). `tar --xattrs -xf` restores them as extended attributes.
- The same snapshots always make the same bytes.

**zstd level 19, an 8 MB window with long-distance matching, chain log 22, hash log 21, plus a checksum.** Consecutive snapshots barely differ, so what matters is that zstd sees them in time order, with a window reaching back past one or two trip-update snapshots (3.5–5 MB each). Measured on 2026-12-29 (M3, native zstd 1.6):

| Hour (UTC) | Snapshots | Bundle | Ratio | CPU to bundle | To read back and check |
|---|---|---|---|---|---|
| trips 16 (midday) | 60, 203.6 MB | 6.94 MB | 29.3× | 18.4 s | 0.4 s |
| trips 22 (evening rush) | 59, 303.8 MB | 12.98 MB | 23.4× | 35.2 s | 0.6 s |
| vehicles 16 | 226, 13.3 MB | 1.02 MB | 13.0× | 4.0 s | 0.1 s |
| alerts 16 | 23, 29 KB | 2.6 KB | 11.1× | <0.1 s | <0.1 s |

How the choice was made, on trips hour 16:
- gzip per snapshot: 3.7×.
- Order matters most: zstd -19, with its default 8 MB window, gives 30.1× on the snapshots in time order, and 13.3× in the order a directory listed them.
- Then level: -3 gives 3.8×, and still only 11.0× with a 128 MB window.
- Past 8 MB, a bigger window adds little: at -19 with long-distance matching, 4 MB gives 29.7×, 8 MB 30.5×, 32 MB 31.3×.
- A Worker has 128 MB. The compressor at -19 with a 32 MB window took 144 MB on its own; with an 8 MB window and the trimmed tables, 47 MB (29.2×, vs 30.5× untrimmed). Chain log 21 and hash log 20 would take 35 MB but give only 22.8×. A reader needs ~9 MB for an 8 MB window.
- Levels 17–18 save little time: -18 gave 27.1× in 18.8 s.

**Where it runs: a Worker.** `node:zlib` has zstd natively in Workers with `nodejs_compat`, with every parameter above, so there's no wasm and no R2 credentials outside Cloudflare. A weekday rush hour of trip updates takes ~35 s of CPU (the cron's limit is 300 s). A run bundles hours oldest first, across feeds, until it has read 500 MB of snapshots.

**Safety.**
- A bundle is written whole (one `put`), then read back from R2. The snapshots are deleted only if every one is in it, in order, with the same size, SHA-256, write time, metadata and content type.
- Stopped at any point, it leaves the snapshots: an hour with both a bundle and snapshots (stopped before deleting, or a snapshot that came late) is bundled again with everything in either, and two different copies of one snapshot stop it.
- Where it got to is kept in `state/compact.json`. A failed hour, or one where three runs stopped partway (out of memory or CPU), stops its feed and says why there, until the note is removed.
- It moves on from hours it has done, so a snapshot arriving in an hour already bundled stays single (readers merge it in) until that hour is passed again, e.g. by removing `next` from the state.
- Readers (`njt-tables`, `njt-tracks`) read bundled and single snapshots alike; the bundle wins when both have one. The live map (`www`) reads only the last five minutes.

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
- It moves each trip's reports onto the trip's route shape, with the shape's corners between them, so a bus turning a corner follows the streets instead of cutting across ([`workers/lib/shapes.ts`](../workers/lib/shapes.ts)). Reports more than 35 m from the shape, or two in a row more than 15 m from it (a detour, a bus terminal's lanes, a road beside the shape's), stay where they were. The shapes come from `derived/shapes/`, which `njt-schedule` builds for each G2 bus version (about 0.5 MB gzipped; the newest missing one each hour); an hour uses the version stored by its end, falling back to the others for trips it lacks. Snapping adds ~25% to the files.
- Each file's `rev` metadata is the builder's (`TRACKS_REV`); files from an older one are built again, oldest first, within the 48 hours it catches up on.
- It's small enough for a Worker, unlike trip updates: 25-400 KB an hour on the first weekend, from 1-15 MB of snapshots. At about a weekday rush hour's 2,000 buses, it needs ~20 MB of memory.
- It catches up on hours missed in the last 48, up to three per run.
- Each file's `buses` metadata has the average number of buses on the road in each five minutes, so the site can draw its timeline from one listing.

This follows ctbk's ride animation ([`ride-animation.md`](https://github.com/hudcostreets/ctbk.dev/blob/main/specs/ride-animation.md)): time-sorted binary files with a lead-in, drawn by deck.gl's `TripsLayer`. The buses report where they are, so there are no routes to infer.

### Tables: Worker `njt-tables`, hourly

<a id="tables"></a>Eleven minutes past each hour, it turns the last hour's trip updates and alerts into four parquet files, `derived/{table}/v1/{YYYY-MM-DD}/{HH}.parquet` (UTC hour). The code is [`workers/lib/tables.ts`](../workers/lib/tables.ts) (the tables), [`lib/parquet.ts`](../workers/lib/parquet.ts) (writing them) and [`workers/tables/`](../workers/tables) (the Worker).

**Why a Worker, not the daily Python CLI on Lambda this section first planned:** trip updates turned out to fit in one, an hour at a time, which adds no cloud infrastructure.

| | Snapshots | Tables | |
|---|---|---|---|
| Fri 2026-12-19, 4-5pm ET | 60, 179.5 MB (max 3.0 MB each) | 2.91 MB | 62× |
| Sat 2026-12-20, whole UTC day | 1,440, 2,313 MB (11-144 MB an hour) | 33.0 MB | 70× |

- Decoding is streaming, one snapshot at a time: ~37 MB/s in Node, so an hour of a Friday rush takes ~8 s of CPU (the Worker's limit is set to 300 s, as for `njt-tracks`). In local `workerd` (`wrangler dev --test-scheduled`) the whole hour took 8.2 s.
- What it keeps is small: the Friday hour's tables need a 35 MB heap (they pass under a 48 MB cap), plus up to six snapshots in flight (≤18 MB). Workers have 128 MB.
- At most three missed hours are built per run, within the last 7 days; hours with no trip snapshots are skipped. `trips` is written last, so its file marks an hour as done.
- `cd workers && pnpm tables:local 2026-12-20T00 [2026-12-20T23]` builds the same files on a laptop from the public archive (`/api/files`), caching snapshots under `tmp/archive/` and writing `tmp/derived/`. The Worker's files match it row for row.

**Format:** parquet, written by [hyparquet-writer] (pure JS, as in ctbk's compactor), snappy-compressed, row groups of 100k rows, with integer columns delta-encoded. Times are epoch seconds stored as INT32 with converted type `UINT_32` (good until 2106; INT64 would need `BigInt`s in JS). pyarrow, pandas, DuckDB and [hyparquet] all read them. Each file's key-value metadata has `hour`, `trip_snapshots` and `alert_snapshots`.

| Table | One row per | Columns |
|---|---|---|
| `trips` | trip × start date seen in the hour | `trip_id`, `start_date`, `route_id`, `vehicle`, `first_seen`, `last_seen`, `n_obs`, `canceled_first`, `canceled_last`, `rel`, `delay`, `feed_version` |
| `stop_times` | trip × stop seen in the hour | `trip_id`, `start_date`, `stop_sequence`, `stop_id`, `rel`, `sched`, `time`, `dep_sched`, `dep_time`, `first_seen`, `last_seen`, `changed_at`, `n_obs` |
| `predictions` | change to a stop's predicted time | `trip_id`, `start_date`, `stop_sequence`, `ts`, `time` |
| `alerts` | alert (by ID and text) in effect during the hour | `alert_id`, `routes`, `stops`, `trips`, `active_start`, `active_end`, `periods`, `cause`, `effect`, `header`, `description`, `url`, `from`, `until` |

- **`trips`**: `rel` and `delay` are the last seen (`rel` 3 = `CANCELED`); `canceled_first`/`canceled_last` bound the snapshots that said it was cancelled. `vehicle` is the last label seen. A cancelled trip has no stops. NJT's trip descriptors have no `direction_id` or `start_time`; those come from the schedule.
- **`stop_times`**: the last prediction made for each stop (`time`, and `sched` from the feed's own `scheduled_time`). Once a stop is passed NJT keeps listing it with its time frozen, so for a passed stop `time` is when the bus got there; `changed_at` is when it last moved. `rel` 2 (`NO_DATA`) stops have no times. `dep_*` are set only where the departure differs from the arrival, which so far is never. Sorted by trip, then stop sequence.
- **`predictions`**: a row whenever a stop's predicted time first appears or changes, so a stop's rows trace its prediction converging on the real arrival. Snapshots repeat about two thirds of what they say (Friday's hour: 3.48M stop observations, 1.15M changes); the per-stop predictions are a model of NJT's, not schedule plus the trip's delay. Sorted by trip, stop sequence, then `ts`.
- **`alerts`**: alerts are placed by when we polled them, because the feed's header time can be over an hour stale (the trip tables use the header time). `from` is when it first appeared, but not before the hour, and `until` is when a later poll first lacked it, or null if it lasted past the last poll of the hour. An ID whose text changes starts a new row. `routes`/`stops`/`trips` are comma-joined; NJT names only routes, and sets `cause` 1 and `effect` 8 (both "unknown") on every alert. The poller stores the feed only when it changes, so each hour also reads the last snapshot before it, up to 24 h back, to know what was already in effect.
- **`feed_version`**: the latest G2 version stored (`static/bus-g2/`) at or before the trip's last sighting, else the earliest. A new version is stored up to an hour after NJT publishes it, so trips in that hour can carry the previous one.
- **Spot checks** on Sat 2026-12-20 (UTC): 10 trips were cancelled, three of them on the 551. Trip `27048071`, the 2:20pm 551 from the PPA Bus Terminal in Philadelphia, was listed as cancelled from 1:50 to 3:54pm ET; alert 58705, from 1:30pm, said that departure "will not operate due to operator availability". Trip `26750089`'s prediction for its stop 18 (scheduled 3:01:44pm) moved from +3.5 min at 2:21pm to +16.2 min, and froze at 3:17:55pm when the bus got there.
- An independent rebuild of the Friday hour with Google's protobuf bindings and pyarrow matches all three trip tables row for row ([`workers/scripts/verify_tables.py`](../workers/scripts/verify_tables.py)). The tests in [`workers/test/tables.test.ts`](../workers/test/tables.test.ts) use real snapshots cut down to three trips and four alerts, with expectations from the same bindings ([`workers/test/fixtures/`](../workers/test/fixtures)).

Not built yet:
- A `vehicles` table (positions with `occupancy_status`, deduplicated): positions are already compacted for the replay (`derived/tracks/`), but without occupancy.
- Daily rollups by service date. An hour's files are small enough that readers can concatenate them; a trip that spans hours has a row in each.

Analysis-ready datasets built from these (e.g. segment speeds) can be tracked with DVX if useful. ctbk kept its GBFS data outside DVX, and the raw archive should stay outside it here too.

[hyparquet-writer]: https://github.com/hyparam/hyparquet-writer
[hyparquet]: https://github.com/hyparam/hyparquet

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
  - Bundles, projected from 2026-12-29's sizes hour by hour and the ratios measured ([Compaction](#compaction)): trips about 170 MB/weekday (4.4 GB of snapshots), vehicles about 25 MB, alerts about 2 MB; about 0.2 GB a weekday and 0.1 GB a weekend day, so about 5–6 GB a month, against about 125 GB a month of snapshots.
  - Static: G2 is about 60 MB per version, so ≥22 GB/yr if it changes daily. Storing it as diffs could shrink that later; pyrmts' `multiscan` encoder fits near-duplicate snapshots.
  - Total: about 0.4–0.5 GB/day, or 150–180 GB/yr. That's about $2.50/mo after year one, growing about $2.50/mo each year.
- **R2 WAL, transient:** about 4.7 GB a weekday (mostly trips) × the 3 days before bundling, so about 14 GB at a time.
- **Compaction:** about 10 Class A operations an hour (a listing, a bundle and the state for each feed), and one read of each snapshot (Class B). About 12 minutes of CPU a day.
- **R2 operations:** about 10k Class A operations a day, roughly 300k a month, shared with ctbk under the 1M/mo free tier, then $4.50/M.
- **Workers:** already on the HCCS Paid plan (ctbk); one cron and about 30 subrequests a minute is negligible.
- **Load on NJT:** about 8 GB/day pulled from NJT, almost all of it trip updates. That's the main reason not to sample trips at full rate without asking.

## Phases

1. **Collector and static snapshots to R2, with health checks and alerts.** Done: live since 2026-12-19.
2. **Compaction and WAL cleanup** ([Compaction](#compaction)). Built and tested; not yet deployed.
3. **Derived parquet and first analyses:**
   - Hourly `trips`, `stop_times`, `predictions` and `alerts` tables ([Tables](#tables)): live since 2026-12-21.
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
- **Scheduling:** Workers, not GHA. Lambda was planned for heavy jobs, but an hour of trip updates fits a Worker ([Tables](#tables)), and so does bundling it ([Compaction](#compaction)).
- **Bundles sit beside the snapshots** (`wal/{feed}/{date}/{HH}.tar.zst`), not under a separate `raw/` as first planned: one listing finds an hour either way, and the site's Files shows old hours in place.
- **Sampling:** vehicles at every version; trips and alerts every minute to start.
- **Alerts:** `#njtransit-data`.

## Open questions

1. **Static cadence:**
   - The public bus zip changes about twice a month: 10 versions between 2026-07-09 and 2026-12-09, 1 to 34 days apart ([Transitland][tl-bus]).
   - G2 is a separate, rolling build: `20261218-1523-B` covers only 2026-12-18 to 2027-01-17, so it must be rebuilt at least monthly. How often it really changes, and whether `trip_id`s change with it, will show in the archive.
   - A check that finds nothing new costs almost nothing, so start hourly and slow down once the pattern is clear.
2. **Bundles or permanent WAL:** ctbk kept per-minute JSON for a long time (about 780k objects), and now deletes it after 90 days. Bundles are about 4× smaller and leave fewer objects, but add a compaction step that can fail.
3. **Do `trip_id`s survive a new G2 version?** `trips` records the version in effect, but joining to the schedule assumes a trip's ID means the same trip in it. The first version change will tell.
4. **Daily rollups and a `vehicles` table** (occupancy, for "bus full" flags): wanted, not designed.

[njt-terms]: https://developer.njtransit.com/terms/
[tl-bus]: https://www.transit.land/feeds/f-dr5-nj~transit~bus
