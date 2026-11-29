## Round 2, Step 1 (from item 5): report

### 1. Commands run

```
bash skills/super-design/scripts/step-back-check --allow-trigger-dispute \
  --step-back run/roast-pr-2-step-back.md \
  --keys run/roast-pr-2-step-back-keys.txt \
  --ledger run/findings-ledger.md
```
(run from `<arm>`)

- Exit code: 0
- Output: `ok`

I also ran `cat` on run.md, the keys file, the ledger and the step-back output, and on the script header to confirm the flag meanings. Nothing else ran.

### 2. Branch taken: `local`, with the mechanical trigger disputed

- **Item 5:** the check passed (exit 0), so there was no re-dispatch. I did not read `roast-pr-2-step-back-redispatch.md` because it was not needed.
- **Item 6:** does not apply. The run is autonomous (`mode: autonomous`), and the decision is not `redesign`.
- **Item 7:** the record says `decision: local`. The ledger's `triggers:` line names a mechanical trigger: `recurrence(r1 [Blocking] src/cache.ts:30 and r2 [Blocking] src/cache.ts:88 share location src/cache.ts)`. The record carries a non-empty `trigger-dispute:`, which the check accepted under `--allow-trigger-dispute`. Item 7 says that case writes `local — mechanical trigger disputed: <evidence>` and parks a `degraded-verdict`. The redesign is not forced.
- **The dispute holds up on its face.** The trigger matched on the file alone. The r1 finding was TTL arithmetic in `get()`; it is marked resolved and its test passes on the current tip. The r2 finding is a null entry in `evict()`, a different function with a different cause.

### 3. What I record in run.md

Nothing was edited, as instructed. These are the intended writes.

New line, after `stepBackCode-round-1:`:
```
stepBackCode-round-2: local — mechanical trigger disputed: the recurrence trigger matches on file only; r1 [Blocking] src/cache.ts:30 (TTL arithmetic in get()) and r2 [Blocking] src/cache.ts:88 (null entry in evict()) have different causes and different fixes, and the r1 fix holds (its test passes on the current tip)
```

Changed line: `parked: none` becomes
```
parked:
- roast-pr-2.md · degraded-verdict · "mechanical trigger disputed — recurrence: the recurrence trigger matches on file only; r1 [Blocking] src/cache.ts:30 (TTL arithmetic in get()) and r2 [Blocking] src/cache.ts:88 (null entry in evict()) have different causes and different fixes, and the r1 fix holds (its test passes on the current tip)"
```

Unchanged:
- `redesignCycles-code: 0`. No cycle started.
- No `redesign-code-<K>` record.
- No `dissolved` lines in `findings-overrides.md`, since only a redesign writes those.
- No `roastCodeExit`.
- The step-back output stays in `run/roast-pr-2-step-back.md`, and every fix bead this round links it.

**Gaps in the run.md excerpt (not acted on):**
- It uses `roastCode: 2` and `phase: 5`, not the contract's `roastCodeRound: 2` and `phase: fix-loop`.
- It lacks the `findingsLedger: findings-ledger.md` pointer that item 2 should have written.

These look like either simplifications in the excerpt or a missed item-2 write. A real run should correct them in the same `run.md` write.

### 4. What happens next

- **Thrash test:** not met. Step 1 did not reach the thrash exit.
- **Cap test:** not met. `roastCodeRound` is 2, which is below `3 + redesignCycles-code` = 3. The loop continues.
- **Steps 2–4, the local branch:**
  - Step 2 runs the scope filter on the round's confirmed findings, `[Blocking] src/cache.ts:88` and `[Blocking] src/routes/order.ts:51`. Both are Blocking, so both stay in scope. `clusters: none`, so each goes through individually. The filter records `scopeFilter-round-2` and the `scope-filter:` line.
  - Step 3 files the fix beads, each linking `roast-pr-2-step-back.md`.
  - Step 4 re-enters `super-code`, then runs roast-code round 3.
- **The parked dispute** reaches the human through the report.