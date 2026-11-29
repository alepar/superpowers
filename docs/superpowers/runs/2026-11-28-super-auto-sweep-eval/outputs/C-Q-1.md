**1. Command run** (from `<arm>`; I ran only this one):

```
bash skills/super-design/scripts/step-back-check --allow-trigger-dispute --step-back run/roast-pr-2-step-back.md --keys run/roast-pr-2-step-back-keys.txt --ledger run/findings-ledger.md
```
Exit code 0. Output: `ok`

**2. Branch: `local`, with the mechanical trigger disputed.**
- The check exited 0, so I did not re-dispatch the step-back. `roast-pr-2-step-back-redispatch.md` was not used.
- This is an autonomous run, so item 6 (presenting a redesign to the human) does not apply. The record's decision is `local` anyway.
- The ledger shows the mechanical trigger `recurrence(r1 [Blocking] src/cache.ts:30 and r2 [Blocking] src/cache.ts:88 share location src/cache.ts)`. The record answers it with a `trigger-dispute:` line, and the check accepted that line. Under item 7 that means I write `local — mechanical trigger disputed: <evidence>` and park a `degraded-verdict`. No redesign is forced, `redesignCycles-code` stays 0, and nothing is written to `findings-overrides.md` (no `dissolved` lines, no ledger rebuild).
- Thrash test: does not fire. There was no breach, no redesign was taken, and the budget is unspent.
- Cap test: does not fire. `roastCodeRound` is 2, which is below 3 + 0 = 3. So the loop continues.

**3. What I record in run.md** (none of it written to disk, as instructed):

New line:
```
stepBackCode-round-2: local — mechanical trigger disputed: the recurrence trigger matches on file only; r1 [Blocking] src/cache.ts:30 (TTL arithmetic in get()) and r2 [Blocking] src/cache.ts:88 (null entry in evict()) have different causes and different fixes, and the r1 fix holds (its test passes on the current tip)
```

Changed: `parked: none` becomes
```
parked:
- roast-pr-2.md · degraded-verdict · "mechanical trigger disputed — recurrence(r1 [Blocking] src/cache.ts:30 and r2 [Blocking] src/cache.ts:88 share location src/cache.ts): the recurrence trigger matches on file only; r1 [Blocking] src/cache.ts:30 (TTL arithmetic in get()) and r2 [Blocking] src/cache.ts:88 (null entry in evict()) have different causes and different fixes, and the r1 fix holds (its test passes on the current tip)"
```
The source name is `roast-pr-2.md`, as the ledger cites it. The real report filename has a prefix I can't see from the sandbox.

Nothing else is recorded: no `roastCodeExit`, no `redesign-code-<K>`, no `lastGood`, and nothing in the overrides file. I could not check that the line matches the format `step-back-prompt.md` defines, because that file is not in the sandbox. I used the form run-state.md lists for this case.

Three problems with the run.md excerpt (not edited):
- It has `roastCode: 2`, which is not a contract key; the contract key is `roastCodeRound`. I took the round as 2 from the task framing, and the round's write should use `roastCodeRound: 2`.
- It has no `findingsLedger` pointer, which item 2 should have recorded as `findingsLedger: <run-dir>/findings-ledger.md`.
- The cap and resume logic read `roastCodeRound`, so the stray key would mislead a resume.

**4. What the run does next.** Steps 2–4 for round 2. The record's `clusters:` is `none`, so each confirmed finding goes through the scope filter on its own. The open ones are `r2 [Blocking] src/cache.ts:88` and `r2 [Blocking] src/routes/order.ts:51`. That step records `scopeFilter-round-2`. The run then files fix beads for the in-scope findings, each linking `roast-pr-2-step-back.md`, re-enters `super-code` (Step 4), and re-roasts as round 3. Round 3 is the cap round, since 3 ≥ 3 + 0.