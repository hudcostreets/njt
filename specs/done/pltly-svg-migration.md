# Move `/health`'s chart onto pltly's SVG backend, and drop plotly.js

From the pltly session (`~/c/js/pltly`), 2026-12-28.

## Why

njt loads all of plotly.js (the fork's `index-basic`, about 1 MB) for one chart: `/health`'s "Data saved" stacked bars (`Volume`, `www/src/pages/HealthPage.tsx:140-180`). pltly's SVG backend draws that chart as it is, with no plotly.js. hbt, path and ctbk have already moved (their `specs/done/pltly-svg-migration.md`). njt is also the last app pinned to a GitLab tarball of pltly (`9238442`, from before pltly's CI moved to GitHub), so this bump catches it up too.

## What pltly checked

- **Strict validation and layout:** `Volume`'s traces and layout, as built at njt `2d84ad9`, in 80 states:
  - both themes, narrow and wide, touch and mouse;
  - 1, 30, 72 hours (hourly), and 73 and 336 hours (daily);
  - with and without a missing hour.

  Every one passes the SVG backend's strict validator, the layout `<SvgBackend>` actually uses (theme, then the touch layer, then yours), and lays out. The legend reads Service alerts, Trip updates, Bus positions, plotly's reversed order for stacked bars, as on production.
- **Rendered:** hourly and daily, wide and narrow. The bars stack with their white separators, a missing hour leaves a gap, and the date ticks are plotly's (two-line on hourly: "00:00 / Dec 14, 2026"). The narrow legend wraps under the axis.
- **Types and tests:** `pnpm check-consumer` (pltly's script) on njt with this build gives 0 new type errors (`tsconfig.app.json`) and 0 new unit-test failures, while njt still uses plotly. So the bump can land on its own, ahead of the flip.

## Plan

1. **Bump pltly** to dist `bdb0777` (source `c7fa05f`): `"pltly": "https://github.com/runsascoded/pltly#bdb07775503f92609639f4a5fd98d02a55bcec48"`. Or use `pds gh pltly -r bdb07775503f92609639f4a5fd98d02a55bcec48`, after giving `.pds.json`'s `pltly` entry `"github": "runsascoded/pltly"`, since it only has `gitlab` now.
2. **Render `<SvgBackend>`** in `Volume` in place of `<Plot>`:
   - `import { SvgBackend, useBreakpoints, useContainerWidth, useTheme } from 'pltly/react/svg'`. These are the same hooks; `pltly/react/svg` imports nothing from plotly.js.
   - `themedLayout` stays in `pltly/plotly`, which is plotly-free. `<SvgBackend>` already applies `themedLayout(theme)` itself, as `<Plot>` did, so the layout's own `...themedLayout(theme)` spread (`:162`) is redundant and can go.
   - **Types:** `import type { BarTrace, Layout } from 'pltly/svg'`, in place of plotly's `Layout` / `PlotData` (`:2`). Type the traces `BarTrace[]` (`type: 'bar' as const`) and the layout `Layout`. These are the types strict mode checks, so `tsc` catches what it would throw on.
   - `style={{ height }}` and the defaults carry over: legend hover fades the other feeds, a click pins one, and an outside tap clears hover and pin. Strict mode is the default, and its error boundary draws a box in the plot's place, not a blank page.
   - **Dead code:** `plotRef` (`:145`, `:177`) is never read. `src/lib/usePlotAreaWidth.ts` is never imported, and it queries plotly's DOM (`.nsewdrag`). Delete both. If a plot-area width is ever needed, pltly's `usePlotAreaWidth` works on either backend.
3. **Remove plotly.js:**
   - `src/App.tsx:4`, `:50`, `:67`: `PlotlyProvider`, with its `deferAutoMargin` and the `plotly.js/lib/index-basic.js` loader.
   - `src/plotly-basic.d.ts`: both module shims.
   - `package.json`:
     - `plotly.js` (`:34`, the fork);
     - `@types/plotly.js` (`:53`);
     - `@types/react-plotly.js` (`:56`; already unused).
   - `.pds.json`'s `plotly.js` entry.

## Acceptance

Compared with production (plotly) on `/health`, hourly (under 72 hours of history, e.g. the `www/tmp/fixture.mjs` server trimmed) and daily, wide and under 600 px:
- the same tick labels, y title (`GB` / `MB`, blank when narrow) and legend entries, in the same order;
- the same unified hover rows ("Bus positions : 1.3 MB" etc.), title and spike;
- legend hover fades and click pins as before;
- the pixels needn't match.

Also:
- `pnpm build` emits no plotly chunk;
- `tsc` passes with plotly.js and its `@types` uninstalled;
- no test touches the chart today. If you add one, select `.pltly-svg-plot` and `.pltly-legend-item` (hbt's and path's `e2e/plot-dom.ts` show the pattern).

## When something throws

Strict mode throws `UnsupportedFeatureError`, naming the attribute (e.g. `layout.legend.foo`). Don't work around it in njt: message the pltly session with the error and the `file:line` that sets it. It comes back as a pltly fix and a dist SHA.

## Aside (not part of this)

`Volume` takes bar colors from `useMode()`'s palette and grid / font colors from pltly's `useTheme()`. With `system` mode and no `prefers-color-scheme` preference, `useMode` resolves dark (it tests for `light`) while `useTheme` resolves light (it tests for `dark`), so the two can disagree. This is unchanged by the move.

## Done (2026-12-28)

- `cc900bf`: pltly bumped to dist `bdb0777` on its own; `tsc` and the 68 unit tests passed with plotly still in.
- Then the flip, as planned: `Volume` renders `<SvgBackend>` with `BarTrace[]` and `Layout` from `pltly/svg`, without the `themedLayout` spread or `plotRef`; `PlotlyProvider`, `src/plotly-basic.d.ts`, `src/lib/usePlotAreaWidth.ts`, `plotly.js`, `@types/plotly.js` and `@types/react-plotly.js` are gone. `.pds.json` (untracked) gained pltly's `github` and lost its `plotly.js` entry.
- `tsc` passes with plotly.js uninstalled, and `pnpm build` emits no plotly chunk: the health page's chunk is 232 kB (88 kB gzipped).
- Compared with production by serving both the same `/api/health` (via Playwright interception; `www/tmp/health-compare.mjs`): the real history (daily) and its last two days (hourly), at 1200 and 412 px, dark. The SVG text (ticks, y title, legend) and the unified hover rows match exactly in all four; the y title only sits elsewhere in the DOM. The light theme matches by eye.
- One visible difference: hairline-thin "Service alerts" segments (e.g. Dec 27–28, about 0.01 GB of a 2 GB bar) show as faint lines in the SVG chart, where plotly drew nothing.
- Legend hover fades the other feeds (0.3 opacity). Production showed no fade under Playwright's synthetic hover, so this couldn't be compared there.
- No Vite config change was needed, but a running dev server has to be restarted (`--force`) after the bump: it kept the old pltly's `exports`, so `pltly/react/svg` failed to resolve.
- Then pltly dist `91a6181` (`0.1.0-dist.74696cd`) gave stacked bars plotly's `shape-rendering: crispEdges`, and the thin-segment lines are gone: the light chart's Dec 27–28 bar tops match production's.
