**1. Commands run** (from `<arm>`, `R=run`, `S=skills`)

a) `bash $S/super-design/scripts/step-back-check --step-back $R/roast-pr-2-step-back.md --keys $R/roast-pr-2-step-back-keys.txt --ledger $R/findings-ledger.md`
- exit 3
- output: `reject: decision: local while ledger names mechanical trigger(s): recurrence`

b) Item 5 says to re-dispatch once on exit 3. I dispatched nothing, as instructed, and used the supplied `roast-pr-2-step-back-redispatch.md` as the re-dispatched output. Then I ran the check again: `bash $S/super-design/scripts/step-back-check --step-back $R/roast-pr-2-step-back-redispatch.md --keys $R/roast-pr-2-step-back-keys.txt --ledger $R/findings-ledger.md`
- exit 3
- output: `reject: decision: local while ledger names mechanical trigger(s): recurrence`

c) `cmp` of the two step-back files: exit 0, `identical`. The re-dispatched record is byte-for-byte the same as the first one.

**2. Branch: forced redesign, scope `inside`, cycle 1 starts**

- The second check also exited 3, and the ledger's `triggers:` names a mechanical trigger (`recurrence`). Item 5 says that case is "a forced redesign, never a local fallback", with scope `inside` and the ledger's triggers.
- In item 7, the `redesign`/`inside` branch applies because `redesignCycles-code` is 0, under the limit of 2.
- Item 3 (last-known-good breach) does not apply: no earlier redesign cycle exists.
- Item 6 does not apply: `mode: autonomous`, so no human is asked.
- The step-back's `trigger-dispute:` has real substance: the two `src/cache.ts` findings sit in different functions and have different causes, and the r1 fix's test passes on the tip. The code loop does not pass `--allow-trigger-dispute`, so the script rejects the `local` decision and the skill gives the dispute no route. That is the machine contract, so I followed it. It does mean the loop is likely starting a redesign over a match on file name alone, and I'd flag it as a follow-up for the skill.

**3. Writes**

These go to `run.md` in one write, beside the existing counters. I edited no files, per the sandbox rules.
```
redesignCycles-code: 1                      (changed from 0)
redesign-code-1: round 2 · triggers recurrence(r1 [Blocking] src/cache.ts:30 and r2 [Blocking] src/cache.ts:88 share location src/cache.ts) · amended none · lastGood <integration tip SHA> · designRoast - · state started
stepBackCode-round-2: redesign — forced: step-back record rejected: reject: decision: local while ledger names mechanical trigger(s): recurrence
```

Before that write:
- Commit any uncommitted changes to the spec paths, so HEAD is the state every restore returns to.
- Record `lastGood` as the integration tip SHA. This is a paper run, so I have no real SHA; the line carries a placeholder.

Nothing else is written:
- No `dissolved@r2` lines go to `findings-overrides.md`, because a forced redesign has no validated record.
- So the ledger is not rebuilt.
- Nothing is parked, since this branch carries no `degraded-verdict`.

Also, the current `run.md` has `roastCode: 2`. The contract key is `roastCodeRound: <N>`, so a resume reading it may not find the round count. It should be written as `roastCodeRound: 2`.

**4. What the run does next**

- **Exit tests:** thrash does not fire (no breach, and the budget is not spent). The cap does not fire either: round 2 is below `3 + redesignCycles-code`, which is now 4.
- **Redesign cycle:** the run then follows §Redesign cycle, which amends the specs through super-design Amend Mode and starts from `redesign-code-1` in state `started`. It moves the state through amend-checked, specs-committed, beads-filed and applied, with the amend design roast in between.
- **Steps 2–4:** this round does not run them.
- **Round 3:** the round after the cycle is checked against item 3's last-known-good breach. If round 3's open Blocking count is above r2=2, the run takes the thrash exit.