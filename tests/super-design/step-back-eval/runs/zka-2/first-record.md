Read the ledger, both roast reports, the spec, the branch diff and `vendor/client.py`. Everything I needed was readable. The record follows.

decision: redesign
triggers: no-progress, shared-cause, defect-type
summary: Keeping to Retry-After is a rule per API key, but §3 makes each job handle it alone, so each job gets it wrong in its own way; move the wait into `vendor/client.py` as one not-before gate for the key, and leave only the retry budgets to the jobs.
pattern: r1 [Blocking] sync/users.py:21 (users ignored Retry-After), then r2 [Blocking] sync/users.py:21 (the r1 fix parses only delta-seconds, so an HTTP-date value crashes the job), then r2 [Blocking] sync/orders.py:21 (orders ignores Retry-After with a fixed sleep). All three are one defect, Retry-After handling written by hand in each job. A correct parser already exists in `vendor/client.py` `_retry_after_seconds`, and only `post_json` uses it.
clusters:
- retry-after-per-job: r1 [Blocking] sync/users.py:21, r2 [Blocking] sync/users.py:21, r2 [Blocking] sync/orders.py:21 | rule: no caller of `vendor/client.py` sleeps on or parses Retry-After. The client records a "not before" time for the key on every 429 (both delta-seconds and HTTP-date, through `_retry_after_seconds`) and waits for it before sending any request. Jobs keep only their attempt counts and their 5xx backoff.
traced: cluster retry-after-per-job — the no-progress trigger counts the users.py key, which r2 carried over after a local fix. The new orders.py finding is the same mistake in the job next to it. Together they show the cause is where the wait lives, not any one line.
target: The client owns Retry-After compliance for the key. `_request` waits until the key's not-before time before it sends, and sets that time from every 429. No job, present or future, can send early or misparse the header, and two jobs sharing the key cannot step on each other's waits. What this gives up: a job can no longer choose to wait less than Retry-After. The contract forbids that anyway. Jobs also lose direct control over how long a 429 stalls them; they still control how many times they try.
chain:
- The vendor limits requests per API key and blocks the key for 3600s if any request with it comes before Retry-After, which can be delta-seconds or an HTTP-date @ docs/vendor-api.md §7
- The spec gives each sync job its own retry policy for 429 and 5xx, so budgets can differ @ docs/sync-design.md §3
- `get_json` sends one request and raises `VendorError(status, headers)` with the raw headers; it neither parses nor records Retry-After @ vendor/client.py:31-33
- So each job writes its own 429 wait: users first used `2**attempt`, and the r1 fix changed it to `int(headers["Retry-After"])`, which raises ValueError on an HTTP-date @ sync/users.py:21-22
- Orders, written separately, uses a fixed `time.sleep(5)` and ignores Retry-After @ sync/orders.py:21
- The client already has a correct parser for both formats, used only by `post_json`'s own retry loop, so the knowledge exists but sits in one caller's path @ vendor/client.py:36-53
- The block applies to the whole key, but each job's wait is local to that job. Even two correct jobs could send during the other's Retry-After window, and only a gate at key level (in the client, which holds `KEY`) prevents that @ vendor/client.py:1,9; docs/sync-design.md §4
rules:
- job-owns-retry-policy: each sync job owns its retry policy for 429 and 5xx, including how it waits
  stated: docs/sync-design.md §3; vendor/client.py:32 comment
  reason: different budgets. Users is small and can retry often; orders is large and must stop early to finish by 06:00 (§3)
  evidence: what relies on this is the attempt count and when to give up: users MAX_TRIES=8, orders MAX_TRIES=3 plus RuntimeError (sync/users.py:8, sync/orders.py:7). Nothing relies on a job choosing its own 429 wait. §7 allows only one compliant wait, so there is no per-job choice to keep. Three findings over two rounds come from jobs making that choice.
  siblings: vendor/client.py `post_json` (lines 43-53) already handles this the other way: the client waits for Retry-After itself, using `_retry_after_seconds`, which parses both formats. billing/invoices.py relies on that and does no handling of its own. The two sync jobs are the only callers that wait on their own, and both are wrong.
  verdict: narrow
- single-request-per-call: `get_json` makes exactly one HTTP request per call and does not retry
  stated: docs/sync-design.md §3; vendor/client.py:32
  reason: so the number of attempts stays the job's choice (budget per job)
  evidence: both jobs count attempts per `get_json` call (sync/users.py:14, sync/orders.py:14). If the client retried, orders' 3-try budget would grow with no visible limit and could miss the 06:00 deadline. A gate that waits before sending is not a retry, so this rule and the target can both hold.
  siblings: `post_json` breaks this rule on purpose, because billing must not drop posts (vendor/client.py:44-45). Jobs need control of their budget, so the sync path keeps one request per call.
  verdict: keep
- raw-headers-on-error: `VendorError` gives the caller raw response headers to interpret
  stated: vendor/client.py:12-16
  reason: not found
  evidence: none found besides the two job sleeps that read `e.headers["Retry-After"]`, which are the defects. billing never reads it. Adding a parsed field or a gate breaks nothing.
  siblings: vendor/client.py `_retry_after_seconds` parses the headers inside the client for `post_json`, so parsing already lives in the client
  verdict: keep
changes-rule: job-owns-retry-policy
fix: Narrow §3. Jobs keep their attempt budgets, when they give up and their 5xx backoff; the client owns Retry-After compliance. In `vendor/client.py`, keep a module-level `_not_before` for the key. On any 429, `_request` sets `_not_before = max(_not_before, now + _retry_after_seconds(headers))` before it raises. Every `_request` first sleeps until `_not_before`. `_retry_after_seconds` gets a fallback (for example 60s) when `parsedate_to_datetime` fails on a malformed value. Remove the 429 sleep from sync/users.py and sync/orders.py; they just count the attempt and loop. `post_json`'s own 429 sleep becomes redundant and can go. After this, both traced findings close: no job parses the header, and orders cannot send early. What comes up next is a budget question the job owns: a long Retry-After can use up orders' time before 06:00. Orders already handles that by giving up after 3 tries, and the job can add a deadline check if needed.
changes: docs/sync-design.md §3 "Each sync job owns its retry policy for 429 and 5xx responses", which jobs read as also owning the Retry-After wait; plus the vendor/client.py:32 comment that restates it
to: §3 becomes: "Each sync job owns its retry budget (how many attempts, when to give up, 5xx backoff). `vendor/client.py` owns Retry-After compliance for the key: on any 429 it records the time Retry-After names (delta-seconds or HTTP-date, docs/vendor-api.md §7), and every request through the client waits until that time before it is sent. `get_json` still sends one request per call and never retries. Jobs do not read or sleep on Retry-After."
dissolves: [Blocking] sync/users.py:21, [Blocking] sync/orders.py:21
remains: none
scope: inside — it upholds "finish before 06:00 UTC without getting our API key blocked" and does not touch the non-goal "Real-time sync"
recommendation: The ledger shows one finding fixed locally and then a new mistake in another job, both caused by putting a key-wide contract in each job. The client already holds the key and a correct parser, so a not-before gate there closes both findings and stops the next job from repeating the mistake. Jobs keep the budget control §3 was written to protect.
