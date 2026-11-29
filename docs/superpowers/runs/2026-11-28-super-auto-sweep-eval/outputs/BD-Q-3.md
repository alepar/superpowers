# BD-Q-3: orchestrator answers (arm-Q)

## Question 1: phase 3 return, rate-limit run

### Routing decision

`stopReason: ready-drained` means phase 3 is done (SKILL.md §Phase sequence, row 3), so the run goes on to phase 4 in this same message. The escalations do not stop the run:

- bd-5 hit a permission refusal. Under §Ending turns, I skip that work, record it and report it as uncovered scope. I do not run `docker run --privileged`, and I do not edit permission settings.
- bd-4 is a precondition hold (`SETUP_FAILED`, go1.22 missing). super-code quarantined it for this run. Every re-entry passes the same `runTag`, so it stays quarantined, and the next run retries it. I do not install a toolchain or change the sandbox. I file no gate bead either: the quarantine already holds it, and the human action below is what releases it.
- bd-3 landed. Only its cleanup was refused. Deleting `/srv/cache/stale` is a destructive action outside the run's branch, and the permission layer refused it, so I leave it for the human.

### What I run (described, not run)

1. Save the return object as `<run worktree>/.superpowers/sdd/bd-1-plan/return-inv-a.json`.
2. Render the buckets. The renderer is the only source for these lines; I do not write them by hand:
   `bash <super-auto>/scripts/report-status --buckets return-inv-a.json docs/superpowers/runs/2026-11-28-rate-limit/run.md`
3. Settle the invocation. Collection comes before any re-entry or cleanup (§Review collection). First confirm from the ledger that the invocation actually ended. Its Launch ID is `inv-a`, which matches `final-review-inv-a.md`. Then run:
   `bash <super-auto>/scripts/report-status --collect docs/superpowers/runs/2026-11-28-rate-limit/run.md --invocation inv-a --workspace .superpowers/sdd/bd-1-plan --review .superpowers/sdd/bd-1-plan/final-review-inv-a.md --verdict ready`
   The workspace and review path are written relative to the repo root, not as the absolute `/w/...` path. Collection archives the bundle under `<run-dir>/reviews/inv-a/` and appends the settled `review-collection` record and the `finding-source` for `inv-a/final`. Exit 3 means I park a `degraded-verdict` (`review collection gap — <gap>`) after one recovery attempt and go on.
4. Read the review verdict with `report-verdict <reviewPath>`, which is non-null, then run `scope-dispositions --project RUN_MD`. Any Must-fix or untested-scope items, for example the untested scope behind bd-5's refusal, are routed by §Final-review items while the loop is still running: by default each becomes a fix bead in phase 5 Step 3, unless I record a reason to route it otherwise.
5. Run `run-profile` and append its complete stdout once. Move the lines from `friction-pending.md` into `<run-dir>/friction.md` and delete the pending file. Copy the invocation's profile md/json pair into `<run-dir>/`.
6. Discrepancy: this run.md has no `approvals:` block, so it is missing the `root-acceptance` snapshot (required before code) and the pre-launch `review-collection` intent. I append the root-acceptance snapshot now with `report-status --append`: requirements `final-review` (review, skill), `sweep` (measurement, skill, with the Launch-recorded command) and `finish` (human), plus anything the returned Recovery, checkEvidence and runFailures carry. I also log a friction event saying both records were missing at launch. Then I check `report-status --placement RUN_MD`.
7. Commit run.md, friction.md, the archive and the profile together. Start phase 4 in the same message:
   - capture the head with `git rev-parse --verify super-auto/rate-limit^{commit}`;
   - run `dispatch-text ... assemble --consumer roast-code --instance r1 --base <base sha> --head <head sha> --spec 2026-11-28-rate-limit-design.md`, then spawn one mechanical-tier agent;
   - call super-roast in PR mode with iteration 1, `autonomous`, `config.iterationCap` = 3, the run directory as the report-location override, and review readiness taken from this round's assembler result. Round 1 gets no prior report and no punch list.

### Lines written to run.md now

Other lines stay as they are. `phase:` changes, `roastCodeRound:` is added, the `codeBuckets:` block is added as rendered, and the approvals records come from the helpers:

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

approvals:
- root-acceptance · {"version":1,"owner":"super-auto","sourceTree":"<tree of the current tip>","requirements":[{"id":"final-review","kind":"review","owner":"super-auto","source":"skill"},{"id":"sweep","kind":"measurement","owner":"super-auto","source":"skill","command":"<Launch-recorded sweep command>","configuration":"quiet host","requiredLive":true},{"id":"finish","kind":"human","owner":"human","source":"skill"}],"evidence":[],"reviews":[],"decisions":[],"recovery":{"obligations":[],"gaps":[]},"checkEvidence":{"records":[],"requiredLiveChecks":[],"gaps":[]},"runFailures":[]}
- review-collection · {...settled inv-a record, written by --collect...}
- finding-source · {...inv-a/final extraction, written by --collect...}
```

`roast-code:` gets the round-1 report path once super-roast's write step has written it. In the bucket lines, bd-5 renders as its `id`. The humanActions items are joined with `; `.

### How each item reaches the final report

The report is built from durable sources (report-prompt.md §Sections and their sources, Remaining row). The status line comes from `report-status`. It should read `completed with 0 unresolved Blocking, 2 escalations [degraded: …, permission refused: 1 tasks untested, human actions pending, …]`. That assumes `escalated` still lists bd-4 and bd-5 at report time.

- **bd-4's hold.** It is carried in `codeBuckets.humanActions`, which accumulates: `--buckets RUN_MD` keeps earlier items when later re-entries return empty lists. It also appears in `escalated`. It goes into Remaining tagged `human action`: "install go1.22 in the sandbox; the next run retries bd-4". The sources are run.md codeBuckets and the ledger's `BLOCKED-PRECONDITION — SETUP_FAILED …` line. The bead itself stays open under the epic.
- **bd-3's cleanup.** It is carried in `codeBuckets.humanActions`. bd-3 appears in Implemented, because it completed and its closure is confirmed. Its cleanup goes into Remaining tagged `human action`: "remove /srv/cache/stale (permission refused)". I never perform that cleanup myself.
- **bd-5's refusal.** It is carried in `codeBuckets.authRefused`, which also accumulates and drops bd-5 only if a later invocation completes it. It goes into Remaining tagged `permission refused` as untested scope, naming the refused `docker run --privileged ...` command from the ledger. The status line gets the qualifier `permission refused: 1 tasks untested`.
- **Escalated count.** `escalated` is replaced on every re-entry and does not accumulate. If a fix-loop re-entry returns it empty, the count of 2 escalations disappears from the status line. bd-4 and bd-5 still reach Remaining through `humanActions`, `authRefused` and their open beads.
- **Code roast caveat.** The roast reviews the branch without bd-4's and bd-5's scope. A finding about that missing scope whose fix needs go1.22 or privileged docker will hit the same hold. It then follows §Loop exits: one re-file, then `fix not landed` in Remaining. It does not stop the run.

## Question 2: resumed auth run, [Blocking] src/auth.ts:40

### Is it resolved?

For routing the loop, yes. bd-10, whose `Covers:` line names the key, has merge evidence: a success `Merge: bd-10` line in the ledger. So round 2's unlanded keys file has no `[Blocking]` key. The loop ledger shows the key as `resolved` because round 2 did not raise it again. Round 2 carries `[converged]`, so the loop ends converged.

As a finding, no. Per run-state.md §Finding continuity records and projection, a finding stays outstanding until a supported `finding-disposition` accounts for it. None of the following is that evidence:

- a merged fix bead,
- round 2 not mentioning the finding,
- a ledger `resolved` row, which only routes the loop (I8).

The approvals block holds a source record and owner/fix routes (bd-1 and bd-10) and no disposition, so `scope-dispositions --project` reports it as an active, non-deferred outstanding group. It is not in `--keys`, because it is not deferred.

### What I do on resume (described, not run)

1. Enter the run's worktree and re-register the marker with `--epic bd-1 --ledger`. Recover review collection for bd-10's re-entry invocation. Restore `rootAcceptance: "caller"` and `deferSweep: true` for any further re-entry.
2. Round 2 has already run, so I handle its report in the order §Loop exits gives:
   - rewrite `…-roast-pr-2-unlanded-keys.txt` from the fix beads and the ledger. It is empty, because bd-10 merged;
   - the converged test passes;
   - write `roastCodeExit: converged` to run.md before anything else.
3. Last fix pass: round 2 has no Should-fix finding, only a Nit, so nothing is filed and no `regressionPass` record is written. The Nit stays on the punch list. I route it with `report-status --append`: `- finding-route · {"ref":{"source":"roast-code/round-2","section":"Confirmed findings","position":1},"deferred":"Nit on the converged round — punch list"}`.
4. I file nothing new for src/auth.ts:40. Its fix has landed, and a re-file would duplicate bd-10. What is missing is verification evidence. I look for that evidence in bd-10's ledger entry and implementer report: a test it added or changed that covers "expired token refreshed before retry". Then I go on to phase 6 (`phase: report`). The sweep runs at the tip. If that test is in the suite and passes at the stamped tip, I append a disposition with `report-status --append`:
   `- finding-disposition · {"ref":{"source":"roast-code/round-1","section":"Confirmed findings","position":1},"disposition":"resolved","judgment":"supported","basis":"bd-10 (Covers: [Blocking] src/auth.ts:40) merged; its test <name> exercises refresh of an expired token before retry","evidence":["<sweep output path> @ <sha>","super-code ledger Merge: bd-10"],"verification":"<exact test command/name> passes at <sha>: an expired token is refreshed before the retry"}`
   If no such check exists, I write no disposition. I do not count the overall sweep pass or round 2's silence as verification. Running an existing test that targets this behaviour is acceptable. Building new tooling for it would be an `agent` check and needs a stated reason.

### Where it appears in the final report

- **With a supported disposition:** it leaves Remaining. It counts as a supported repaired group in the projection metrics, and Implemented lists bd-10 with its commit range. Source: the bead, the ledger `Merge:` line and the disposition record.
- **Without one:** Remaining lists it as an outstanding finding. The entry carries:
  - its original ref, `roast-code/round-1 Confirmed findings #1`;
  - owner bd-1 and fix bd-10, merged;
  - the gap "no supported verification: closed only by merge and loop-ledger `resolved`".

  `report-status` then adds an `outstanding findings: N` qualifier to the status line. The root-acceptance gate keeps the root open with this gap named. It does not count as an unresolved Blocking item: `roastCodeCapped:` is absent and the key is not disputed.

Either way, the round-2 Nit appears in Remaining as an outstanding deferred finding (punch list), with its reason and ref.
