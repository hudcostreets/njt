# The Data page on `tk-catalog`, and `/catalog.json` for peers

From the tk session, 2026-12-27. This implements njt's own proposal (tk's `specs/done/data-catalog.md`, written here 2026-12-23).

## Context

[`tk-catalog`][readme] is published, lifted from this repo's `www/src/lib/catalog.ts` and `www/src/pages/DataPage.tsx`:

- **The format:** `Catalog` (`version`, `site`, `holders`, `datasets`). Each dataset has an `id` and a shared `mode` (`bus`, `commuter-rail`, `light-rail`, `path`, …), and its `holder` is `'here'` or a key of the catalog's own `holders`.
- **`parseCatalog`** checks a peer's catalog, resolves its relative links against its `site.url`, and allows only http(s) links. `fetchCatalog(url)` fetches it and runs `parseCatalog`.
- **`mergeCatalogs(own, peers, { here, peerModes })`** groups rows by mode, the site's own first, and tags each row with its site.
- **`<CatalogTable rows>`** is one mode's table, with the same columns, widths and phone cards as today's (`.catalog` in `App.scss`). The page still renders the sections, so `sections.ts`'s ids and `?p=` codes stay.
- **`<PeerFailed peer>`** is the one line for a peer whose catalog didn't load.

Two things differ from the proposal, both for this page's sake:

- A mode `tk-catalog` doesn't know skips that dataset, not the whole catalog.
- A peer's own rows link to their row on the peer's Data page, `<data>#<id>`. This site's rows carry their `id` as their element id for that, highlighted by `:target`.

path hasn't published a catalog yet, so for now this page has no peers. Its PATH rows stay in njt's catalog until path's does (step 7).

## Steps

1. **Pin** `tk-catalog` in `www/`:
   ```bash
   pnpm add "https://github.com/hudcostreets/tk#77924152a428a713bfb8d811630938d6c5316c7b&path:/js/packages/tk-catalog"
   ```
   Pin every tk package at this one `dist` commit, `7792415`: `specs/tk-tooltip.md` and `specs/tk-toggle.md` say so too, and so does `workers/`'s `tk-cfw` bump if you do it then.
2. **`www/src/lib/catalog.ts`** becomes `export const CATALOG: Catalog`:
   - `site: { id: 'njt', name: 'NJT data', url: 'https://njt.hccs.dev', data: 'https://njt.hccs.dev/data' }`.
   - `holders`: `explorer` and `drive` as now, plus `path: { name: 'PATH ridership', url: 'https://pa.hccs.dev/' }` until step 7. `here` leaves `HOLDERS`; it becomes `mergeCatalogs`'s `here` option (step 4).
   - `datasets`: today's rows, flattened, each with `mode` (`rail` → `commuter-rail`; the others keep their names) and an `id`. Suggested ids, in today's order (they're anchors: once published, keep them):
     - bus: `bus-routes-fy`, `bus-routes-monthly`, `bus-stop-counts`, `bus-load`, `bus-frequency`, `bus-stops-paths`, `bus-gtfs`, `bus-realtime`, `bus-realtime-tables`, `bus-unextracted`;
     - commuter rail: `rail-lines-fy`, `rail-stations`, `rail-gtfs`, `rail-unextracted`;
     - light rail: `light-rail-fy`, `light-rail-stops`, `light-rail-unextracted`;
     - PATH: `path-monthly`, `path-hourly`, `path-reports`.

     None of these clashes with the page's section ids (`bus`, `rail`, `light-rail`, `path`, `about-data`), and none may.
   - `Dataset`, `Link`, `Holder` and `Mode` come from `tk-catalog` now; drop the local ones.
3. **Write `dist/catalog.json`** at build time, in `scripts/data.ts` beside `data/index.json`. Check it first with `parseCatalog(JSON.parse(JSON.stringify(CATALOG)))`, which throws for anything a peer would reject. `data.ts` already runs in `deploy:worker` and `dev:worker`. Relative links stay relative in the file; peers resolve them against `site.url`.
4. **`DataPage.tsx`:**
   - `const groups = mergeCatalogs(CATALOG, peers, { here: { name: 'This site', url: '/files' } })`;
   - each group as today's section: `<section id={SECTION[mode.id] ?? mode.id}><h2>{mode.title}</h2><CatalogTable rows={rows} /></section>`, with `SECTION = { 'commuter-rail': 'rail' }` so that `sections.ts` and its `?p=` codes keep working. `MODES`' titles are today's: Bus, Commuter rail, Light rail, PATH;
   - `peers`: `const PEERS: Peer[] = []` for now, fetched with `useQueries` (`queryFn: () => fetchCatalog(p.catalog)`), and `peers.flatMap(q => q.data ?? [])`; a failed one renders `<PeerFailed peer={PEERS[i]} />` above the sections. Adding path is then one line (step 7);
   - the intro and "About this list" stay as they are.
5. **Styles:** delete the `.catalog` rules from `App.scss`, desktop and the 640 px block, and the `.scroll` wrapper on the page (`.tk-cat` scrolls itself). Import `tk-catalog/style.css`, and set:
   ```scss
   .tk-cat { --tk-cat-muted: var(--text-muted); --tk-cat-border: var(--border); --tk-cat-holder-fg: var(--text); }
   tr[data-holder=drive] .tk-cat-what { color: var(--text-muted); }  // "Not extracted yet"
   ```
   Cards now switch at 640 px of the table's width, not the viewport's; on this page those are about the same.
6. **CORS:** add `/catalog.json` to `worker/_headers` with `Access-Control-Allow-Origin: *`, as `/data/*` has. It isn't in `run_worker_first`, so the asset server serves it with that header.
7. **Later, once path publishes its catalog** (its own spec, after this one): add `{ catalog: 'https://pa.hccs.dev/catalog.json', data: 'https://pa.hccs.dev/data' }` to `PEERS`, and delete the three PATH rows and the `path` holder. That includes the PDFs and NTD files in the Explorer's repo, which path will list. Until then `mergeCatalogs` warns in the console if both list the same first link.
8. **Arriving at a row:** a peer will link to `https://njt.hccs.dev/data#rail-stations`. Check that this scrolls to the row and highlights it. The scroll spy rewrites the URL to `?p=`; if it drops the hash, or the page renders after the browser's own scroll to the hash, scroll to `location.hash`'s element once on mount.

## Tests

- Add one: `parseCatalog(JSON.parse(JSON.stringify(CATALOG))).datasets.map(d => d.id)` equals `CATALOG.datasets.map(d => d.id)`. That checks nothing was skipped and nothing rejected; parsing also checks that ids are unique.
- e2e on `/data`, if it has any, by section and row text, as before.

## Check

- `/data` at desktop width and on a phone (Playwright `devices['Pixel 7']`), next to production: same sections, rows, columns and cards. The "not extracted yet" rows stay dimmed.
- `/data#rail-stations` scrolls to and highlights that row.
- After deploying: `curl -sI https://njt.hccs.dev/catalog.json` shows `access-control-allow-origin: *`, and the body passes `parseCatalog`.

## Acceptance criteria

- `/data` renders through `tk-catalog`, looks as it does now, and `/catalog.json` is served with CORS.
- This spec moved to `specs/done/`, with anything that came up noted, and the tk session told: path's spec is next.

[readme]: https://github.com/hudcostreets/tk/tree/main/js/packages/tk-catalog

## Done (2026-12-27)

As specced, with these differences:

- **Arriving at a row (step 8):** the browser looks for `#rail-stations` before the lazy page has rendered, so it neither scrolled nor matched `:target`. A one-off `scrollIntoView` on mount scrolled, but left the row un-highlighted, since `:target` was never set. `DataPage`'s `useLinkedRow` instead drops the hash and navigates to it again (`location.replace`) once the row exists: the browser then scrolls to it and highlights it. `tr[id] { scroll-margin-top: 33vh }` lands it a third of the way down. The scroll spy's `?p=` stays beside the hash (`/data?p=u#rail-stations`).
- **A gap in tk-catalog's styles:** in cards, `.tk-cat-where { display: flex }` loses to `.tk-cat-table td { display: block }` (an element and a class outrank one class), so the holder's links dropped to a second line and each card grew 22 px. `App.scss` overrides it with `.tk-cat-table td.tk-cat-where` inside the same container query, to drop once tk's rule outranks it. Reported to the tk session.
- **`HERE`** (the Where column's `This site`, linking to `/files`) is exported from `catalog.ts` beside `CATALOG`, rather than inlined in the page.
- **README:** `/catalog.json` is in "Using the data elsewhere", and `pnpm data`'s paragraph mentions it.

Checked: `/data` at 1316 px and as a Pixel 7, beside production: the same sections, rows, column widths, row heights and card heights, and the "not extracted yet" rows dimmed. `/data#rail-stations` scrolls to the row and highlights it. The local Worker serves `/catalog.json` with `Access-Control-Allow-Origin: *`, and the file parses with its links resolved against `https://njt.hccs.dev`. After the next deploy, the same check against production.

**Repinned at `8f94c4e` (tk `2b80597`), the same day:** tk took both points above. Its card rule is now `.tk-cat-table td.tk-cat-where`, so `App.scss`'s override is gone, and `DataPage` uses tk-catalog's `useLinkedRow` (njt's, moved there) instead of its own. Rechecked: phone card heights equal production's, and `/data#rail-stations` lands on the row, highlighted.
