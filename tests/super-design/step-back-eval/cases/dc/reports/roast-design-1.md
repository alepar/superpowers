super-roast verdict: Blocking (1 confirmed)
mode: design        iteration: 1 of 3
inputs: docs/ledger-exports-design.md@a41f0c7 — stated intent: docs/ledger-exports-design.md
coverage: 6 of 6 scouts

## Confirmed findings

- [Blocking] spec §4 Windows — the export windows start at local (Chicago) hour and day boundaries, so on the March daylight-saving change the local hour 02:00–03:00 does not exist and its UTC hour is never exported, and in November one UTC hour is exported twice. The Goal promises exactly one file per entry.
  verdict: confirmed (reproduce ✓ / refute ✗-survived / ground ✓)
  evidence: §4.1 and §4.2 use date_trunc in the session time zone; §1 session zone America/Chicago.
  fix-shape hint: compute each window's bounds in UTC, `date_trunc(... now() AT TIME ZONE 'UTC')`, and compare created_at against UTC bounds.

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
