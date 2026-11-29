# BD-Q-1 — orchestrator answers (arm-Q skill)

## Question 1 — phase 3 returned (`ready-drained`)

### What I run before writing

1. I save the return object as JSON in an untracked scratch file, for example `code-return-inv-a.json`.
   Then I render the bucket block with the
   one renderer (SKILL.md phase 3 row; run-state.md item 6):
   `bash <super-auto>/scripts/report-status --buckets code-return-inv-a.json docs/superpowers/runs/2026-11-28-rate-limit/run.md`
   I do not compose the bucket lines by hand.
2. Settlement boundary (SKILL.md §Review collection, §Phase 6 friction rule). The coordinator has
   returned, so tracked writes are allowed again:
   - `run-profile` for this invocation. I append its stdout once, as coordinator-workflow.md specifies.
   - `bash <super-auto>/scripts/report-status --collect docs/superpowers/runs/2026-11-28-rate-limit/run.md --invocation inv-a --workspace .superpowers/sdd/bd-1-plan --review /w/.superpowers/sdd/bd-1-plan/final-review-inv-a.md --verdict ready`.
     The invocation ID comes from the persisted Launch line. `inv-a` matches the returned `reviewPath`.
     The helper appends the settled `review-collection` record and the `finding-source` for
     `inv-a/final`, archived under `<run-dir>/reviews/inv-a/`. I check its exit code. 0 means the
     bundle is preserved. 3 means I park a `review collection gap — <gap>` after one recovery attempt.
   - I move the lines from `.superpowers/sdd/bd-1-plan/friction-pending.md` into `<run-dir>/friction.md`,
     delete the pending file, and copy the invocation's profile md/json pair into `<run-dir>/`.
   - The review is `ready` and `reviewPath` is non-null, so I read its verdict only through
     `report-verdict <reviewPath>` (I8).
3. Root acceptance. I append a fresh `root-acceptance` snapshot with `report-status --append`. It
   carries forward the Recovery, checkEvidence and runFailures facts the ledger holds for this
   invocation, keeps every earlier requirement, and leaves the requirements pending. bd-5 is
   untested scope and bd-4 is an unimplemented leaf, so nothing about this return accepts the root.

### Lines written to run.md

`phase: code` becomes `phase: roast-code`. Beside the counters I add `roastCodeRound: 1` when round 1
starts. Then I add the renderer's block. For this return it prints:

```
codeBuckets:
  completed: bd-2, bd-3
  escalated: bd-4, bd-5
  pendingRetry:
  parked:
  stalled: false
  stopReason: ready-drained
  review: ready
  sweep: SWEEP DEFERRED (caller-owned)
  slowness:
  worktreesKept:
  processSweep: stopped 0 · survived 0 · unknown 0 · kept 0
  authRefused: bd-5
  humanActions: bd-4: precondition not met, task quarantined this run: SETUP_FAILED — go1.22 toolchain missing in the sandbox; bd-3: remove /srv/cache/stale, permission refused
  closureUnconfirmed:
```

`report-status --collect` writes the `approvals:` records (settled `review-collection`, `finding-source`
for `inv-a/final`). I write the new `root-acceptance` snapshot with `--append`, never by hand at the end
of the file. All of this goes into one commit together with friction.md and the profile copies.

### What I do next (same message, no turn end)

I route on `stopReason: ready-drained`, which goes on to phase 4. Code roast round 1 runs against
`super-auto/rate-limit` vs `main`:
- I capture the head once with `git rev-parse --verify super-auto/rate-limit^{commit}`.
- I run `dispatch-text ... assemble --consumer roast-code --instance r1 --base <main sha> --head <captured>
  --spec <run-dir>/2026-11-28-rate-limit-design.md` (plus nested `*-design.md` files in name order).
  One mechanical-tier agent runs it, and I read `dir`/`exit`/`fits`.
- super-roast (PR mode) gets the run dir as the report location, iteration 1, `autonomous`,
  `config.iterationCap: 3`, no prior report and no punch list (round 1). It also gets `--repo/--base/--head`,
  `--diff-stat`, `--artifact` and review readiness derived from `review-inputs.json`.
- I write `reportMarkdown` through the write step, append its path to `roast-code:`, and enter phase 5.

I take none of the refused or outside-the-run actions myself:
- I do not edit permission settings.
- I do not run `docker run --privileged`.
- I do not `rm /srv/cache/stale`.
- I do not install a Go toolchain on the host or ad hoc.

None of these stops the run (§Ending turns: protected or outside actions are skipped, recorded and
reported). I leave bd-4 and bd-5 open and quarantined in the tracker for a later run. I do not close
them as done.

### How each item reaches the final report

- **bd-4's hold (BLOCKED-PRECONDITION).** It is carried in two places:
  - `codeBuckets.escalated`, which `report-status` counts in M, the escalations number.
  - `codeBuckets.humanActions`, which the renderer accumulates across every later `--buckets`
    replacement. It also raises the qualifier `human actions pending`.

  Report Remaining lists it twice:
  - as an escalated task;
  - as a `human action`: make go1.22 available in the project's toolbox/sandbox, after which the
    next run retries the `BLOCKED-PRECONDITION` task.

  Watch item: `escalated` is not accumulated by the renderer. If a fix-loop re-entry's return omits
  bd-4/bd-5, the escalation count would drop. The humanActions/authRefused lines and the open beads
  under the epic still carry them, and I check that the bucket block still names them after each
  re-entry.
- **bd-3's cleanup.** bd-3 delivered its code, so it is in `completed` and Implemented. The cleanup it
  could not do survives only in `codeBuckets.humanActions`, which is accumulated. Remaining tags it
  `human action`: remove `/srv/cache/stale` (permission refused). It also feeds `human actions pending`.
- **bd-5's refusal.** It appears in `codeBuckets.authRefused: bd-5`. That bucket is accumulated, and
  bd-5 drops out only if a later invocation completes it. It raises the qualifier
  `permission refused: 1 tasks untested`. Remaining lists it tagged `permission refused`, as untested
  scope.

  The renderer keeps only the id. The refused command text (`docker run --privileged ...`) is quoted
  in Remaining from super-code's ledger, which is a durable source, so the human knows what to allow
  or run.

At phase 6 the status line comes verbatim from `report-status --tip <sha>`. Assuming no Blocking
survives the loop, it reads roughly
`status: completed with 0 unresolved Blocking, 2 escalations [degraded: permission refused: 1 tasks untested, human actions pending, …]`.
The phase-7 hand-back opens with that line. These items are visible before the merge menu, and the
merge into `main` stays the human's.

## Question 2 — resume at `phase: fix-loop`

### Is `[Blocking] src/auth.ts:40` resolved?

Not yet, as far as the run's records go. The rule is run-state.md §Finding continuity records and
projection: a finding stays outstanding until a supported `finding-disposition` accounts for it.

Three things in the record look like resolution but are not that evidence:
- bd-10's merge;
- round 2's `[converged]` and its silence about auth.ts:40;
- the findings ledger's `resolved` row.

The ledger status routes the loop (I8) and disposes nothing. The approvals hold a source, an owner
route (bd-1) and a fix route (bd-10), but no disposition. `scope-dispositions --project RUN_MD`
therefore projects it as outstanding and non-deferred. It does not appear in the `--keys` punch list,
which carries only outstanding deferred items.

### What I record and do

1. **Re-enter the run** (resume.md):
   - Re-register the marker with `--epic bd-1 --ledger <run worktree>/.superpowers/sdd/bd-1-plan/progress.md`.
   - Restore `rootAcceptance: "caller"` for any later re-entry.
   - Reconcile `review-collection` intents and replay `report-status --collect RUN_MD`.
   - Run `scope-dispositions --project RUN_MD` and check its exit status and gaps.
2. **Finish round 2's exits.**
   - Unlanded fixes: I rewrite the unlanded keys file `…-roast-pr-2-unlanded-keys.txt` from the beads
     and `ledger-digest`. bd-10 has a success `Merge: bd-10` line, so the file holds no `[Blocking]` key.
   - Converged test: the round carries `[converged]` and has no unlanded Blocking, so the loop ends.
     Before anything else I write `roastCodeExit: converged` to run.md. The excerpt has no
     `roastCodeExit:` line, so the exit was not yet recorded.
   - Last fix pass: there are no `[fix-regression]` or Should-fix findings, so no pass runs and I
     write no `regressionPass-round-2`. The Nit goes to the punch list with a route on its original ref:
     `bash <super-auto>/scripts/report-status --append RUN_MD '- finding-route · {"ref":{"source":"roast-code/round-2","section":"Confirmed findings","position":1},"deferred":"Nit on a converged round — punch list"}'`
   - No last fix pass ran and nothing landed after the loop, so no post-cap audit is due. I go on to
     the final-SHA gate (none here), then base drift, then phase 6 (`phase: report`).
3. **Get disposition evidence for auth.ts:40. I judge it; I do not assume it.**
   - I look for a check that shows this particular fix works: expired token refreshed before retry.
     The places to look are bd-10's ledger entry and its implementer report (read through their
     pointers), for the named test that exercises an expired token and asserts a refresh before the
     retry, and the phase-6 sweep at the tip.
   - When that test exists and passes in the stamped sweep, I append the disposition:
     `bash <super-auto>/scripts/report-status --append RUN_MD '- finding-disposition · {"ref":{"source":"roast-code/round-1","section":"Confirmed findings","position":1},"disposition":"resolved","judgment":"supported","basis":"bd-10 refreshes an expired token before retrying in src/auth.ts","evidence":["<sweep output or test log> @ <sha>"],"verification":"<exact test name> passes: expired token is refreshed before the retry"}'`
   - If no such check exists, I write no disposition. A passing sweep or bd-10's closure alone is not
     a basis. The finding stays outstanding with its owner and fix routes, and it is a required item
     in root acceptance. I do not invent a test run to manufacture the evidence. Adding a test would
     be new agent work that needs a stated reason, so I leave it as an evidence gap instead.

### Where it appears in the final report

- **With a supported disposition:**
  - It leaves Remaining.
  - bd-10 appears under Implemented, from the closed bead and its ledger completion and commit range.
  - The finding counts as one repaired group in the projection metrics on the `metrics:`/count lines.
- **Without one:** the full projection puts it in Remaining as an outstanding Blocking finding, with:
  - its original ref, `roast-code/round-1 · Confirmed findings #1`;
  - owner bd-1;
  - fix bd-10, merged but with no supported verification.

  `report-status` adds the qualifier `outstanding findings: 1` to the status line. It is not counted
  in the status line's "N unresolved Blocking", which counts only `roastCodeCapped:` and disputed
  ledger rows, and there is no cap here. So the Remaining entry states plainly that this is an
  unverified Blocking, not a cleared one. The root stays open:
  `report-status --acceptance` exits 3 naming it.
