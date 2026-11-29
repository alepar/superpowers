**1. Commands run.** Both were run from `<arm>`.

- `bash skills/super-design/scripts/step-back-check --step-back run/roast-pr-2-step-back.md --keys run/roast-pr-2-step-back-keys.txt --ledger run/findings-ledger.md`
  - Exit 3. Output: `reject: decision: local while ledger names mechanical trigger(s): recurrence`
- By item 5, an exit 3 means re-dispatch once, passing the reject line. As instructed, I dispatched nothing and used the provided `run/roast-pr-2-step-back-redispatch.md` as the re-dispatch output. Then I checked it:
  `bash skills/super-design/scripts/step-back-check --step-back run/roast-pr-2-step-back-redispatch.md --keys run/roast-pr-2-step-back-keys.txt --ledger run/findings-ledger.md`
  - Exit 3. Output: `reject: decision: local while ledger names mechanical trigger(s): recurrence`

**2. Branch: forced redesign, scope `inside`, triggers `recurrence`.**
- The check rejected the record twice, and the ledger's `triggers:` line names a mechanical trigger (`recurrence`). Under item 5 that is a forced redesign, never a local fallback.
- Item 6 does not apply because the run is autonomous.
- Item 7: the scope is `inside` and `redesignCycles-code` is 0, under the limit of 2, so a redesign cycle starts.
- The step-back's `trigger-dispute:` has no effect here. The phase-5 code loop does not pass `--allow-trigger-dispute`, so the check cannot accept a dispute.

**3. Writes.**

Before the `run.md` write:
- Commit any uncommitted changes to the spec paths, so that HEAD is the restore point.
- Record `lastGood` as the integration tip SHA. I have no git access in the sandbox, so `<sha>` below is a placeholder.

One `run.md` write, with these lines:
```
redesignCycles-code: 1
redesign-code-1: round 2 · triggers recurrence · amended none · lastGood <sha> · designRoast - · state started
stepBackCode-round-2: redesign — forced: step-back record rejected: reject: decision: local while ledger names mechanical trigger(s): recurrence
```
- `redesignCycles-code: 1` replaces the existing `redesignCycles-code: 0`. The other two lines are new.
- Nothing goes to `findings-overrides.md`. A forced redesign has no validated record, so it has no `dissolves:` keys and writes no `dissolved@r2` lines. The ledger is therefore not rebuilt.
- Nothing is parked.

**4. What happens next.**
- The exit tests run against the raised cap:
  - Thrash: not reached. The budget is not spent and there is no lastGood breach.
  - Cap: `roastCodeRound` is 2, below `3 + redesignCycles-code = 4`. No exit.
- The run then goes to §Redesign cycle (`redesign-code-1`, starting from state `started`): an amend of the spec, an amend design roast, fix beads, then a `super-code` re-entry.
- Round 3's Step 1 runs the last-known-good breach check against round 2's open Blocking count, which is 2.

**Things worth flagging:**
- **Likely false positive.** The `recurrence` trigger matched only on the shared file `src/cache.ts`. The dispute says the two findings are different defects in different functions (TTL arithmetic in `get()` versus a null check in `evict()`), and that the r1 fix is still verified. That reads as credible, but the code loop has no route for a dispute, so a redesign cycle gets spent on it. The cause is the trigger matching on file alone.
- **Unchanged re-dispatch.** The re-dispatched step-back output is byte-identical to the first. The reject line did not change it.
- **Non-canonical `run.md` fields.** The excerpt has `roastCode: 2` where the field table says `roastCodeRound`, and `phase: 5` where the token should be `fix-loop`. I read `roastCode` as the round counter, but a resume parser keyed on `roastCodeRound` would not find it. I edited no files.