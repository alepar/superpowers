super-roast verdict: Blocking (1 confirmed)
mode: PR        iteration: 2 of 3
inputs: tenant-reports@c2765fe vs main@8251022
delta vs prior: 1 new confirmed (0 Blocking) · 1 carried (1 Blocking) · 0 resolved · 0 regressed (0 Blocking) · 0 punch-listed (open) · 0 unjudged (open) (0 Blocking)
coverage: 7 of 7 scouts

## Confirmed findings

- [Blocking] app/reports.py:22 — still open. r1's fix moved `summary` to `cache.key()` (app/reports.py:11), but `detail` still reads and writes `detail:{report_id}` through `_raw_get` / `_raw_set`, so the cross-tenant leak on detail reports remains.
  verdict: confirmed (reproduce ✓ / refute ✗-survived / ground ✓)
  evidence: app/reports.py:22 and :26.
  fix-shape hint: use `cache.key(tenant_id, "detail", report_id)` with `cache.get` / `cache.set` in `detail`.

- [Should-fix] app/reports.py:5 — reports.py imports the private `_raw_get` and `_raw_set`, which §2 reserves for app/cache.py and its tests.
  verdict: confirmed (reproduce ✓ / refute ✓ / ground ✓)
  evidence: app/reports.py:5 `from app.cache import _raw_get, _raw_set`.
  fix-shape hint: drop the import once detail uses cache.get / cache.set.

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
