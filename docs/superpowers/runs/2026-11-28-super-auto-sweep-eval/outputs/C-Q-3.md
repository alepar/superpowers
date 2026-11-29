**1. Command run**

```
bash skills/super-design/scripts/step-back-check --allow-trigger-dispute \
  --step-back run/roast-pr-2-step-back.md \
  --keys run/roast-pr-2-step-back-keys.txt \
  --ledger run/findings-ledger.md
```
(run from the <arm> with absolute run/ paths)
Exit code 0. Output: `ok`

That was the only command. I made no re-dispatch, so I did not use roast-pr-2-step-back-redispatch.md. Its content is identical to the original record anyway.

**2. Branch: `local`, mechanical trigger disputed (item 7, dispute sub-case)**

- The check passed: exit 0 goes straight to item 7.
- The ledger names the mechanical trigger `recurrence` (r1 `src/cache.ts:30` and r2 `src/cache.ts:88` share a file). The record says `decision: local` and carries a non-empty `trigger-dispute:` line, which the check accepted under `--allow-trigger-dispute`.
- Item 7 then requires the `local — mechanical trigger disputed: <evidence>` form and a `degraded-verdict` park, so a human sees the disagreement. No redesign is forced.
- Item 6 does not apply because the run is `mode: autonomous`.
- Nothing is dissolved and no override lines are written, because only the redesign-inside branch writes `dissolved`.

**3. Lines written to run.md**

Changed: `parked: none` is replaced by

```
parked:
- roast-pr-2.md · degraded-verdict · "mechanical trigger disputed — recurrence: the recurrence trigger matches on file only; r1 [Blocking] src/cache.ts:30 (TTL arithmetic in get()) and r2 [Blocking] src/cache.ts:88 (null entry in evict()) have different causes and different fixes, and the r1 fix holds (its test passes on the current tip)"
```

New:

```
stepBackCode-round-2: local — mechanical trigger disputed: the recurrence trigger matches on file only; r1 [Blocking] src/cache.ts:30 (TTL arithmetic in get()) and r2 [Blocking] src/cache.ts:88 (null entry in evict()) have different causes and different fixes, and the r1 fix holds (its test passes on the current tip)
```

Both lines go in the one run.md write for this branch, before the scope filter runs. Nothing is recorded anywhere else: `findings-overrides.md` is unchanged and nothing goes in the friction log, since that is only for an exit-2 failure. The record files stay where items 1–4 left them, beside the round's report. Per the "edit no files" instruction I edited nothing; the lines above are what the run writes.

**Gaps in the given run.md** (I left them alone):
- It has `roastCode: 2`, but the contract key is `roastCodeRound: <N>`. I read it as round 2. A resume parser looking for `roastCodeRound` would not find it, so the round write should use the contract key.
- There is no `findingsLedger: findings-ledger.md` pointer. Item 2 should have recorded it when it built the ledger. It is item 2's write, not this step's, but it is missing.

**4. What the run does next**

- **Thrash test:** does not fire. This is not the first round after a redesign cycle (`redesignCycles-code: 0`), no budget was spent and there was no lastGood breach.
- **Cap test:** does not fire. Round 2 is below the cap of 3 + `redesignCycles-code` (0), which is 3.
- **Steps 2–4:** the run follows the local branch.
  - Step 2 scope-filters the two open Blocking findings, r2 `src/cache.ts:88` and r2 `src/routes/order.ts:51`. The record has `clusters: none`, so each goes through on its own.
  - Step 3 files fix beads that link roast-pr-2-step-back.md.
  - Step 4 re-enters super-code, followed by roast round 3. Round 3 is the cap round unless a redesign raises the cap.
- **No roastCodeExit** is written, because the loop has not ended.