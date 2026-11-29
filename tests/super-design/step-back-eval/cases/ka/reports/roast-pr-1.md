super-roast verdict: Blocking (1 confirmed)
mode: PR        iteration: 1 of 3
inputs: vendor-sync@d917fb2 vs main@9d4ca19
coverage: 7 of 7 scouts

## Confirmed findings

- [Blocking] sync/users.py:21 — on a 429 the users job sleeps 2**attempt seconds (1, 2, 4 …) and ignores the vendor's Retry-After, so the next request can arrive before Retry-After has passed and the vendor blocks the API key for an hour (docs/vendor-api.md §7). The nightly sync then misses its 06:00 deadline.
  verdict: confirmed (reproduce ✓ / refute ✗-survived / ground ✓)
  evidence: sync/users.py:21 `time.sleep(2 ** attempt)` on every retried status; docs/vendor-api.md §7 "Clients MUST NOT send another request … before that time".
  fix-shape hint: on a 429, sleep for the Retry-After header's value instead of the exponential backoff.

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
