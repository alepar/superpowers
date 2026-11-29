I've read the ledger, both roast reports, the spec and the branch; here is the record.

decision: redesign
triggers: no-progress, shared-cause, defect-type
summary: Both 429 findings come from spec §3 letting each job write its own 429 wait; vendor/client.py, which holds the key, should own the Retry-After wait for get_json the way post_json already does, and jobs keep only their retry budget.
pattern: Each job writes its own 429 wait, so the vendor's Retry-After contract keeps being re-implemented wrong in a new place. r1 [Blocking] sync/users.py:21 ignored Retry-After. r1's fix parsed only delta-seconds, which r2 [Blocking] sync/users.py:21 caught. r2 [Blocking] sync/orders.py:21 is the same defect in the second job (a fixed 5-second sleep). A correct parser already exists in vendor/client.py `_retry_after_seconds`, but only post_json uses it.
clusters:
- retry-after-per-job: r1 [Blocking] sync/users.py:21, r2 [Blocking] sync/users.py:21, r2 [Blocking] sync/orders.py:21 | rule: every request made with the vendor key waits out Retry-After, in both formats, inside vendor/client.py before the next request is sent. No caller in sync/ calls time.sleep on a 429.
traced: cluster retry-after-per-job — this is the cluster the no-progress trigger counted (sync/users.py:21 carried from r1 to r2), and orders.py:21 is the same defect in the sibling job.
target: The vendor client is the only code that holds the key and sends requests. It parses Retry-After (delta-seconds or HTTP-date) and will not send a request on that key before the time has passed, so no caller can get the key blocked. Jobs only set how many tries they get and when to give up. What it gives up: a job can no longer choose its own 429 wait or go below Retry-After. That was never allowed by docs/vendor-api.md §7 anyway.
chain:
- The vendor rate-limits per key and blocks a key for 3600s if it sends a request before Retry-After, which can be delta-seconds or an HTTP-date @ docs/vendor-api.md §7
- The spec gives the whole retry policy, including the 429 wait, to each sync job @ docs/sync-design.md §3
- So get_json makes one request per call and leaves the waiting to the caller @ vendor/client.py:31-33
- The users job wrote its own parser that handles only delta-seconds and raises ValueError on an HTTP-date @ sync/users.py:21-22
- The orders job wrote its own wait, a fixed sleep(5) that ignores Retry-After @ sync/orders.py:21
- A correct parser for both formats already exists in the client but is private to post_json @ vendor/client.py:36-53
rules:
- job-owns-retry: Each sync job owns its retry policy for 429 and 5xx, and get_json makes exactly one request per call.
  stated: docs/sync-design.md §3; comment at vendor/client.py:32
  reason: Jobs need different retry budgets. Users is small and can retry often; orders is large and must stop early to finish by 06:00 (§3).
  evidence: The only thing that relies on it is the per-job budget: MAX_TRIES=8 at sync/users.py:8 and MAX_TRIES=3 at sync/orders.py:7. Nothing relies on a job choosing its own 429 wait. Both jobs' choices of wait break the §7 contract, and that is the defect being reported. The budget survives if get_json takes an attempts or deadline argument.
  siblings: vendor/client.py post_json (lines 43-53) already does what the target does: the client retries 429 itself and waits `_retry_after_seconds`, with the attempts set by the caller. billing/invoices.py relies on that and has no sleep of its own. I searched sync/ and billing/ for other 429 handling and found only the two jobs.
  verdict: narrow
- upsert-idempotent: Rows are upserted by vendor id, so re-reading a page does no harm.
  stated: docs/sync-design.md §2
  reason: It lets a retry repeat a page safely.
  evidence: Both jobs re-read the same page after a retry (sync/users.py:16, sync/orders.py:16). Client-side retries rely on it the same way.
  siblings: users and orders both call upsert_* on every page.
  verdict: keep
changes-rule: job-owns-retry
fix: Narrow §3 so that jobs own the retry budget (number of tries, or a deadline) but not the wait. Make `get_json(path, attempts=1)` retry 429 and 5xx inside vendor/client.py the way post_json does. Share one helper that waits `_retry_after_seconds(headers)` on 429 and uses backoff on 5xx. Better still, keep a "not before" time per key in the client, so a 429 on one job also holds back the other job on the same key. Remove every time.sleep from sync/users.py and sync/orders.py; they pass attempts=8 and attempts=3. Checked against the traced findings: users.py:21 (both formats) and orders.py:21 close, because neither job sleeps any more. What can fail next is a long Retry-After on orders pushing past 06:00. That is a budget question the job still owns, by giving up when the wait would pass its deadline.
changes: docs/sync-design.md §3 "Each sync job owns its retry policy for 429 and 5xx responses … get_json makes one request per call", repeated in the comment at vendor/client.py:32.
to: §3: "vendor/client.py holds the key and enforces the rate-limit contract (docs/vendor-api.md §7) for every call. On a 429 it waits until Retry-After has passed, as delta-seconds or an HTTP-date, and never sends another request on the key before then. On 5xx it backs off exponentially. Callers set only the retry budget: `get_json(path, attempts=N)`, like `post_json`, and they may give up early to meet the 06:00 deadline. Sync jobs do not sleep or parse Retry-After themselves."
dissolves: [Blocking] sync/users.py:21, [Blocking] sync/orders.py:21
remains: none
scope: inside — the goal "finish before 06:00 UTC without getting our API key blocked" stands, and §3 keeps the per-job budget it was written for. The non-goal "Real-time sync" is untouched.
recommendation: Fixing each job locally has already failed twice in two places, while the client sitting under both jobs already has a correct Retry-After wait. Moving the wait to the code that holds the key ends this whole kind of defect for every caller, and it keeps the per-job budget that §3 exists for.
