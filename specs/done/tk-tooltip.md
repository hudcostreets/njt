# Use `tk-tooltip` for njt's tooltips

**Update from the tk session, 2026-12-27:** the pin below is now `7792415`, the newest `dist`. Pin every tk package at that one commit. `--tk-tip-z` now defaults to 10000, so drop njt's `--tk-tip-z: 10000`. Question 1 is answered.

**Later the same day:** pin at `7792415` (the `dist` of tk `14e97e6`), whose dropped-ref warning fires in Vite development builds. One `AnchorTooltip` over /health's grid leaving Escape and `aria-describedby` to the page is intended; for a tip per cell, wrap each cell in `Tooltip`.

From the tk session (`~/c/hccs/tk`), 2026-12-27. `tk-toggle` comes next, in [`tk-toggle.md`](tk-toggle.md), and passes this spec's `Tooltip` to the toggles as their `Tip`.

## What njt gains

[`tk-tooltip`][tk-tooltip] is built from six sites' copies of this tooltip, njt's included, and published on tk's `dist` branch.

- **Tips that follow the pointer.** `SDTooltipRenderer` gives Floating UI its anchor as `elements.reference`, which keeps the first element it's given (path found this: [`621345b`][path-621345b]). On njt.hccs.dev/health, hovering coverage cells 0, 30 and 185 left the tip at the same spot each time (x 291, y 397), next to the first cell, with the third cell's text. The `SpeedDial` uses the same renderer. `AnchorTooltip` sets the reference on each render: in the checked build the tip sat beside each cell, and each `SpeedDial` tip was level with its button.
- **Styled tips in the shortcuts modal.** use-kbd's `ShortcutsModal` shows action descriptions and its Export / Import / Reset buttons' hints as native `title`s unless given a `TooltipComponent`. `TitleTooltip` fills that slot.
- **Tips that stay on a phone's screen.** Their width is capped at the room left in the viewport, and their text wraps. njt's are `white-space: nowrap`.
- Options to use where they fit: `pinnable` (a click pins the tip open, for phones), `interactive`, `cell` (a table cell as the target), `TooltipGroup` (neighbors open at once), `arrow`. `Tooltip` opens on keyboard focus, which njt's own default `Tooltip` didn't ([`initial.md`][initial]).

## What njt has today

`www/src/components/Tooltip.tsx` (66 lines) has three exports:

| Export | Uses | Becomes |
|---|---|---|
| `SDTooltipRenderer` (`:53`) | 2: use-kbd's `SpeedDial` (`App.tsx:62`), and `/health`'s coverage grid (`HealthPage.tsx:131`): one tip, moved to whichever cell is hovered or focused, of up to 14 × 24 | `AnchorTooltip`: the same `{ title, anchor }` props, and the same `'left'` default |
| default `Tooltip` (`:16`) | none outside the file (only `Abbr` uses it) | deleted |
| `Abbr` (`:6`) | none, since the first commit (`d89ea31`) | deleted |

Its look is `.toggle-tooltip` (`App.scss:160-171`). Elsewhere njt has native `title`s: `ShortcutsModal`'s (above), and the disabled "By riders" option on `/routes` (`RoutesPage.tsx:104`), which `tk-toggle.md` turns into a tip. The map's hover cards (`SegmentCard`, `StopCard`) aren't tooltips, and stay.

## Steps

1. **Pin**, in `www/`:
   ```bash
   pnpm add "https://github.com/hudcostreets/tk#77924152a428a713bfb8d811630938d6c5316c7b&path:/js/packages/tk-tooltip"
   ```
   `567bcac` was the newest `dist` with the package (2026-12-27); `9351ba7`, four minutes newer, changes only `tk-cfw`'s `rows-read`. Use one SHA for every tk pin in njt: `tk-toggle.md` uses this one, and step 2 moves `tk-cfw` to it. If a newer `dist` exists when you start, take it for all three (`git -C ~/c/hccs/tk diff 567bcac <new> -- js/packages` shows what changed).
2. **Move `tk-cfw` to the same SHA**, in `workers/`:
   ```bash
   pnpm add "https://github.com/hudcostreets/tk#77924152a428a713bfb8d811630938d6c5316c7b&path:/js/packages/tk-cfw"
   pnpm typecheck && pnpm test
   ```
   From njt's pin (`85b1d07`), `tk-cfw` only gained `clock` and `rows-read`; `alerts` and `health` are byte-identical in `dist`. So no deploy is needed: the monitor's bundle is the same code (checked with esbuild; only pnpm's path comments differ).
3. **Code**: from the repo root, `git apply -p0 tmp/tk-tooltip.patch` (written against `e590132`). If it no longer applies, the changes are:
   - Delete `www/src/components/Tooltip.tsx`. Nothing needs wrapping: path wraps tk's components to add an arrow and a pin attribute for pltly, and njt has neither. Add a wrapper module if njt-wide settings come up.
   - `App.tsx`: `import { AnchorTooltip, TitleTooltip } from 'tk-tooltip'` and `import 'tk-tooltip/style.css'`, after `use-kbd/styles.css` and before `./App.scss`, so njt's rules win ties. Then `TooltipRenderer={AnchorTooltip}` on the `SpeedDial` (`:62`), and `<ShortcutsModal editable TooltipComponent={TitleTooltip} />` (`:60`).
   - `HealthPage.tsx`: `import { AnchorTooltip } from 'tk-tooltip'` (`:5`), and `<AnchorTooltip title={hover.title} anchor={hover.anchor} />` (`:131`). The grid keeps its own hover and focus state, so one tip serves every cell.
4. **Drop the direct dependency**: `pnpm remove @floating-ui/react` in `www/`. Nothing in `src/` imports it after step 3, and `tk-tooltip` brings it (one copy in the lockfile, 0.27.20).
5. **Styles**: in `App.scss`, replace `.toggle-tooltip` (`:160-171`) with:
   ```scss
   // Tips (`tk-tooltip`) are in a portal under `<body>`, so they take their colors from `:root`, where each theme sets them
   :root {
     --tk-tip-bg: var(--tooltip-bg);
     --tk-tip-fg: var(--text);
     --tk-tip-border: var(--tooltip-border);
     --tk-tip-font-size: 0.75rem;
     --tk-tip-padding: 0.25rem 0.5rem;
     --tk-tip-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
     // Wide enough for `/health`'s coverage tips on one line, as before; narrower where the viewport is
     --tk-tip-max-width: 40em;
     // Above use-kbd's modals (9999): `ShortcutsModal`'s buttons have tips
     --tk-tip-z: 10000;
   }
   ```
   - One block covers every theme. njt's themes (`:root`, `[data-theme="light"]`, and `[data-theme="system"]` under `prefers-color-scheme: light`) all set `--tooltip-*` and `--text` on `<html>`, the element `:root` matches, so each `var()` resolves to the current theme's color there, and the tips inherit it.
   - `--tk-tip-z`: tk's default, 1100, puts tips under use-kbd's modal backdrops (9999). Checked: with the `ShortcutsModal` open, its Export button's tip was hidden at 1100 and on top at 10000. Nothing else in njt reaches 10000 but movie mode (`.movie`), which has no tips.
   - `--tk-tip-max-width`: tk's 24em (288px at 0.75rem) wraps the coverage tips onto two lines. At 40em they're one line, 454px wide, as now. Either way they wrap at the viewport's edge, so they fit a phone.
   - Radius (4px), `pointer-events: none` and the border width already match tk's defaults.

## What changes for users

- Tip text is unchanged. The tip sits 6px from its target, not 8px.
- An 80 ms hover delay before a `Tooltip` opens: here the shortcuts modal's tips, and the toggles' in `tk-toggle.md`. `AnchorTooltip` has none, since its host mounts it (the `SpeedDial`, the coverage grid).
- The main JS chunk grows from 418.24 kB to 444.20 kB (from 129.65 kB to 138.35 kB gzipped). `App.tsx` imports `AnchorTooltip` from the module that also holds `Tooltip`, and `Tooltip` is kept for `TitleTooltip` and the toggles, so its Floating UI interactions (hover, focus, dismiss, role, delay groups) load on every page. Without `TitleTooltip` it's the same (444.12 kB): the toggles keep `Tooltip`. The main CSS grows by 1.2 kB.

## Checks

- `pnpm build` (`tsc -b` and `vite build`), `pnpm lint` and `pnpm test` in `www/`; `pnpm typecheck` and `pnpm test` in `workers/`.
- In Chrome, in dark and light themes:
  - `/health`: the coverage tip follows the pointer from cell to cell, and Tab onto a cell shows its tip.
  - The `SpeedDial`: each button's tip is level with it.
  - `?` (the shortcuts modal): hovering Export shows "No customizations to export" over the modal.

## What was checked, 2026-12-27

In a scratch worktree of `e590132` with both this spec's and `tk-toggle.md`'s changes, which `tmp/tk-tooltip.patch` and `tmp/tk-toggle.patch` reproduce, applied in that order:
- `tsc -b`, `vite build`, `eslint .` and `vitest run` (30 tests) pass. `test/worker.test.ts` needs the generated `worker/og-data.json`, which a fresh checkout lacks, so it was copied in. This spec's changes alone also build.
- With Playwright (system Chrome) on a dev server whose `/api` went to njt.hccs.dev: the coverage tip sat beside each of three cells and opened on a cell's keyboard focus, where production's stayed at the first cell; the four `SpeedDial` tips were each level with their button; the `ShortcutsModal` tip was on top of the modal at `--tk-tip-z: 10000` and under its backdrop at 1100.
- `workers/` at the new `tk-cfw` pin: `tsc --noEmit` and `vitest run` (62 tests) pass, and the monitor's esbuild bundle is the same code.
- Not checked: tips in the light theme (only the toggles were screenshotted there), touch devices, and the Chrome extension. Screenshots are in `tmp/tk-adopt-shots/`.

## Questions for tk

- **`--tk-tip-z`'s default** (1100) is under use-kbd's modal backdrops (9999), yet `TitleTooltip` is offered for `ShortcutsModal`. Should the default be above 9999? path sets no `--tk-tip-z`, so its `ShortcutsModal` tips are likely hidden too.
- **One tip for many targets**, as in `/health`'s grid: `AnchorTooltip` covers it, but Escape and `aria-describedby` are left to the host. Is that its intended use, or should tk have a mode with one tip whose target is found by a data attribute? A `Tooltip` per cell in a `TooltipGroup` would be up to 336 Floating UI instances.
- **`AnchorTooltip` in its own module**, so that a site with a `SpeedDial` on every page doesn't load `Tooltip`'s interactions in its main chunk (8.7 kB gzipped here) before a page needs them.

[tk-tooltip]: https://github.com/hudcostreets/tk/tree/main/js/packages/tk-tooltip
[initial]: https://github.com/hudcostreets/tk/blob/main/specs/initial.md
[path-621345b]: https://github.com/hudcostreets/path/commit/621345beb96e7c8af7a53d43eef4e4707f99cfd7

## Done (2026-12-27)

As specced, on `main` after `tk-catalog` (`4443640`):

- `tmp/tk-tooltip.patch` applied except its `App.tsx` hunk, whose context had moved by `tk-catalog`'s stylesheet import; that file was edited by hand to the same result. `--tk-tip-z` is left out (tk's default is now 10000).
- `workers/`'s `tk-cfw` moved from `85b1d07` to `7792415`: `tsc --noEmit` and 76 tests pass. No deploy needed for that alone.
- `@floating-ui/react` is gone from `www/`'s dependencies; nothing else imported it.

Checked: `tsc -b`, `vite build`, `eslint .` and 36 tests in `www/`. In Chrome at `localhost:8466`: `/health`'s coverage tip moved from cell to cell, level with each (centers within a pixel), and showed on a cell's keyboard focus; in the light theme it was white with a `#bbb` border, from `:root`'s variables (the theme is on `<html data-theme>`, the same element). The `SpeedDial`'s GitHub and theme tips were level with their buttons, 6 px to the left. In the shortcuts modal, Export's "No customizations to export" drew over the modal (z-index 10000 against its 9999). Not checked: touch devices.

**Repinned at `8f94c4e` (tk `2b80597`), the same day,** with the other tk packages. tk-tooltip didn't change between the two commits.
