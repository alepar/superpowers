Checked the ledger, both roast reports, the spec and the branch; the record follows.

decision: local
triggers: no-progress, shared-cause, defect-type
summary: Both open findings come from one shortcut inside `detail()`. It calls `_raw_get` and `_raw_set` directly to "skip the JSON round trip", but it still encodes and decodes JSON itself. The spec's §2 rule is sound, and `customers.py` and `invoices.py` already follow it. Fix: route `detail` through `cache.key`/`cache.get`/`cache.set` and drop the private import.
pattern: r1 [Blocking] app/reports.py:22 named the hand-built keys at :11 and :22. The r1 fix (c2765fe, a one-line change) moved only `summary` (:11) onto `cache.key()`. `detail` kept its raw-call shortcut, so r2 re-confirmed :22 and found the private import the shortcut needs (r2 [Should-fix] app/reports.py:5). It is one decision that has not yet been fixed, not a weakness moving to new places.
clusters:
- raw-bypass: r1 [Blocking] app/reports.py:22, r2 [Blocking] app/reports.py:22, r2 [Should-fix] app/reports.py:5 | rule: every cache read and write in reports.py goes through `cache.key(tenant_id, ...)` + `cache.get`/`cache.set`; no module outside app/cache.py imports or calls `_raw_get`/`_raw_set` or builds a key string by hand.
trigger-dispute: The no-progress trigger counts r1 [Blocking] app/reports.py:22 re-confirmed in r2, but the r1 fix never touched :22. Commit c2765fe changes one line, the `summary` key at :11. `detail` (:22, :26) is byte-for-byte the epic-work version. Nothing was tried and failed, so no design is resisting fixes. The rule the findings enforce (spec §2) is kept with evidence: it protects the Goal's "never see another tenant's data", and `customers.py` and `invoices.py` already follow it without trouble. The one rule that causes the findings is a one-function shortcut in reports.py (a code comment), not a decision of the spec or task tree, so the fix stays inside one implementation.
traced: cluster raw-bypass — all three open-or-carried keys come from `detail()` choosing the raw Redis calls over the `cache` API. The carried Blocking finding is the cross-tenant leak itself.
target: The current spec design, applied fully: the only way to reach Redis is through `cache.key`/`get`/`set`, so no caller can build a key without the tenant prefix. A tenant-less key or a private import cannot occur. It gives up raw-bytes access for large detail payloads, and the current code doesn't actually use that access (it still runs json.dumps/loads).
chain:
- tenant B's `detail(B, "detail-7")` gets tenant A's cached report because both read and write the same Redis key `detail:detail-7` @ app/reports.py:22, app/reports.py:26
- that key has no tenant prefix because `detail` builds it with an f-string instead of `cache.key(tenant_id, ...)` @ app/reports.py:22
- it builds keys by hand because it calls `_raw_get`/`_raw_set`, which take any string, instead of `cache.get`/`cache.set` @ app/reports.py:5, app/reports.py:22
- it calls the raw functions to "skip the JSON round trip in cache.get" for large reports @ app/reports.py:21 (comment)
- yet it runs `json.loads(raw)` and `json.dumps(data)` itself, exactly what `cache.get`/`cache.set` do, so the shortcut saves nothing @ app/reports.py:24, app/reports.py:26 vs app/cache.py:19-25
- the shared Redis and per-tenant report ids make any unprefixed key leak across tenants @ docs/reports-design.md §1
- nothing in the code stops the bypass: `_raw_*` are private only by naming convention, and `cache.py` has no `__all__` and no lint that enforces it @ app/cache.py:28-33
- the r1 fix changed only :11 and left this path as it was @ commit c2765fe (1 insertion, 1 deletion)
rules:
- cache-api-only: every cache key comes from `cache.key(tenant_id, *parts)`; reads and writes go through `cache.get`/`cache.set`; `_raw_get`/`_raw_set` are used only in app/cache.py and its tests
  stated: docs/reports-design.md §2; app/cache.py module docstring
  reason: one shared Redis instance and per-tenant report ids (§1) mean an unprefixed key can return another tenant's report (§2)
  evidence: the Goal's "never see another tenant's data" depends on it. Without it you get the r1/r2 Blocking leak (`detail:detail-7` is shared across tenants). `customers.customer` and `invoices.invoice_list` rely on the `t:<tenant>` prefix to keep keys like `customer:<id>` apart across tenants.
  siblings: app/customers.py:5-10 and app/invoices.py:5-10 both use `cache.key(tenant_id, ...)` + `cache.get`/`cache.set` with TTLs (300, 60). app/reports.py `summary` (:11-16) does the same since c2765fe. `detail` is the only caller in the tree (cache.py, customers.py, invoices.py, reports.py) that does otherwise.
  verdict: keep
- detail-raw-shortcut: `detail()` reads and writes Redis through `_raw_get`/`_raw_set` with a hand-built `detail:{report_id}` key, to avoid the JSON cost in `cache.get`
  stated: app/reports.py:21 (code comment); not in the spec, which says only "cached 5 minutes" for detail (§3)
  reason: performance for large detail reports (comment at app/reports.py:21)
  evidence: none found. `detail` calls `json.loads`/`json.dumps` itself (:24, :26), the same work `cache.get`/`cache.set` do (app/cache.py:19-25), so the shortcut saves no serialization. No benchmark, test or spec clause shows the 200 ms p95 budget needs it. No other caller uses the raw path.
  siblings: app/customers.py and app/invoices.py cache their payloads through `cache.get`/`cache.set` without a raw path. `summary` in the same file dropped its hand-built key in r1. The spec's §3 gives `detail` no special treatment.
  verdict: replace
changes-rule: detail-raw-shortcut
fix: Rewrite `detail` like `summary` and the siblings: `k = cache.key(tenant_id, "detail", report_id)`, `hit = cache.get(k)`, return on hit, then `cache.set(k, data, ttl=TTL)`. Delete `from app.cache import _raw_get, _raw_set` (app/reports.py:5), the `json` import if unused, and the comment at :21. This is the full step to the target, because the target is the current spec design. Optional hardening in app/cache.py: add `__all__ = ["key", "get", "set"]`. Checked against the traced findings: :22 closes (keys become `t:<tenant>:detail:<id>`, unique per tenant), :5 closes (no private import). After that, the remaining exposure is the convention-only privacy of `_raw_*`, which a future caller could bypass again. That is hardening, not an open finding.
