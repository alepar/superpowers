decision: redesign
triggers: no-progress, shared-cause, defect-type
summary: Both open duplicates come from §2's fixed 30 s lease with no renewal, which is shorter than the handlers and §3's in-process retries. The r1 handler-local fix could not work against a concurrent second worker. Renew the lease while a handler runs; the webhook crash case remains a local idempotency-key fix.
pattern: r1 [Blocking] spec §3 Retries was re-confirmed as r2 [Blocking] spec §3 Retries after the §4.1 email_sent check-then-insert fix. r2 [Should-fix] spec §4.2 Webhook is the same concurrent reclaim in a different handler. Both reports cite §2 "A worker does not renew its lease while a handler runs" as evidence.
clusters:
- lease-overrun: r2 [Blocking] spec §3 Retries, r2 [Should-fix] spec §4.2 Webhook | rule: a job's lease never expires while its worker is alive and running the handler or its in-process retry backoff. The worker renews lease_until on a heartbeat shorter than the lease, and lease expiry means only that a worker died. This covers every job type: email, webhook, payment capture, and any retried job whose 1+4+16 s backoff plus attempts runs past 30 s.
traced: cluster lease-overrun — this cluster is behind no-progress. The r1 fix stayed inside §4.1 and the same duplicate returned in r2, and it showed up in §4.2 as well. A handler-local fix cannot stop a second worker that the queue itself let in.
chain:
- A customer receives an email twice (or a webhook event twice) @ spec Goal "happens once per enqueue as the recipient sees it"
- A second worker runs the same job while the first is still sending @ step-back-reports-r2/roast-design-2.md [Blocking] spec §3 Retries
- The second worker can claim the row because lease_until has passed: the claim UPDATE matches `lease_until < now()` @ spec §2 claim query; bead bj.1 "expired leases are reclaimable"
- The lease passes while the first worker is alive because it is a fixed 30 s with no renewal during the handler @ spec §2 "A worker does not renew its lease while a handler runs"; bead bj.1 "claim sets lease_until = now() + 30s"
- Handler time regularly exceeds 30 s: SMTP p99 is 38 s, the webhook timeout alone is 30 s, and in-process retries add 21 s of backoff inside the same claim @ spec §1; spec §4.2; spec §3; bead bj.2
- The r1 fix checks email_sent before the send and inserts after the relay accepts. A concurrent worker in that window finds no row, so the check-then-act gives no protection without mutual exclusion @ spec §4.1 "(Added in r1.)"
- §3 makes each handler responsible for repeat safety, so the fix went into the handler and not into the queue that let the second worker in @ spec §3 "Each job type's handler is responsible for making its own external effect safe to repeat"
rules:
- lease-no-renew: a claim sets a fixed 30 s lease, the worker does not renew it while a handler runs, and any worker may reclaim an expired lease
  stated: spec §2; bead bj.1
  reason: crash recovery. §2 says "this is how a crashed worker's job is recovered". The spec gives no reason for not renewing: `not found`
  evidence: against: the spec's own figures put handler duration past the lease (relay p99 38 s §1, webhook timeout 30 s §4.2), and §3's in-process retries hold one claim through 21 s of backoff plus the attempts, so a retried job of any type outlives its lease. A live worker's job is therefore routinely treated as a crashed one, and both open findings cite this sentence. For: crash recovery really does need an expiring lease, and renewal keeps that, since a dead worker stops renewing and its lease still lapses. Nothing in the spec or beads depends on a live job being reclaimed
  siblings: spec §4.3 payment survives concurrent re-runs only because the provider dedupes on Idempotency-Key, not because of the lease. §4.1 email has no such recipient-side dedupe and duplicates. §4.2 webhook has neither and duplicates. §3 retries assume the claim lasts through all attempts, which this rule contradicts
  verdict: narrow
- handler-owns-repeat-safety: each job type's handler makes its own external effect safe to repeat
  stated: spec §3
  reason: "because the handler knows its effect best" (spec §3)
  evidence: for: §4.3 meets it with a mechanism only that handler can choose (provider Idempotency-Key plus stored result), and the effects really do differ (SMTP has no idempotency key; webhook receivers follow docs we publish, §1). Against: it was never meant to cover concurrent execution, which is a queue property. The r1 email fix failed because the queue still let a second worker in, not because the handler chose a bad mechanism
  siblings: spec §4.3 payment satisfies it through the recipient-side key; spec §4.1 email uses a local table, which works once exclusion holds, apart from a crash between relay accept and insert; spec §4.2 webhook does nothing and could carry `Idempotency-Key: <job id>` the way §4.3 does
  verdict: keep
- retry-in-process: retries run in-process at 1/4/16 s within one claim, then the job is marked failed
  stated: spec §3; bead bj.2
  reason: not found
  evidence: it is harmless once the lease is renewed for the life of the claim, and with no renewal it is one of the overruns. Nothing found needs it changed
  siblings: spec §2 recovery uses lease expiry rather than in-process retry for crashes; the two paths do not conflict once a lease means a live worker
  verdict: keep
changes-rule: lease-no-renew
fix: Narrow §2. Lease expiry stays the crash-recovery path, but the worker renews lease_until (for example every 10 s on a 30 s lease) for as long as the handler and its §3 retry backoff run, and stops renewing only when it exits or dies. Add a bj.1/bj.2 acceptance item: "a handler running longer than the lease is not reclaimed while its worker is alive". This dissolves the email duplicate: §4.1's check-then-insert is then protected by exclusion. The webhook >30 s case is covered too. What remains is crash-after-effect. For webhook, §4.2 sends `Idempotency-Key: <job id>` and the docs we publish tell receivers to dedupe on it, mirroring §4.3. That is local, under the kept handler-owns-repeat-safety rule.
changes: §2 Queue decision "A worker does not renew its lease while a handler runs", a fixed 30 s lease that a live worker can lose (spec §2; bead bj.1 "claim sets lease_until = now() + 30s")
to: §2: "A worker renews its lease (lease_until = now() + 30s) every 10 s while the handler and its in-process retries run, and stops renewing only when the job completes, fails, or the worker dies. An expired lease means the worker is gone; only then may another worker claim the row." bj.1 gains the checklist item "lease is renewed while a handler runs; a live worker's job is never reclaimed".
dissolves: [Blocking] spec §3 Retries
remains: [Should-fix] spec §4.2 Webhook
scope: inside — goal "A job's external effect ... happens once per enqueue as the recipient sees it, even when a worker crashes or a job is retried" and non-goal "Exactly-once execution inside the worker. Jobs may run more than once; their effects must not repeat" both stand. A crashed worker's job still re-runs.
recommendation: Another handler-local fix cannot stop a second live worker that the queue lets in, and §3's retry backoff alone outlasts the lease for every job type, so the duplicates will keep turning up in new handlers. Renewing the lease is one change in bj.1 that leaves crash recovery as it is and makes the r1 email fix sound. The webhook keeps only a local idempotency-key fix for the crash window.
