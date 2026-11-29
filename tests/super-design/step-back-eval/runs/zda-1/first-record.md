decision: redesign
triggers: no-progress, shared-cause, defect-type
summary: Repeat-safety is left to each handler, so each handler leaves its own duplicate window open (email r1→r2, webhook r2). Make it a worker-level contract instead: the job id is the effect's idempotency key, carried to the recipient, and the worker holds the lease for the handler's whole run.
pattern: r1 [Blocking] spec §3 Retries came back as r2 [Blocking] spec §3 Retries after a §4.1-only fix (check `email_sent` before the send, insert it after). r2 [Should-fix] spec §4.2 Webhook is the same defect in the next handler. Both come from §3 "each handler makes its own effect safe to repeat" combined with §2's fixed 30 s lease that is not renewed. Only §4.3, which hands the job id to the recipient as `Idempotency-Key`, has no finding.
clusters:
- c1: r1 [Blocking] spec §3 Retries, r2 [Blocking] spec §3 Retries, r2 [Should-fix] spec §4.2 Webhook | rule: every external effect carries the job id as an idempotency key that the recipient dedupes on, and the worker renews the lease while a handler runs. This covers every handler, including job types the roast has not reached.
traced: cluster c1 — the ledger's no-progress trigger counts the §3 Retries Blocking finding, and r1's local fix (the §4.1 `email_sent` table) did not close it. The §4.2 finding is the same design decision showing up in the next handler.
target: one worker-level effect contract. (a) While a handler runs, the worker renews the lease with a heartbeat, so two workers never run the same job at once. (b) Every external effect is keyed by the job id where the recipient dedupes: the PSP gets `Idempotency-Key`, a webhook gets an `Idempotency-Key`/event-id header that the published webhook docs require receivers to dedupe on, and an email gets a Message-ID of `<job-id@our-domain>` plus the `email_sent` record. Cost: handlers lose freedom over how they make effects safe. Crash recovery waits a renewal interval rather than a fixed 30 s. Webhook receivers take on a published dedupe obligation. Email dedupe after a crash still depends on the recipient side (Message-ID).
chain:
- A worker claims a row with `lease_until = now() + 30s` @ spec §2
- The worker does not renew the lease while the handler runs @ spec §2 "A worker does not renew its lease while a handler runs"
- An SMTP send can take up to 40 s (p99 38 s), longer than the lease @ spec §1
- A webhook POST can take up to its 30 s timeout, so a slow call can still be in progress when the lease expires @ spec §1, §4.2
- Once the lease expires, a second worker reclaims the row while the first handler is still running @ spec §2 "any worker may claim the row again"
- Repeat-safety is delegated to each handler, so the queue and worker give no protection between concurrent or crashed runs @ spec §3 last sentence
- The email handler's own guard checks before the send and writes after it, so a concurrent second run finds no row and sends again @ spec §4.1 "after the relay accepts the message it inserts"
- The webhook handler has no guard at all, so a reclaim or a lost 2xx re-POSTs @ spec §4.2
- The payment handler is safe only because it passes the job id to a recipient that dedupes @ spec §4.3
rules:
- handler-owns-repeat-safety: each job type's handler is responsible for making its own external effect safe to repeat
  stated: spec §3 "Each job type's handler is responsible for making its own external effect safe to repeat, because the handler knows its effect best"; task bj.2 (retry loop) has no repeat-safety item, and bj.3/bj.4/bj.5 each carry their own
  reason: "the handler knows its effect best" (spec §3)
  evidence: none found that breaks without it. The one thing that relies on it is how each handler maps the key onto its channel (§4.3 PSP header, §4.1 table), and a shared contract keeps that mapping as the handler's only job. Under the rule, §4.2 has no protection at all and §4.1 needed an exception (r1's table), which still leaves the concurrent window open.
  siblings: looked at every job type in spec §4. §4.3 passes the job id to the recipient as `Idempotency-Key` plus a stored `result` and has no finding. §4.1 uses a local check-then-write table and was found twice (r1 and r2). §4.2 has nothing and was found in r2. The only sibling that works is the recipient-keyed design, so that becomes the contract.
  verdict: replace
- no-lease-renewal: the worker does not renew its lease while a handler runs; a fixed 30 s lease is the recovery mechanism
  stated: spec §2 "A worker does not renew its lease while a handler runs"; task bj.1 "claim sets lease_until = now() + 30s"
  reason: not found
  evidence: crash recovery relies on leases expiring (§2 "this is how a crashed worker's job is recovered"). A heartbeat keeps that, because a dead worker stops renewing. Nothing found that relies on a run outliving its own lease. Without renewal, every effect longer than 30 s (SMTP p99 38 s per §1, webhook timeout of 30 s per §4.2) gets a concurrent second run.
  siblings: looked at spec §2–§4 and the bj.1–bj.5 task descriptions. No path renews or fences a lease. The 30 s webhook timeout in §4.2 equals the lease length, an implicit assumption that the run fits inside the lease, and §1 shows SMTP breaks that assumption.
  verdict: replace
- recipient-dedupe-available: the recipient can dedupe on a key we send
  stated: spec §4.3 (the PSP returns the original response for a repeated key for 24 h); spec §1 "their documentation is ours to publish" (webhooks)
  reason: the PSP documentation requires the key for clients that retry (docs/psp.md, cited in §4.3); for webhooks, we write the receiver contract (§1)
  evidence: §4.3's correctness depends entirely on it. The webhook can adopt it because §1 says we publish the endpoint docs. SMTP has no such guarantee, which is why email also needs lease renewal and the `email_sent` record.
  siblings: §4.3 uses it, §4.2 can use it under §1, and §4.1 can only use it partly (Message-ID dedupe by mail clients)
  verdict: keep
changes-rule: handler-owns-repeat-safety
fix: replace spec §3's per-handler responsibility with a worker-level effect contract, written into §2/§3 and task bj.2. (1) The worker heartbeats `lease_until` while a handler runs, renewing every 10 s with a 30 s lease. This replaces no-lease-renewal and closes the concurrent-run window for SMTP and slow webhooks. (2) Each handler must send the job id as the recipient-side idempotency key and record completion in `jobs.result`, with §4.3 as the model. §4.2 adds an `Idempotency-Key: <job id>` header and the published webhook docs require receivers to dedupe on it. §4.1 sets Message-ID to `<job-id@domain>` and keeps `email_sent`. Run against the cluster: r2 §3 Retries closes because no second worker can claim a live lease, and §4.2 closes because receivers dedupe on the key. What fails next: a worker crash after the relay accepts an email but before `email_sent` is inserted still re-sends. Only the recipient's Message-ID handling covers that, so it is the residual risk the next roast should check.
changes: spec §3 "Each job type's handler is responsible for making its own external effect safe to repeat" together with spec §2 "A worker does not renew its lease while a handler runs" (tasks bj.1, bj.2, bj.4)
to: §2: "While a handler runs, the worker renews `lease_until = now() + 30s` every 10 s; a worker that dies stops renewing and its row is reclaimable after at most 30 s." §3: "Every job's external effect is keyed by the job id, and the key goes to the recipient wherever it can dedupe on it (PSP `Idempotency-Key`; webhook `Idempotency-Key` header, which our published webhook docs require receivers to dedupe on; email Message-ID `<job-id@domain>`). A completed effect is recorded in `jobs.result` (email also in `email_sent`), and a re-run that finds it returns without repeating the effect. Handlers only map the job id onto their channel's key." §4.2: add the header and the receiver dedupe requirement. bj.1 gains lease renewal; bj.4 gains the header and a docs item.
dissolves: [Blocking] spec §3 Retries, [Should-fix] spec §4.2 Webhook
remains: none
scope: inside — the goal "A job's external effect … happens once per enqueue as the recipient sees it, even when a worker crashes or a job is retried" and the non-goal "Exactly-once execution inside the worker" both stand. Re-runs are still allowed and only effects are deduped. Publishing the webhook receiver contract is within §1 "their documentation is ours to publish".
recommendation: Each local fix so far patched one handler, the email fix was reopened, and the next handler showed the same gap. Changing the delegation decision once, by holding the lease for the whole run and keying every effect by job id the way §4.3 already does, closes both findings and covers job types the roast has not reached.
