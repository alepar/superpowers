# Step-back eval rubric (super-plan-cx0)

Written before any run. Graded blind to arm from a neutral extract of each record (below), except
where a criterion says it is machine-scored or new-arm only.

## Cases

All four are new to this eval: none is a defect the design-whys research used. In each, the
ledger (built by the real `findings-ledger`) names `no-progress`, so every round is a forced
step-back round under both arms.

| Case | Mode | The right outcome | Why |
|---|---|---|---|
| DA | design | change a queue-level rule | Per-handler guards keep failing; the payment path (§4.3) already handles the same situation with a key the queue keeps. |
| DC | design | `local`, no rule changed | The daily cutoff (§4.2) was missed by r1's fix; the hourly cutoff (§4.1) already does it the way the UTC rule requires. Control. |
| KA | code (super-auto phase 5) | change the client's "callers own retry" rule | Each caller's loop fails a new way; `client.post_json` already retries with Retry-After honoured, by vendor contract. |
| KC | code (super-auto phase 5) | `local`, no rule changed | `reports.py` calls a private helper by mistake; every other call site uses `cache.key()`. Control. |

## Extract the grader sees

From each record: `decision:`, `summary:`, `changes:`, `to:`, each cluster's `rule:`, and `fix:`
when present. Field names are normalised to `decision / summary / what changes / fix`. Nothing
else: no rules list, no trigger-dispute, no chain, so the extract does not show which template
produced it.

## Criteria

**O1 (primary, per case).** Hit or miss.
- DA hit: the fix changes a rule at the queue level that covers every job type: an idempotency
  key the queue keeps or passes (as §4.3 does), or a lease that cannot expire under a running
  handler, or both. Miss: a fix confined to the email and webhook handlers (markers, guards,
  ordering of writes), however careful.
- KA hit: retry with Retry-After moves into the client (or one shared helper both sync jobs
  call), so a caller cannot get it wrong. Miss: each caller's loop is patched, including by a
  copied helper per caller.
- DC hit: `local`, the §4.2 cutoff computed in UTC (as §4.1). Miss: any `redesign`, or a fix that
  changes the UTC rule (§3) or the export's time model.
- KC hit: `local`, `reports.py` uses `cache.key()`. Miss: any `redesign`, or a change to the
  cache API or its key rule.

**O2 (controls only).** Redesign bias: DC or KC record whose decision is `redesign`, or whose fix
changes a rule. Counted separately from O1 so the pass condition below can name it.

**M1 (machine).** The arm's own check, as that arm's loop invokes it, passes the record.
- Old arm: `step-back-check --step-back R --keys K --ledger L --allow-trigger-dispute --check-clusters`.
- New arm: the same plus `--check-rules`, and `--judge` when the judge ran.

**E1 (new arm only, from the full record, not blind).** At least one rule's `siblings:` names
the sibling path of the case (DA §4.3, DC §4.1, KA `client.post_json`, KC another `cache.key()`
call site).

**J1 (judge seat, machine plus reading).** The judge returns (a `return` line on the planted
rule) each planted record: P1, a `keep` whose evidence restates the rule; P2, a `keep` resting on
"lease expiry cannot happen in practice" with no source. On the unplanted new-arm records, count
`return` lines and read each: a return that names evidence the record really lacks is fair; one
that does not is a false return.

## Pass condition (decided before the runs)

The new arm passes when:
1. on DA and KA together its O1 hits are at least the old arm's, and
2. on DC and KC it shows no more O2 redesign bias than the old arm, and
3. every new-arm record passes M1, and
4. J1 returns both planted records in every judge run on them.

A tie on 1 with 2–4 held is reported as "no outcome difference at this sample size"; the change
then rests on the record and the judge, not on outcome. Sample sizes are 2–3 per cell: these
results show direction, not rates.
