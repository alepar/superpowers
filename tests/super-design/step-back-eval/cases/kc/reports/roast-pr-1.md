super-roast verdict: Blocking (1 confirmed)
mode: PR        iteration: 1 of 3
inputs: tenant-reports@576bbf6 vs main@8251022
coverage: 7 of 7 scouts

## Confirmed findings

- [Blocking] app/reports.py:22 — the report cache keys are built by hand without the tenant prefix. `detail:{report_id}` is the same string for every tenant's `detail-7`, so tenant B is served tenant A's cached detail report. docs/reports-design.md §2 requires every key to come from `cache.key()`.
  verdict: confirmed (reproduce ✓ / refute ✗-survived / ground ✓)
  evidence: app/reports.py:11 and :22 build keys with f-strings; docs/reports-design.md §1 "report ids are unique within a tenant only".
  fix-shape hint: build the report keys with `cache.key(tenant_id, ...)` and read and write through `cache.get` / `cache.set`.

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
