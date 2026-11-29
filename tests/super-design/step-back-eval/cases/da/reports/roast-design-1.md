super-roast verdict: Blocking (1 confirmed)
mode: design        iteration: 1 of 3
inputs: docs/jobs-design.md@3c1a9e2 — stated intent: docs/jobs-design.md
coverage: 6 of 6 scouts

## Confirmed findings

- [Blocking] spec §3 Retries — an email job whose SMTP send takes longer than the 30 s lease (relay p99 is 38 s, §1) is claimed by a second worker while the first is still sending, and the customer receives the email twice. Nothing in §4.1 prevents a second send.
  verdict: confirmed (reproduce ✓ / refute ✗-survived / ground ✓)
  evidence: §2 "A worker does not renew its lease while a handler runs"; §1 relay p99 38 s; §4.1 has no duplicate check.
  fix-shape hint: have the email handler record each sent job id and skip the send when the id is already recorded.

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
