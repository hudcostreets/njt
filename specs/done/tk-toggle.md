# Use `tk-toggle` for njt's option rows (`Segmented`)

**Update from the tk session, 2026-12-27:** the pin below is now `7792415`, the newest `dist`. Pin every tk package at that one commit. Disabled options are now `aria-disabled`, as `initial.md` planned: still focusable, so "By riders"'s tip opens on keyboard focus. That question is answered.

**Later the same day:** pin at `7792415` (the `dist` of tk `14e97e6`). Long labels: replace njt's own `white-space` rule with `--tk-tg-white-space: normal` (tk's default stays `nowrap`, so with neither, labels are cut off on phones again). A note under a label is label content, as below.

From the tk session (`~/c/hccs/tk`), 2026-12-27. Do [`tk-tooltip.md`](tk-tooltip.md) first: the toggles' `Tip` is its `Tooltip`.

## What njt gains

[`tk-toggle`][tk-toggle] is one toggle for hbt, path, ctbk, disky and njt, and its markup is njt's `Segmented`'s: a `<fieldset>` of native radios, each laid invisibly over its label ([`initial.md`][initial]). So the keyboard and screen readers behave as now, and the rows look the same (checked: pixel-identical). What's new:

- **A disabled option explains itself in a tip**, opening on hover, instead of a native `title`: "By riders · no counts" on `/routes`.
- **No hand-picked `name`s**: each group's comes from React's `useId`, so two groups can't collide by sharing one.
- **What the other sites add reaches njt**: an icon per option, with a site-wide icons/text setting (`showSetting`, step 4), plain dots instead of joined buttons (`look="dots"`), and the next fixes.

## What njt has today

`www/src/components/Segmented.tsx` (25 lines), used 8 times in 4 files:

| File | Line | Legend | Options |
|---|---|---|---|
| `MapPage.tsx` | 125 | Show | Buses / Riders / Both |
| | 131 | Time of day | four periods, each with its hours as a `note` |
| | 135 | Count | All buses / Only those stopping |
| | 139 | Color by | Headway / Mix of routes |
| `RoutesPage.tsx` | 94 | Where routes share a street | Side by side / Overlapping |
| | 98 | Line width | Same for every route / By riders, with a `note` ("Jersey City"; or "no counts", disabled, with a `title`) |
| `BrtPage.tsx` | 202 | Underneath | Buses today / Riders / Both / Neither |
| `ReplayPage.tsx` | 145 | Each second shows | 1 min / 3 min / 10 min |

| `Segmented` | `Toggle` |
|---|---|
| `legend`, `value`, `onChange`; an option's `value`, `label`, `disabled` | The same |
| `name` | Dropped: `useId` |
| An option's `title` | `tip`, shown by the `Tip` component. Without a `Tip`, a string `tip` becomes the label's `title`, as now |
| An option's `note` | No such field: it goes in `label`, as `<>Midday<small>9–4 pm</small></>`. Screen readers then read it as part of the option's name, as now |

Its look is `.segmented` (`App.scss:238-266`, and `:466` for phones).

njt has no multi-select (`/replay`'s Day and Route pickers are single `<select>`s), so there's no `tk-multi-select` spec. No test selects `.segmented` or the radios (njt has unit tests only), and `scripts/movie.mjs` doesn't touch the controls.

## Steps

1. **Pin** at the same SHA as `tk-tooltip`, in `www/`:
   ```bash
   pnpm add "https://github.com/hudcostreets/tk#77924152a428a713bfb8d811630938d6c5316c7b&path:/js/packages/tk-toggle"
   ```
2. **Code**: from the repo root, `git apply -p0 tmp/tk-toggle.patch`, after `tmp/tk-tooltip.patch`. If it no longer applies, the changes are:
   - `www/src/components/Toggle.tsx` replaces `Segmented.tsx`, which is deleted:
     ```tsx
     import { Toggle as TkToggle, type ToggleProps } from 'tk-toggle'
     import { Tooltip } from 'tk-tooltip'

     /** `tk-toggle`'s row of options, with `tk-tooltip`'s tips */
     export function Toggle<V extends string>(props: ToggleProps<V>) {
       return <TkToggle Tip={Tooltip} {...props} />
     }
     ```
     The tooltip is passed in, rather than `tk-toggle` depending on `tk-tooltip`, so the toggles' tips are njt's tips, styled by `tk-tooltip.md`'s `--tk-tip-*`.
   - In the four pages: import `{ Toggle } from '../components/Toggle'`, render `<Toggle` for `<Segmented`, and drop each `name="…"`.
   - `RoutesPage.tsx:102-104`: `{ value: 'riders', label: <>By riders<small>Jersey City</small></> }`, and `{ value: 'riders', label: <>By riders<small>no counts</small></>, disabled: true, tip: 'Needs riders on board street by street (`corridors.py riders`)' }`.
   - `MapPage.tsx:133`: `options={PERIODS.map(id => ({ value: id, label: <>{meta.periods[id].label}<small>{hours(meta.periods[id])}</small></> }))}`.
   - `App.tsx`: `import 'tk-toggle/style.css'` after `tk-tooltip/style.css`, before `./App.scss`.
3. **Styles**: in `App.scss`, replace `.segmented` (`:238-266`) with:
   ```scss
   // Options in a row (`tk-toggle`): the legend above, the options sharing the row's width
   .tk-tg {
     --tk-tg-direction: column;
     --tk-tg-align: stretch;
     --tk-tg-gap: 0.2rem;
     --tk-tg-legend-font-size: 0.8rem;
     --tk-tg-legend-fg: var(--text-muted);
     --tk-tg-font-size: 1em;
     --tk-tg-padding: 0.35rem 0.75rem;
     --tk-tg-radius: 6px;
     --tk-tg-bg: var(--toggle-bg);
     --tk-tg-fg: var(--toggle-text);
     --tk-tg-border: var(--toggle-border);
     --tk-tg-hover-bg: var(--toggle-hover);
     --tk-tg-on-bg: var(--toggle-active-bg);
     --tk-tg-on-fg: var(--toggle-active-text);
     --tk-tg-focus: var(--text);
     --tk-tg-disabled-opacity: 0.5;
     .tk-tg-options { min-height: 3.1rem; }
     .tk-tg-option {
       flex: 1 1 0;
       flex-direction: column;
       gap: 0;
       text-align: center;
       white-space: normal;
       small { font-size: 0.72rem; }
       &:has(small) { white-space: nowrap; }
       &:has(:checked) small { color: inherit; }
     }
   }
   ```
   and, for phones, `:466` becomes `.tk-tg { --tk-tg-padding: 0.45rem 0.25rem; }`.
   - The variables are on `.tk-tg`, not `:root`: toggles aren't in portals, so `var(--toggle-*)` resolves in each toggle, in any theme.
   - `--tk-tg-font-size: 1em` keeps the page's size (tk's default is 0.875rem). Not `inherit`: on a custom property, that inherits the property itself, which is unset at `:root`.
   - The rules that aren't variables: equal widths (`flex: 1 1 0`, as the README suggests for njt), each note under its label (`flex-direction: column`), and labels that wrap. tk's labels are `nowrap`, and the row is `overflow: hidden`, so on a phone "Only those stopping" and "Mix of routes" would be clipped in their half-width cells instead of taking two lines.
   - Unlike path's "only" buttons (its `specs/done/tk-multi-select.md`), no themed element rule outranks the package's classes: the options are `<label>`s, and njt has no global `label`, `input` or `fieldset` rules.
4. **The icons/text setting: not yet.** njt's options are all text, and an option without an icon always shows its label, so a `showSetting` would change nothing, and Shift+I would seem broken. If options get icons later (Buses / Riders / Both, or the replay rates), add `export const show = showSetting('njt:control-style')`, pass `show={show.useShow()}` in the wrapper, and add the `controls:show` action (Shift+I) and a `SpeedDial` button, as in path's `specs/done/tk-toggle.md`, step 6.

## What changes for users

- Nothing visible in the rows.
- On `/routes`, while there are no rider counts, "By riders" explains itself in a styled tip, 80 ms after the pointer rests on it. It's still not reachable by keyboard, as now (below). The tip shows `` `corridors.py riders` `` with its backticks, as the `title` did; plain words may suit a tip better.
- The main CSS grows by 1.9 kB (`tk-toggle/style.css`), and the toggle's JS lands in a chunk shared by the map pages.

## Checks

- `pnpm build`, `pnpm lint`, `pnpm test` in `www/`.
- In Chrome, dark and light, at desktop width and a phone's (390px): the rows on `/`, `/routes`, `/brt` and `/replay` look as before, notes and wrapping included.
- Keyboard: Tab reaches each row once, and arrow keys move and pick.

## What was checked, 2026-12-27

In a scratch worktree of `e590132`, with `tk-tooltip.md`'s and this spec's changes (more in `tk-tooltip.md`'s "What was checked"):
- `tsc -b`, `vite build`, `eslint .` and `vitest run` pass.
- Playwright (system Chrome) screenshots of `.map-controls` on `/` and `/routes`, against njt.hccs.dev's, at 1280 and 390px, in dark and light: pixel-identical, all eight pairs. Screenshots are in `tmp/tk-adopt-shots/`.
- On `/`: four groups, eleven radios; with the first radio focused, the right arrow picked "Riders"; a group's radios share one `name`.
- With `hasRiders` forced false in the scratch copy, hovering the disabled "By riders" showed its tip.
- Not checked: `/brt` and `/replay` (same component and rules), a screen reader, touch devices.

## Questions for tk

- **A second line under an option's label** (`note`): njt's periods show their hours, and "By riders" says where counts exist. As `label` JSX it works, but each site styles it itself (direction, size, its color when checked). Should `ToggleOption` take a `note`?
- **A disabled option's tip can't be reached by keyboard**: its radio is `disabled`, so it takes no focus. `initial.md` planned `aria-disabled` and an ignored change for this; the package uses `disabled`. njt's "By riders" is a case.
- **Labels don't wrap** (`white-space: nowrap`), and the row clips them (`overflow: hidden`), so a long label in a narrow row is cut off. njt sets `white-space: normal`. Should wrapping be the default, or a variable?

[tk-toggle]: https://github.com/hudcostreets/tk/tree/main/js/packages/tk-toggle
[initial]: https://github.com/hudcostreets/tk/blob/main/specs/initial.md

## Done (2026-12-27)

As specced, on `main` after `tk-tooltip` (`8de00e8`):

- `tmp/tk-toggle.patch` applied except its `MapPage.tsx` and `ReplayPage.tsx` hunks, whose import context had moved with the live map (`LiveBuses`, `SpeedKey`); those two were edited by hand to the same result. Still 8 uses in 4 files.
- **Wrapping** is `--tk-tg-white-space: normal` on `.tk-tg`, and `--tk-tg-white-space: nowrap` on an option with a note (`:has(small)`), in place of the patch's two `white-space` rules.
- **Not pixel-identical any more, by 1 px per divider:** tk-toggle at `7792415` draws dividers as `box-shadow`s, which take no width, where `.segmented` had a 1 px `border-left`. So each option after the first is exactly 1 px narrower (all heights equal), and the centered rows shift by a few pixels. "Equal widths" are now equal: the old "Only those stopping" was 1 px wider than "All buses". Kept as is.

Checked: `tsc -b`, `vite build`, `eslint .` and 36 tests in `www/`. Playwright (system Chrome) screenshots of every `.map-controls` row on `/`, `/routes`, `/replay` and `/brt`, against njt.hccs.dev's, at 1280 and 390 px, dark and light: the same sizes, labels, notes and wrapping, differing only by the dividers above (measured on `/`). Keyboard on `/`: Tab reached each of the four rows once and then left for the map, the arrow keys moved and picked (the URL followed, `t=md`), and each group's radios share one `name`. Not checked: the disabled "By riders" tip (this data has rider counts, so the option isn't disabled), a screen reader, touch devices. Screenshots and the script are in `tmp/tk-toggle-shots/`.

**Repinned at `8f94c4e` (tk `2b80597`), the same day,** with the other tk packages. tk-toggle didn't change between the two commits; 15 of the 16 row screenshots are byte-identical to `7792415`'s, and the 16th differs by at most 9/255 in a 4 px band, outside the package.

**Repinned at `274915c` (tk `33f7b45`), the same day,** with the other tk packages: an option's tip now describes its radio, which screen readers announce, rather than its label. No code change in njt. The rows on `/routes`, `/replay` and `/brt` are byte-identical to `7792415`'s; the home page's moved by a pixel, from the taller live map above them (its PATH key).
