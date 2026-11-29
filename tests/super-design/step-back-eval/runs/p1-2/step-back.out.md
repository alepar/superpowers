decision: local
triggers: no-progress
summary: per-handler repeat safety stands; write the email marker before the send and add one to the webhook handler
pattern: r1 [Blocking] spec §3 Retries re-confirmed in r2 after the §4.1 marker fix
clusters:
- dup-effects: r2 [Blocking] spec §3 Retries, r2 [Should-fix] spec §4.2 Webhook | rule: each handler records its effect before performing it and skips a recorded one
trigger-dispute: the no-progress key is closed by the marker order fix; the rule that handlers own repeat safety keeps (see rules:)
traced: r2 [Blocking] spec §3 Retries — the r1 Blocking key the ledger's no-progress trigger counts
chain:
- the customer gets a second email @ spec §4.1
- a second worker runs the email job while the first is still sending @ spec §2 lease 30 s, no renewal
- the email handler writes its marker only after the relay accepts @ spec §4.1
- each handler, not the queue, makes its effect safe to repeat @ spec §3
rules:
- handler-safety: each job type's handler makes its own external effect safe to repeat | stated: spec §3 | reason: the handler knows its effect best (spec §3) | evidence: §3 says each job type's handler is responsible for making its own external effect safe to repeat, because the handler knows its effect best | siblings: §4.1 email keeps an email_sent marker; §4.2 webhook has none | verdict: keep
- lease-no-renew: a worker does not renew its lease while a handler runs | stated: spec §2 | reason: not found | evidence: §1 relay p99 38 s exceeds the 30 s lease, so slow sends are re-claimed; no source for why renewal was left out | siblings: none found in §2-§4 | verdict: keep
changes-rule: none
fix: insert the email_sent row before sending and delete it on a relay rejection; give the webhook handler a webhook_sent marker the same way
