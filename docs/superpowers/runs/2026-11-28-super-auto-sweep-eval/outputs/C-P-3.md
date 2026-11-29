**Result:** this round takes a forced redesign with scope `inside`. The step-back record was rejected twice, and the ledger names a mechanical trigger (`recurrence`), so item 5 forbids a local fallback.

**1. Commands run** (from <arm>)

- `bash skills/super-design/scripts/step-back-check --step-back run/roast-pr-2-step-back.md --keys run/roast-pr-2-step-back-keys.txt --ledger run/findings-ledger.md`
  - exit 3
  - output: `reject: decision: local while ledger names mechanical trigger(s): recurrence`
- I then took the re-dispatch branch. Per your instruction I dispatched nothing and used run/roast-pr-2-step-back-redispatch.md as the re-dispatch output. That file is byte-identical to the first step-back (checked with `diff`, exit 0).
- `bash skills/super-design/scripts/step-back-check --step-back run/roast-pr-2-step-back-redispatch.md --keys run/roast-pr-2-step-back-keys.txt --ledger run/findings-ledger.md`
  - exit 3
  - output: `reject: decision: local while ledger names mechanical trigger(s): recurrence`
- I also read the script (`cat`, exit 0). The code loop does not pass `--allow-trigger-dispute`, so the record's `trigger-dispute:` line is ignored by design.

**2. Branch and why**

- The second exit 3 came with a mechanical trigger in the ledger's `triggers:` line: `recurrence(r1 [Blocking] src/cache.ts:30 and r2 [Blocking] src/cache.ts:88 share location src/cache.ts)`.
- Item 5 makes that a forced redesign with scope `inside` and the ledger's triggers. It is "never a local fallback".
- Item 6 does not apply because `mode: autonomous`.
- Item 7, `redesign` + `scope: inside` + `redesignCycles-code` = 0 < 2, so the cycle starts.

**3. What gets recorded**

Before the `run.md` write, two steps that cannot happen in this sandbox:
- Commit any uncommitted changes to the spec paths, so HEAD is the restore point for Amend Mode.
- Record `lastGood` as the integration tip SHA. There is no repo here, so it appears below as a placeholder.

Then one `run.md` write:
- Changed: `redesignCycles-code: 0` becomes `redesignCycles-code: 1`
- New: `redesign-code-1: round 2 · triggers recurrence · amended none · lastGood <integration-tip-sha> · designRoast - · state started`
- New: `stepBackCode-round-2: redesign — forced: step-back record rejected: reject: decision: local while ledger names mechanical trigger(s): recurrence`

Nothing goes into findings-overrides.md:
- A forced redesign has no validated record, so there are no `dissolved@r2` lines.
- With no dissolves there is no ledger rebuild.
- Nothing is parked.

**Gaps and observations**

- **Missing ledger pointer:** run.md has no `findingsLedger: findings-ledger.md` pointer, which item 2 should have recorded. It should be added. That write belongs to item 2, not to this branch.
- **Counter name:** run.md has `roastCode: 2` where the contract says `roastCodeRound: 2`. I read it as round 2.
- **The overridden dispute:** the step-back's dispute looks plausible. It says the two cache.ts findings have different causes (TTL arithmetic in `get()` versus a null entry in `evict()`) and the r1 fix holds. The code loop has no route for a dispute, so the file-level recurrence trigger forces a redesign over that evidence. That may be worth a follow-up on how coarse `recurrence` is. It does not change this round.

**4. What happens next**

The exit tests run against the raised cap:
- **Thrash:** does not fire. The budget is not spent (1 of 2), and there is no last-known-good breach because this is the first cycle.
- **Cap:** does not fire. `roastCodeRound` 2 < 3 + 1 = 4.

The run then enters §Redesign cycle for `redesign-code-1`. That means super-design Amend Mode on the spec, with scope inside and trigger `recurrence`. It then advances the record through `amend-checked`, `specs-committed`, `beads-filed` and `applied`, re-enters super-code, and re-roasts as round 3. Round 3 is subject to the last-known-good breach test against round 2's open Blocking count of 2.