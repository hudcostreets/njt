# Adopt `tk-replay` for `/replay` and the live map

## Context

`tk-replay` is njt's replay code moved into tk, so that ctbk's ride animation can share it next. It was lifted from njt at `4694e31`, and nothing it covers has changed here since (`e21e1f3` only touched the PATH card). Its [README] has the API, and tk's `specs/done/replay.md` has what changed on the way. In short:

- `headsAt(paths, t, heads?, hold)` and `newest(paths)` are njt's. `Hour` passes in as is: `DecodedTracks` fits tk's `Paths` (`from`, `offsets`, `times`, `positions`, optional `vehicles`).
- **`Heads` fields are renamed:** `tracks` → `paths`, `points` → `vertices`.
- `replayLayers(…)` returns `[trails, heads]`, built from `ReplayMap`'s two layers with the same props. It takes the layers' ids, so picking by `'buses'` keeps working, and njt's `path-trains` layer goes after them.
- `useReplayClock` is `ReplayPage`'s rAF clock: the 100 ms clamp, waiting while an hour loads, and skipping uncaptured time through `next`.
- `useMovieSeek` is `useMovie`, plus a timeout at each stage that names the one that hung, from ctbk.

The live map's clock is wall time minus `LAG_S`, not a replay rate, so it keeps its own rAF loop. Only its `headsAt` and `newest` imports change.

## Requirements

1. **Pin every tk package at dist `bc2f635`** (tk `0469596`), adding `tk-replay` to `www`:
   ```
   "tk-replay": "github:hudcostreets/tk#bc2f635&path:/js/packages/tk-replay",
   ```
   Also move `tk-catalog`, `tk-toggle` and `tk-tooltip` (www) and `tk-cfw` (workers) from `274915c` to `bc2f635`. Since `274915c`, tk has only added `tk-catalog`'s `airports` mode and docs. Edit `package.json`, then `pnpm install`, then `rm -rf node_modules/.vite` and restart the dev server.

2. **`lib/replay.ts`**: delete `Heads`, `headsAt` and `newest`. Import them from `tk-replay` where they're used: `ReplayMap.tsx`, `LiveBuses.tsx` and the tests. Everything else in it stays njt's: speeds, bins, coverage, `nextCovered`, `defaultStart`.

3. **`ReplayMap.tsx`**:
   - `heads.current.tracks[info.index]` → `heads.current.paths[info.index]`. In `find()` and the route filter, `tracks`/`points` → `paths`/`vertices`.
   - Replace the `paths` memo (the binary `TripsLayer` data) with just its color array, `pathColors`, memoized on `[hour, route, colors]`. `replayLayers` makes the binary data once per `hour` and `pathColors` pair, so keep that array's identity while nothing changes.
   - Replace the `TripsLayer` and the buses' `ScatterplotLayer` with:
     ```ts
     ...replayLayers({
       paths: hour, heads: at, t, trail, pathColors, headColors: color,
       width: max(2, min(7, 2.4 + zoomed * .8)), radius,
       outline: { color: rgb(palette.surface), width: zoomed > 1 ? 1 : .5 },
       pickable: !movie, ids: { trails: 'trails', heads: 'buses' },
     }),
     trains && new ScatterplotLayer<PathTrain>({ id: 'path-trains', … }),  // unchanged
     ```
   - Movie mode: `onFrame` now reports the moment drawn. Set a ref to `t` when you set the layers (null while there's no hour), and call `onFrame?.(drawn.current, map)` from `onAfterRender`. Change its type to `(t: number | null, map: MaplibreMap) => void`.

4. **`ReplayPage.tsx`**:
   - The clock: replace `useState` for `t` and the rAF effect with:
     ```ts
     const [t, setT] = useReplayClock({
       start: (url ? decodeEt(url) : null) ?? start, rate: RATES[rate] * 60, playing,
       // Asked at each frame, so it can read the query below, made from the `t` this returns
       ready: t => loaded === hourOf(t) || nextCovered(covered, t) !== t,
       next: t => nextCovered(covered, t), onEnd: () => setPlaying(false),
     })
     // …the hour's query, as now; then
     const loaded = data ? hour : null
     ```
     That's today's `!!data || !has`, as a function of `t`. The clock holds while it's false and steps on from there, without a jump. Keep `finished` for `toggle`'s restart. `onEnd` replaces the `finished` effect, though keeping both is harmless.
   - Movie mode: replace `useMovie` with `useMovieSeek({ on: movie, setT, ready: t => loaded === hourOf(t), map: () => mapRef.current })`. Keep the map in a ref from `onFrame`'s second argument, and pass `movie.onFrame` to `ReplayMap` through a wrapper that also stores the map. Set `window.__replay = { start, seek: movie.seek }` in an effect, as now. `scripts/movie.mjs` needs no change.

5. **`LiveBuses.tsx`**: import `headsAt` and `newest` from `tk-replay`. Nothing else changes.

6. **Tests**: `www/test/replay.test.ts`'s `headsAt` and `newest` blocks moved to tk (`js/packages/tk-replay/test/paths.test.ts`), with `hold`'s next-trip case. Delete them here. Keep the speeds, coverage and Eastern-time tests.

## The pending replay-home merge

If Ryan approves folding `/replay` into the home map, `useReplayClock` can drive both: rate 1 with `seek(now() - LAG_S)` for live, and the replay rates otherwise. That's a later spec. This one only swaps the shared parts.

## Acceptance

- www's tests and lint pass, as do workers' typecheck and tests.
- **Same frames:** `scripts/movie.mjs` over a fixed `?mv` range gives byte-identical frames before and after. The layer props are njt's own, so any difference is a bug to report to tk.
- In Chrome:
  - `/replay` plays, pauses, seeks, skips an uncaptured gap, and stops at the end.
  - Hovering and clicking a bus opens its card, which follows it.
  - "Show only route" filters the trails and dots.
  - The home page's live map still shows buses, held `HOLD_S`, and PATH trains above them.
- Tell tk's session the commit when it's pushed. Then tk writes ctbk's spec, which uses `onFrame`, the stages, and the clock's loop.

[README]: https://github.com/hudcostreets/tk/tree/main/js/packages/tk-replay
