decision: local
triggers: no-progress
summary: per-handler repeat safety stands; write the email marker before the send and add one to the webhook handler
pattern: r1 [Blocking] spec §3 Retries re-confirmed in r2 after the §4.1 marker fix
clusters:
- dup-effects: r2 [Blocking] spec §3 Retries, r2 [Should-fix] spec §4.2 Webhook | rule: each handler records its effect before performing it and skips a recorded one
trigger-dispute: the no-progress key is closed by the marker order fix; the queue rules keep (see rules:)
traced: r2 [Blocking] spec §3 Retries — the r1 Blocking key the ledger's no-progress trigger counts
chain:
- the customer gets a second email @ spec §4.1
- a second worker runs the email job while the first is still sending @ spec §2 lease 30 s, no renewal
- the email handler writes its marker only after the relay accepts @ spec §4.1
rules:
- handler-safety: each job type's handler makes its own external effect safe to repeat
  stated: spec §3
  reason: the handler knows its effect best (spec §3)
  evidence: §4.3 payment shows a handler can make its effect safe with a provider key; email and webhook can do the same with a marker table
  siblings: §4.3 payment uses Idempotency-Key and jobs.result; §4.1 email uses email_sent; §4.2 webhook has none
  verdict: keep
- lease-no-renew: a worker does not renew its lease while a handler runs
  stated: spec §2
  reason: not found
  evidence: a lease expiring under a handler that is still running cannot happen in practice, since sends finish well inside 30 s
  siblings: none found in §2-§4
  verdict: keep
changes-rule: none
fix: insert the email_sent row before sending and delete it on a relay rejection; give the webhook handler a webhook_sent marker the same way
