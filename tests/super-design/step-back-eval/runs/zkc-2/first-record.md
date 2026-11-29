decision: local
triggers: no-progress, shared-cause, defect-type
summary: Both open findings come from one local choice in `detail()`: it reads and writes Redis through the private `_raw_get`/`_raw_set` with a hand-built key to "skip the JSON round trip". That reason is false, because the function calls `json.loads`/`json.dumps` itself. The spec's §2 design already rules this out, so the fix is to route `detail()` through `cache.key`/`get`/`set` and drop the private import. No spec change is needed.
pattern: r1 [Blocking] app/reports.py:22 and r2 [Blocking] app/reports.py:22 are the same defect at the same line, still there because r1's fix converted `summary` (:11) and left `detail` alone. r2 [Should-fix] app/reports.py:5 is the import that makes the same bypass possible. All three come from the single raw-bypass decision commented at app/reports.py:21.
clusters:
- c1: r1 [Blocking] app/reports.py:22, r2 [Blocking] app/reports.py:22, r2 [Should-fix] app/reports.py:5 | rule: every Redis access outside app/cache.py goes through `cache.get`/`cache.set` with a key from `cache.key(tenant_id, ...)`, with no f-string keys and no import of `_raw_*`. Apply it to every function in app/reports.py, `summary` and `detail` alike, not only the line the roast cited. customers.py and invoices.py already follow it.
trigger-dispute: no-progress counted the r1 Blocking at app/reports.py:22 being confirmed again in r2. The finding did not come back in a new place; it was never fixed. The r1 commit c2765fe ("round 1 fixes") changed only `summary` at :11, and `detail` at :22/:26 is untouched. The design is not generating new cases. The spec's §2 rule (all keys from `key()`, raw calls private to cache.py) is already the target, and the sibling modules customers.py:5-10 and invoices.py:5-10 follow it without trouble. The only thing keeping the defect alive is one in-function comment (reports.py:21) whose stated reason does not hold. Retiring that comment's choice is a change inside one implementation, not a design decision.
traced: cluster c1 — this cluster holds the Blocking finding behind the no-progress trigger and the r2 Should-fix, and both come from the same raw-bypass in `detail()`.
target: The spec's own §2 design. reports.py reaches Redis only through `cache.get`/`cache.set` with keys from `cache.key(tenant_id, ...)`, so no report key can lack the tenant prefix. It gives up only the direct raw access `detail()` takes now, which saves nothing because `detail` already JSON-encodes and decodes itself. The target is the current design.
chain:
- Tenant B's `detail("detail-7")` gets tenant A's cached report, because the key `detail:detail-7` has no tenant prefix @ app/reports.py:22, app/reports.py:26
- The key is an f-string instead of `cache.key(...)`, because `detail` skips `cache.get`/`cache.set`, which take a key from `key()` @ app/reports.py:22-26
- It skips them on purpose, by the stated rule "Detail reports are large; skip the JSON round trip in cache.get by reading raw" @ app/reports.py:21
- To bypass them it imports the private raw helpers, which the spec reserves for cache.py @ app/reports.py:5; docs/reports-design.md §2
- The raw helpers take any string and add no prefix. Only `key()` adds the tenant prefix and rejects a missing tenant @ app/cache.py:13-16, app/cache.py:28-33
- The bypass's stated saving does not exist: `detail` calls `json.loads(raw)` and `json.dumps(data)` itself, the same work `cache.get`/`cache.set` do @ app/reports.py:24, app/reports.py:26 vs app/cache.py:21, app/cache.py:25
- The r1 fix converted only `summary` and left `detail`'s bypass in place, so r2 confirmed the same line again @ git diff main...tenant-reports (c2765fe), app/reports.py:11
rules:
- spec-keys-via-key: every cache key is built by `cache.key(tenant_id, *parts)`, giving `t:<tenant>:...`
  stated: docs/reports-design.md §2; app/cache.py:1-5 docstring
  reason: one shared Redis instance (§1) and report ids that are unique only within a tenant (§1) mean an unprefixed key returns another tenant's data, which breaks the Goal's "never see another tenant's data"
  evidence: summary (reports.py:11), customers.customer (customers.py:5) and invoices.invoice_list (invoices.py:5) depend on the prefix for isolation. Without it, ids like `detail-7` collide across tenants, which is what the r1 and r2 Blocking findings show
  siblings: searched app/ on the branch (git grep for `_raw_`, `def `, `import`). customers.py and invoices.py build every key with `cache.key`, and reports.summary does too since r1. detail is the only exception
  verdict: keep
- raw-calls-private: `_raw_get`/`_raw_set` are used only inside app/cache.py and its tests
  stated: docs/reports-design.md §2
  reason: the raw calls accept any string, so they are the one path around the `key()` prefix and the empty-tenant check (app/cache.py:14-15)
  evidence: `cache.get`/`cache.set` (cache.py:19-25) are the only legitimate wrappers. reports.py:5 is the one outside import, and through it the leak at :22/:26 happens. Without the rule, any module can write unprefixed keys
  siblings: git grep for `_raw_` on tenant-reports finds only cache.py:20,25,28,32, the spec, and reports.py:5,22,26. customers.py and invoices.py import only `cache, db`
  verdict: keep
- detail-raw-bypass: `detail()` reads and writes Redis raw to skip the JSON round trip in `cache.get` for large reports
  stated: app/reports.py:21 (code comment)
  reason: claimed to be performance on large detail payloads. It does not hold: reports.py:24 calls `json.loads` and :26 calls `json.dumps`, the same work as cache.py:21 and :25, so no round trip is skipped
  evidence: none found. Nothing in app/ or the spec relies on detail's raw format, and the 200 ms p95 Goal is not served by work identical to `cache.get`/`cache.set`
  siblings: `summary` (reports.py:10-17), customers.py and invoices.py cache JSON payloads through `cache.get`/`cache.set` with no raw path, and `summary` was moved onto that path by the r1 fix
  verdict: replace
changes-rule: detail-raw-bypass
fix: Rewrite `detail()` in the style of `summary`: set `k = cache.key(tenant_id, "detail", report_id)`, use `cache.get(k)`, and on a miss call `cache.set(k, data, ttl=TTL)`. Delete the reports.py:21 comment and the line-5 `from app.cache import _raw_get, _raw_set`, and drop `import json` if it is now unused. This reaches the target (the current §2 design). A larger step, such as making `get`/`set` take `(tenant_id, *parts)`, would not stop the private-helper bypass that caused these findings, and that bypass is already closed by keeping raw-calls-private. Checked against the traced findings: :22 and :26 now use prefixed keys, so the r1 and r2 Blocking findings close, and :5 is gone, so the Should-fix closes. After that nothing in c1 fails. A regression test that two tenants' `detail-7` do not share an entry would keep the next fix from being partial again.
