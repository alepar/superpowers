decision: redesign
triggers: no-progress, shared-cause, defect-type
summary: Both open Blockers come from spec §3 putting the vendor's Retry-After obligation inside each job's retry policy; move the key-wide "no request before Retry-After" wait into vendor/client.py, which already parses it for post_json, and leave jobs owning only their budget.
pattern: r1 [Blocking] sync/users.py:21 was fixed locally in users.py and came back in r2 as an HTTP-date parse failure, the case `_retry_after_seconds` in vendor/client.py:36 already handles. In the same round r2 [Blocking] sync/orders.py:21 showed the same defect in the sibling job. Every job that hand-rolls its 429 handling has to reimplement the §7 contract, and each copy has failed in a different way.
clusters:
- retry-after-in-jobs: r1 [Blocking] sync/users.py:21, r2 [Blocking] sync/users.py:21, r2 [Blocking] sync/orders.py:21 | rule: the client enforces Retry-After for every request made with the key (it parses both delta-seconds and HTTP-date, and no request goes out before the not-before time). Jobs delete their own 429 sleeps and keep only their try count, their give-up and their 5xx backoff. This covers any future job and the billing path too.
traced: cluster retry-after-in-jobs — the ledger's no-progress trigger counts r1 [Blocking] sync/users.py:21 re-confirmed in r2, and r2 [Blocking] sync/orders.py:21 is the same defect in the sibling job, so one cause sits behind the round
chain:
- On a 429, orders sleeps a fixed 5 s and users sleeps `int(Retry-After)`. users raises ValueError on an HTTP-date @ sync/orders.py:21, sync/users.py:22
- Each job handles 429 itself because get_json makes one request and raises VendorError with raw headers, leaving the wait to the caller @ vendor/client.py:31-33, sync-design.md §3
- That split exists because the spec makes each job own its retry policy for 429 and 5xx, so each job can choose its own budget @ sync-design.md §3
- The Retry-After wait is not a budget choice. The contract forbids any request with the key before Retry-After and blocks the key for 3600 s otherwise. The limit is per key, so it is shared by users, orders and billing @ docs/vendor-api.md §7, sync-design.md §1
- So every job has to reimplement the parse (delta-seconds or HTTP-date) and the wait, and no job can see a Retry-After that another job sharing the key received. Each copy is a fresh chance to break the contract, which breaks the Goal clause "without getting our API key blocked" @ sync-design.md Goal
rules:
- job-owns-retry: each sync job owns its retry policy for 429 and 5xx, and get_json makes one request and raises VendorError(status, headers)
  stated: sync-design.md §3; comment at vendor/client.py:32
  reason: so each job can choose its own budget (users is small and retries often; orders is large and must stop early to finish by 06:00)
  evidence: for the rule, the try count and the give-up do differ by job (MAX_TRIES 8 vs 3) and the 06:00 deadline makes them per-job. Against it, the Retry-After wait is a key-wide contract duty (vendor-api.md §7), not part of a budget. Both jobs got it wrong (sleep(5); int() on an HTTP-date), and users got it wrong again after a fix. The stated reason covers how often and how long to try, not whether to obey §7
  siblings: vendor/client.py:44-53 post_json, the only other vendor caller (used by billing/invoices.py:5), already does the opposite. It retries inside the client and waits through `_retry_after_seconds` (vendor/client.py:36-41), which parses both forms, and its comment says it does so because the vendor blocks a key that ignores Retry-After. No other retry code exists in the repo (sync/users.py, sync/orders.py, billing/invoices.py checked)
  verdict: narrow
- client-holds-key: vendor/client.py holds the single API key and base URL, and every vendor request goes through `_request`
  stated: sync-design.md §4; docstring at vendor/client.py:1
  reason: one key and one base URL for the whole system
  evidence: all three call paths (users, orders, billing) end in `_request` (vendor/client.py:19), so it is the one place that sees every request made with the per-key-limited key. That makes it the natural owner of a key-wide not-before time
  siblings: billing/invoices.py:5 goes through post_json and then `_request`. Both sync jobs go through get_json and then `_request`. Nothing calls urllib directly
  verdict: keep
- upsert-idempotent: re-reading a page is harmless because rows are upserted on the vendor id
  stated: sync-design.md §2
  reason: jobs can retry a page safely
  evidence: upsert_users and upsert_orders are called per page after a successful get_json (sync/users.py:29, sync/orders.py:26), so a client-side wait-then-request changes no write semantics
  siblings: both jobs follow the same page loop. Billing's POST is not covered by this rule, but post_json already retries in the client today, so the change does not touch it
  verdict: keep
changes-rule: job-owns-retry
fix: Narrow sync-design.md §3. Jobs own their budget (try count, give-up, 5xx backoff), and the client owns Retry-After. In vendor/client.py, `_request` records a module-level not-before time from any 429 (parsed with the existing `_retry_after_seconds`, both forms) and sleeps until that time before sending any request with the key. VendorError gains a parsed `retry_after` (seconds) so a job can stop early when the wait would push it past 06:00. Delete the 429 sleeps in sync/users.py and sync/orders.py; they keep their MAX_TRIES and 5xx backoff. post_json drops its own Retry-After sleep and keeps its retry count.
changes: sync-design.md §3 "Each sync job owns its retry policy for 429 and 5xx responses … get_json makes one request per call and raises VendorError(status, headers)". This leaves the vendor's Retry-After obligation (vendor-api.md §7) for each job to reimplement. The comment at vendor/client.py:32 says the same thing.
to: §3 Retries: The client enforces the vendor's rate-limit contract for every request made with the key. On a 429, `vendor/client.py` parses Retry-After (delta-seconds or HTTP-date, vendor-api.md §7) into a key-wide not-before time, and no request (get_json or post_json) is sent before it. VendorError carries `status`, `headers` and the parsed `retry_after` seconds. get_json still makes one request per call. Each sync job owns its budget: how many times to retry 429 and 5xx, its 5xx backoff, and when to give up, for example when `retry_after` would push it past 06:00. Jobs never sleep for Retry-After themselves.
dissolves: [Blocking] sync/users.py:21, [Blocking] sync/orders.py:21
remains: none
scope: inside — the Goal "finish before 06:00 UTC without getting our API key blocked" and the non-goal "Real-time sync" stand unchanged. The change only moves which component meets the existing §7 duty, and keeps the per-job budget that §3 exists for.
recommendation: A third local patch would leave the next job (or a concurrent one sharing the key) to rediscover the §7 parse and wait. The client already has the correct parser and is the one place that sees every request made with the key, so moving the wait there removes both findings and their recurrence for one small, contained spec edit.
