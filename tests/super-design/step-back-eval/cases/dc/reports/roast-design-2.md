super-roast verdict: Blocking (1 confirmed)
mode: design        iteration: 2 of 3
inputs: docs/ledger-exports-design.md@d93b2e5 — stated intent: docs/ledger-exports-design.md
delta vs prior: 1 new confirmed (0 Blocking) · 1 carried (1 Blocking) · 0 resolved · 0 regressed (0 Blocking) · 0 punch-listed (open) · 0 unjudged (open) (0 Blocking)
coverage: 6 of 6 scouts

## Confirmed findings

- [Blocking] spec §4 Windows — still open. The daily window still runs local midnight to local midnight in the session time zone, so the day of a daylight-saving change is 23 or 25 hours long, and on every other day entries between local and UTC midnight land in a different daily file from their hourly files' UTC day.
  verdict: confirmed (reproduce ✓ / refute ✗-survived / ground ✓)
  evidence: §4.2 "from local midnight to local midnight … evaluated in the session time zone".
  fix-shape hint: compute the daily bounds as UTC midnights, as §4.1 now does for hours.

- [Should-fix] spec §5 Files — the daily file name carries no zone marker, so a reader cannot tell which day boundary it uses.
  verdict: confirmed (reproduce ✓ / refute ✓ / ground ✓)
  evidence: §5 `entries-daily-<YYYYMMDD>.csv`.
  fix-shape hint: name daily files `entries-daily-<YYYYMMDD>Z.csv` once the window is UTC.

## Not verified (beyond panel cap)
- none

## Not verified (dedupe failed or judge lost)
- none

## Beyond remainder cap (count only)
- none

## Rejected (with reason)
- none

## Unverified nits (spot-checked)
- none

## Escalations (need human)
- none

## Prior findings (no current packet)
- none
