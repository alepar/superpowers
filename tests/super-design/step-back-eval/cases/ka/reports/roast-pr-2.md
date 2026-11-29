super-roast verdict: Blocking (2 confirmed)
mode: PR        iteration: 2 of 3
inputs: vendor-sync@5e9a28d vs main@9d4ca19
delta vs prior: 1 new confirmed (1 Blocking) · 1 carried (1 Blocking) · 0 resolved · 0 regressed (0 Blocking) · 0 punch-listed (open) · 0 unjudged (open) (0 Blocking)
coverage: 7 of 7 scouts

## Confirmed findings

- [Blocking] sync/users.py:21 — still open after r1's fix. At sync/users.py:22, `int(e.headers.get("Retry-After", "1"))` raises ValueError when the vendor sends Retry-After as an HTTP-date, which docs/vendor-api.md §7 allows; the exception escapes the retry loop and the job dies mid-run.
  verdict: confirmed (reproduce ✓ / refute ✗-survived / ground ✓)
  evidence: sync/users.py:21; docs/vendor-api.md §7 "either delta-seconds … or an HTTP-date".
  fix-shape hint: parse both forms of Retry-After in the users job (delta-seconds, or an HTTP-date via email.utils.parsedate_to_datetime).

- [Blocking] sync/orders.py:21 — on a 429 the orders job sleeps a fixed 5 seconds and ignores Retry-After, so the vendor blocks the key for an hour (docs/vendor-api.md §7).
  verdict: confirmed (reproduce ✓ / refute ✓ / ground ✓)
  evidence: sync/orders.py:21 `time.sleep(5)`.
  fix-shape hint: honour Retry-After in the orders job's retry loop, as the users job now does.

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
