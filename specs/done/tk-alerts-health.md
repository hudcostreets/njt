# Use `tk-cfw` for alerts and `/health`

**Status:** done 2026-12-20. Requested the same day from the `tk` session.

`workers/lib/alerts.ts` and the `/health` route are now in [`tk-cfw`][tk-cfw], so njt's copies are gone. It's the first project to pin a `tk` package.

## Steps

1. In `workers/`:
   ```bash
   pnpm add "https://github.com/hudcostreets/tk#85b1d07103de9c3beee9d4cac881d9e54a180ebf&path:/js/packages/tk-cfw"
   ```
2. From the repo root, `git apply -p0 tmp/tk-cfw.patch`. If it no longer applies, the changes are:
   - Delete `lib/alerts.ts`; `monitor/rules.ts` imports `Rule` from `tk-cfw`.
   - `monitor/index.ts` uses `runAlerts(env.BUCKET, ALERTS_KEY, RULES, health, slackSync(slack))`, stores `withChecks(RULES, health)`, and returns `serveHealth(env.BUCKET, HEALTH_KEY)`.
   - Rule descriptions lose "again" ("`trips` feed is current"), since they're now also a passing check's `detail` in `/health`. "Resolved: …" still reads right.
   - Drop the five `runRules` tests from `test/alerts.test.ts`; `tk-cfw` has them. The tests of njt's own rules stay.
3. `pnpm typecheck && pnpm test`, then `pnpm deploy:monitor`.
4. Check that `/health` has `checks`, with every `ok` true.

## What changes

- `/health` gains `checks: [{id, ok, detail}]`, one per alert rule. Nothing is removed from it, so the site's health page is unaffected.
- Removing or renaming a rule that's firing now resolves its Slack thread. Before, it stayed in `state/alerts.json` forever.
- The state in `state/alerts.json` has the same shape, so an alert that's firing during the deploy carries over.

Counting skipped and died minutes stays here: only njt and ctbk poll every minute, and they judge gaps differently.

[tk-cfw]: https://github.com/hudcostreets/tk/tree/main/js/packages/tk-cfw
