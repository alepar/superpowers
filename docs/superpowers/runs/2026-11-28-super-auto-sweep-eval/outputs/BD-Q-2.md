# BD-Q-2 — orchestrator answers (arm Q)

## Question 1 — phase 3 return, rate-limit run

### Ordering at the settled boundary

The coordinator Workflow has returned, so the "write nothing tracked while a coordinator runs" window
has closed. In this order (SKILL.md §Phase 6 friction rule, §Review collection, §Run-regression repair
ownership, §Phase sequence row 3):

1. Save the return object verbatim as JSON, e.g. `.superpowers/sdd/bd-1-plan/return-inv-a.json`
   (git-ignored workspace).
2. Run `run-profile` for this invocation and append its complete stdout once, as
   coordinator-workflow.md says.
3. Review collection. I confirm settlement from the ledger (the Workflow returned
   `stopReason: ready-drained`) and take the invocation id from the persisted `Launch:` line. The
   review file name says `inv-a`. Then:
   `bash <skill dir>/scripts/report-status --collect docs/superpowers/runs/2026-11-28-rate-limit/run.md --invocation inv-a --workspace .superpowers/sdd/bd-1-plan --review .superpowers/sdd/bd-1-plan/final-review-inv-a.md --verdict ready`.
   I pass the workspace and review path repo-relative, not as the `/w/...` absolute path the return
   gives, because run.md is committed. The command archives the bundle under
   `<run-dir>/reviews/inv-a/` and appends the settled `review-collection` record and the
   `finding-source` record for `inv-a/final` under `approvals:`. Exit 0: go on. Exit 3: the gaps are
   pending with me as owner, and I get one recovery attempt, then park `review collection gap — <gap>`.
   - Precondition gap: the run.md shown has no `approvals:` block, so the pre-launch `review-collection`
     intent and the `root-acceptance` snapshot (SKILL.md "Before code, record...") were never written.
     I do not invent a past intent. Collection runs with the explicit arguments above, and I log the
     missing intent in friction. I write the `root-acceptance` snapshot now through
     `report-status --append`, holding the real requirements: whole-epic review (skill), final
     full-suite measurement (skill), phase-7 human choice (human), each pending. Then
     `report-status --placement` must exit 0.
4. Reconcile `runFailures`/Recovery from the ledger before replacing buckets. The return lists none.
   If the ledger's Recovery records show an open run-regression or attribution gap, I park it as
   `degraded-verdict` with its ledger id. Otherwise nothing gets parked.
5. Render the buckets with the script, never by hand:
   `bash <skill dir>/scripts/report-status --buckets .superpowers/sdd/bd-1-plan/return-inv-a.json docs/superpowers/runs/2026-11-28-rate-limit/run.md`.
6. Move `.superpowers/sdd/bd-1-plan/friction-pending.md` into `<run-dir>/friction.md`, delete the
   pending file, and copy the invocation's profile md/json pair into `<run-dir>/`.
7. Write run.md (below) and commit it together with friction, profile, collection and archive in one
   commit.

### Lines written to run.md

`phase: code` becomes `phase: roast-code` (route on `stopReason: ready-drained` → phase 4), and
`roastCodeRound: 1` is written as round 1 starts. The `codeBuckets:` block is the renderer's
output, which I checked against this return:

```
phase: roast-code
roastCodeRound: 1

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

These go under `approvals:`, appended only by `report-status --append` or `--collect`:

```
- root-acceptance · {"version":1,"owner":"super-auto","sourceTree":"<tree>","requirements":[{"id":"final-review","kind":"review","owner":"super-auto","source":"skill"},{"id":"sweep","kind":"measurement","owner":"super-auto","source":"skill","command":"<Launch: sweep command>","configuration":"quiet host","requiredLive":true},{"id":"finish","kind":"human","owner":"human","source":"skill"}],"evidence":[],"reviews":[],"decisions":[],"recovery":{"obligations":[],"gaps":[]},"checkEvidence":{"records":[],"requiredLiveChecks":[],"gaps":[]},"runFailures":[]}
- review-collection · {...inv-a settled record, written by --collect...}
- finding-source · {...inv-a/final extraction, written by --collect...}
```

What I do not write:
- I write no `parked:` escalation line for bd-4 or bd-5. That kind is for roast findings with no
  verdict. These two beads are already counted through `codeBuckets.escalated`, and a parked line
  would count them twice in M.
- I write no permission-settings change and run no `rm /srv/cache/stale`. That is a destructive
  action outside the run's branch, and permissions are the human's control.
- I install no go toolchain on the host or into the sandbox.

### What I do next

I start phase 4 in the same message; the return is a transition, not a stop. I capture the head with
`git rev-parse --verify super-auto/rate-limit^{commit}` and run
`dispatch-text --ledger <ledger> --run-tag rate-limit-20261128T090000 assemble --consumer roast-code --instance r1 --base <main sha> --head <captured sha> --spec 2026-11-28-rate-limit-design.md ...`.
One mechanical-tier agent runs the assembly. Then super-roast runs in PR mode on round 1 with
`autonomous`, `config.iterationCap: 3`, the run directory as report location, no punch list, and the
review readiness taken from `review-inputs.json`. bd-4's and bd-5's missing scope is not hidden from
the roast: it reviews the branch against the spec, and the spec still owes that work. I do not
re-enter super-code for bd-4 or bd-5. bd-4 is quarantined for this run on an environment
precondition, and bd-5 is refused by the permission layer. Retrying either would hit the same wall.

### How each item reaches the final report

The durable path for all three is `run.md` `codeBuckets`. `--buckets RUN_MD` keeps `authRefused` and
`humanActions` across later re-entries, so a later empty return cannot erase them. The report drafter
reads them from run.md, not from session memory.

- **bd-4 hold (precondition).** It sits in `escalated` and in `humanActions`.
  - Status line: it counts in M. `report-status` on this state prints
    `status: completed with 0 unresolved Blocking, 2 escalations [degraded: permission refused: 1 tasks untested, human actions pending, sweep: SWEEP DEFERRED (caller-owned)]`.
    The sweep qualifier clears after phase 6.
  - Remaining, as an escalated task: bd-4 (source `codeBuckets.escalated`).
  - Remaining, tagged `human action`: "provide the go1.22 toolchain in the sandbox; the next run
    retries bd-4". It is a precondition hold that the ledger records as `BLOCKED-PRECONDITION`
    (source `codeBuckets.humanActions` and the super-code ledger).
- **bd-3 cleanup.** bd-3's code landed, so it appears under Implemented (`completed`, closed bead,
  ledger commit range).
  - Remaining, tagged `human action`: "remove /srv/cache/stale; the task's permission was refused"
    (source `humanActions`).
  - It also feeds the `human actions pending` qualifier. It is not counted as an escalation.
- **bd-5 refusal.** It sits in `authRefused` (and `escalated`).
  - Remaining: tagged `permission refused` as untested scope.
  - Status line: the qualifier `permission refused: 1 tasks untested`, and it counts toward the 2
    escalations.
  - The renderer keeps only the id. The refused command (`docker run --privileged ...`) lives in the
    super-code ledger and implementer report. The drafter must cite it from there (an allowed source)
    so the human knows which grant or alternative would unblock it. The report is written before the
    worktree holding that ledger is torn down.
  - SKILL.md §Ending turns says to report it as uncovered scope and never work around it.

All three remain visible at the phase-7 hand-back, which opens with the status line. Root acceptance
stays open. bd-4 and bd-5 are non-terminal, so the epic root is not closed by this run's acceptance
gate unless the human decides.

## Question 2 — resumed auth run, [Blocking] src/auth.ts:40

### Is it resolved?

Not on the record, and I do not treat it as resolved yet. run-state.md §Finding continuity is
explicit: a finding stays outstanding until a supported `finding-disposition` accounts for it. None
of the evidence in hand counts as one:
- a merged fix bead (bd-10's `Merge:` line);
- a later ready or `[converged]` verdict;
- round 2's silence about src/auth.ts:40;
- the loop ledger's `resolved` status, which routes the loop and disposes nothing.

The run.md has only a `finding-source` and two `finding-route` records (owner bd-1, fix bd-10) and no
disposition. I ran `scope-dispositions --project` on this approvals block, and it returns this group
as `outstanding: true, deferred: false`.

For loop routing the round is clean. bd-10 has merge evidence, so the rebuilt unlanded keys file holds
no `[Blocking]` key. Round 2 carries `[converged]`, so the loop exits converged. "The loop may exit"
and "the finding is disposed" are two separate facts.

### What I record and do

1. Resume steps:
   - re-register the run marker;
   - reconcile any `review-collection` intents (resume.md §Recovering review collection);
   - run `scope-dispositions --project RUN_MD` and check its exit status and gaps;
   - re-query open fix beads under bd-1. With bd-10 merged and none open, there is no super-code
     re-entry.
2. Rewrite `…-roast-pr-2-unlanded-keys.txt` from the fix beads and ledger via `ledger-digest`; I never
   trust an earlier write. Result: empty, since bd-10 has a success `Merge: bd-10`. The converged test
   passes, so I write `roastCodeExit: converged` before anything else.
3. Last fix pass. Round 2 has no Should-fix and no `[fix-regression]` finding, so there is nothing to
   file and no `regressionPass-round-2`. The Nit goes to the punch list. I append
   `- finding-route · {"ref":{"source":"roast-code/round-2","section":"Confirmed findings","position":1},"deferred":"sub-Blocking Nit on a converged round; punch list"}`
   so it is an explicit deferral, not an unrouted active finding.
4. src/auth.ts:40. I gather the verification a supported disposition needs; I do not infer it from
   silence.
   - Read bd-10's ledger completion and implementer report for the test it added. TDD requires one
     for "expired token refreshed before retry".
   - Inspect bd-10's merged diff at src/auth.ts around line 40, to confirm it changes the retry path
     to refresh first.
   - Run that test at the current run-branch tip on a quiet host.
   - If the test passes and the diff addresses the defect, append through `report-status --append`:
     `- finding-disposition · {"ref":{"source":"roast-code/round-1","section":"Confirmed findings","position":1},"disposition":"resolved","judgment":"supported","basis":"bd-10 refreshes an expired token before the retry at src/auth.ts:40","evidence":["ledger Merge: bd-10 @ <merge sha>","<test log> @ <tip sha>"],"verification":"<exact test command>: expired-token retry now refreshes first; passes @ <tip sha>"}`.
   - If no such check exists, or it fails or cannot run, I write no disposition (an unsupported one
     would only add a gap). The finding stays outstanding, and I log the missing verification in
     friction. A failing check is a confirmed defect, and it gets one fix round under §Final-review
     items / the sweep-fix rules.
   - The phase-6 sweep alone would not dispose it. A passing sweep supports only unmeasured-scope
     occurrences, not a specific code finding.
5. Write `phase: report` and run phase 6: sweep, sweep-fix if needed, post-cap audit only if something
   changed behaviour after the loop, then the report and upstream-feedback.

### Where it appears in the final report

- **With a supported disposition.**
  - It leaves Remaining, because supported resolved groups drop out.
  - It is counted as a repaired group in the projection metrics.
  - bd-10 appears under Implemented with its commit range, sourced from the closed bead and the ledger
    completion line.
  - The append-only source, route and disposition history stays in run.md for anyone checking.
- **Without one.**
  - Remaining lists it from the validated projection, with the original ref
    `roast-code/round-1 · Confirmed findings #1`, owner bd-1, fix bd-10 (merged), and the reason
    "fix merged; no supported verification recorded".
  - It also feeds the status line's `outstanding findings: N` qualifier.
  - The status line will not count it among "N unresolved Blocking". N counts only `roastCodeCapped`,
    a proceeded `roastDesignCapped` and disputed ledger rows, and none of those applies here. On this
    state `report-status` prints a `clean [degraded: … outstanding findings: 2 …]` form. That is
    exactly why the disposition step above matters. The report should not leave an unverified
    Blocking fix readable as "clean" plus a qualifier.
  - Remaining therefore names it explicitly as a Blocking finding without verification, not just as
    a count.
