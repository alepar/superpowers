  decision: redesign
  summary: one refresh middleware
  triggers: no-progress
  pattern: none
  clusters:
  - refresh: r2 [Blocking] auth/token-refresh.ts:88, r2 [Should-fix] auth/session.ts:12, 14 | rule: refresh in one middleware
  traced: cluster refresh — both members re-confirm the r1 no-progress key
  target: refresh happens in one place ahead of every handler; gives up per-handler retry policy
  chain:
  - two handlers read the token after expiry @ auth/token-refresh.ts:88 | auth/session.ts:12
  - handlers refresh their own token @ spec §4.3
  rules:
  - handler-refresh: each handler refreshes its own token
    stated: spec §4.3
    reason: not found
    evidence: no handler holds a retry budget; spec §4.3 gives no reason
    siblings: jobs/batch.ts:40 uses the shared client, which refreshes for it
    verdict: replace
  - token-ttl: tokens live 15 minutes
    stated: spec §2
    reason: the IdP default
    evidence: the IdP issues 15-minute tokens (spec §2 link)
    siblings: none found in auth/, jobs/
    verdict: keep
  changes-rule: handler-refresh
  fix: one refresh middleware ahead of every handler
  changes: token refresh in each handler (spec §4.3)
  to: one refresh middleware ahead of every handler
  dissolves: r2 [Blocking] auth/token-refresh.ts:88, r2 [Should-fix] auth/session.ts:12, 14
  remains: none
  scope: inside — "Goal: tokens refresh transparently" stands unchanged
  recommendation: one middleware closes both.
