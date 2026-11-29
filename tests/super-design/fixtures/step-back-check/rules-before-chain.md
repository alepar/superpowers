decision: local
triggers: no-progress
clusters: none
trigger-dispute: x
traced: r2 [Blocking] auth/token-refresh.ts:88 — why
target: refresh happens in one place ahead of every handler; gives up per-handler retry policy
rules:
- a: rule a
  stated: s
  reason: r
  evidence: e
  siblings: x
  verdict: keep
- b: rule b
  verdict: bogus
chain:
- step @ loc
changes-rule: none
fix: f
