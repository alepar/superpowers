super-roast verdict: Blocking (1 confirmed)
mode: design        iteration: 2 of 3
inputs: docs/jobs-design.md@8b72d40 — stated intent: docs/jobs-design.md
delta vs prior: 1 new confirmed (0 Blocking) · 1 carried (1 Blocking) · 0 resolved · 0 regressed (0 Blocking) · 0 punch-listed (open) · 0 unjudged (open) (0 Blocking)
coverage: 6 of 6 scouts

## Confirmed findings

- [Blocking] spec §3 Retries — still open after r1's fix. §4.1 checks `email_sent` before the send and writes it after the relay accepts, so a second worker that claims the expired lease during a 38 s send finds no row and sends again.
  verdict: confirmed (reproduce ✓ / refute ✗-survived / ground ✓)
  evidence: §4.1 "after the relay accepts the message it inserts"; §2 no lease renewal; §1 relay p99 38 s.
  fix-shape hint: insert the `email_sent` row before sending (in the same transaction as the claim), and delete it if the relay rejects the message.

- [Should-fix] spec §4.2 Webhook — a webhook whose endpoint answers in more than 30 s, or whose 2xx is lost to a worker crash, is POSTed again on the next claim or retry, and the customer processes the event twice. §4.2 has no duplicate protection at all.
  verdict: confirmed (reproduce ✓ / refute ✓ / ground ✓)
  evidence: §4.2 30 s timeout; §2 lease 30 s with no renewal; §3 handler owns repeat safety.
  fix-shape hint: add a `webhook_sent` table to the webhook handler, as §4.1 does for email.

## Not verified (beyond panel cap)
- none

## Not verified (dedupe failed or judge lost)
- none

## Beyond remainder cap (count only)
- none

## Rejected (with reason)
- none

## Unverified nits (spot-checked)
- none

## Escalations (need human)
- none

## Prior findings (no current packet)
- none
