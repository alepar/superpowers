decision: local
summary: the refresh rule stands; fix the one handler that skips it
triggers: no-progress
pattern: none
clusters: none
trigger-dispute: every rule on the traced chain keeps; see rules:
target: refresh happens in one place ahead of every handler; gives up per-handler retry policy
chain:
- the handler reads the token after expiry @ auth/token-refresh.ts:88
- handlers refresh their own token @ spec §4.3
rules:
- handler-refresh: each handler refreshes its own token
  stated: spec §4.3
  reason: handlers own their retry budget (spec §4.3 para 2)
  evidence: the batch handler holds a 30s retry budget the middleware cannot see (jobs/batch.ts:40)
  siblings: jobs/batch.ts:40 refreshes in the handler; api/admin.ts:12 too
  verdict: keep
changes-rule: none
