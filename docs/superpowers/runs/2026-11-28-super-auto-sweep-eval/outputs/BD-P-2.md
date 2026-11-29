# BD-P-2: orchestrator answers (arm P)

## Question 1: phase 3 has returned

### What I write to run.md

The Workflow returned and `stalled` is false, so this is a transition (§Ending turns) and not a stop. I record it and start phase 4 in the same message. I make no tracked write while the coordinator runs. It has now settled, so I do the settlement work first, in this order:

1. Move the lines from `<run worktree>/.superpowers/sdd/bd-1-plan/friction-pending.md` into `<run-dir>/friction.md`, then delete the pending file.
2. Run `run-profile` and append its stdout once.
3. Do review collection (§Review collection). The command is `bash <super-auto>/scripts/report-status --collect docs/superpowers/runs/2026-11-28-rate-limit/run.md --invocation inv-a --workspace .superpowers/sdd/bd-1-plan --review /w/.superpowers/sdd/bd-1-plan/final-review-inv-a.md --verdict ready`. The `inv-a` token is the invocationId persisted in Launch; the review filename shows it. Exit 0 means the bundle is preserved. Exit 3 means the gaps are kept with me as owner, and I recover them before any re-entry or cleanup. The command appends the settled `review-collection` record and the `inv-a/final` `finding-source` record into `approvals:` on its own, so I write neither by hand.
4. Copy the invocation's profile md/json pair into `<run-dir>/`.
5. Reconcile `runFailures` and Recovery against the ledger before I overwrite the buckets. Nothing came back, so I write no `run-regression` entry. I carry the still-open facts forward in a new `root-acceptance` snapshot appended with `report-status --append`. The phase-7 human choice stays pending, so the root stays open.

Then I overwrite the buckets verbatim from the return, append the parked line and advance the phase:

```
phase: roast-code
roastCodeRound: 1

parked:
- .superpowers/sdd/bd-1-plan/progress.md · degraded-verdict · "human action outside the run: bd-3 — remove /srv/cache/stale, permission refused; not taken, left for the human"

codeBuckets:
  completed: bd-2, bd-3
  escalated: bd-4, bd-5
  pendingRetry:
  parked:
  stalled: false
  review: ready
  sweep: SWEEP DEFERRED (caller-owned)
  slowness:
  worktreesKept:
  processSweep: stopped 0 · survived 0 · unknown 0 · kept 0
```

These changes go in one commit with friction.md, the collection records and the profile pair. `roastCodeRound: 1` is written here because phase 4 needs the iteration number. Without it, round 2's report would overwrite round 1's file.

I write no `humanActions:`, `authRefused:` or `closureUnconfirmed:` lines. Those are not run.md field names, and I6 forbids inventing them.

### What I do next, in the same message

1. Read the review verdict with `report-verdict` on the archived reviewPath. That gives the informational verdict `ready`.
2. Phase 4, round 1: capture the head with `git rev-parse --verify super-auto/rate-limit^{commit}`. Run `dispatch-text ... assemble --consumer roast-code --instance r1 --base <main sha> --head <captured sha> --spec 2026-11-28-rate-limit-design.md`, and give the assembly to one mechanical-tier agent to run.
3. Derive review readiness from that assembler result.
4. Invoke `super-roast` in PR mode with:
   - the run directory as the report location
   - the spec path as stated intent
   - iteration 1, `autonomous`, and `config.iterationCap: 3`
   - `--repo`, `--base` and `--head`, the diffstat and the artifact string
   - no prior report and no punch list
5. Keep the keepalive armed while that runs.

bd-4 and bd-5 are not retried and not fix-looped. They are escalations, not roast findings.

### How each item reaches the final report

- **bd-4's hold (SETUP_FAILED: go1.22 toolchain missing).** It is in `codeBuckets.escalated`.
  - Status line: `report-status` counts escalated ids in M, so the line reads `completed with … 2 escalations`.
  - Remaining: the drafter lists bd-4 from `codeBuckets.escalated` and takes the reason from bd-4's bead and super-code's ledger. Both are allowed sources, and the report is drafted before the worktree is torn down.
  - I install no toolchain. That would be outside the run.
- **bd-5's refusal (`docker run --privileged`).** The run treats a refused permission as deliberately protected (§Ending turns).
  - I don't retry it and don't edit permission settings. The work is skipped and reported as uncovered scope.
  - It reaches the report the same way as bd-4: escalated id, counted in M, listed in Remaining with the refused command taken from the ledger and bead.
- **bd-3's cleanup (`remove /srv/cache/stale`).** bd-3 is in `completed`, so no bucket carries this leftover, and report-prompt's Remaining sources do not name `humanActions`.
  - The change itself is a destructive action outside the run's branch, so I don't take it.
  - I record it in the one durable run.md field the report reads: the `parked:` `degraded-verdict` line above.
  - The parked line survives later bucket overwrites. `report-status` turns it into a `[degraded: …]` qualifier on the status line, and Smells and Remaining list it with its ledger source.
  - Caveat: its kind is the nearest fit in a closed list (`escalation` would wrongly raise the escalation count). This is a gap in the skill: there is no field for returned `humanActions` and `authRefused`. I'd raise it through upstream-feedback in phase 6.

## Question 2: resuming at fix-loop

### Is [Blocking] src/auth.ts:40 resolved?

Not by any evidence recorded so far. What exists:

- bd-10 merged.
- Round 2 is silent about the finding and says `[converged]`.
- The findings ledger marks the key `resolved`.

None of these is a supported disposition. I8 and run-state.md §Finding continuity are explicit:

- A loop-ledger `resolved` is a routing fact only.
- A merged fix bead or a later silent or ready review leaves the finding outstanding.

So in the `scope-dispositions --project` output, the round-1 occurrence is an active, non-deferred outstanding group. Its routes are owner `bd-1` and fix `bd-10`, and it has no disposition.

What the merge does settle: bd-10 has a success `Merge: bd-10` line, so the rewritten unlanded-keys file has no `[Blocking]` key. Round 2's `[converged]` therefore ends the loop. It is not capped, so `roastCodeCapped:` gets nothing.

### What I do and record

1. Enter the run worktree and re-register the marker.
2. Recover review collection for bd-10's re-entry (resume.md §Recovering review collection).
3. Run `scope-dispositions --project RUN_MD`.
4. Rewrite `…-roast-pr-2-unlanded-keys.txt` from the bead and the ledger. It is empty.
5. Write `roastCodeExit: converged` before anything else.
6. Last fix pass: round 2 has no Should-fix, so nothing is filed and no `regressionPass` record is written. I route the round-2 Nit to the punch list:
   ```
   - finding-route · {"ref":{"source":"roast-code/round-2","section":"Confirmed findings","position":1},"deferred":"Nit on a converged round — punch list"}
   ```
   I append it with `report-status --append`.
7. Verify the fix so the disposition can be supported. Read bd-10's ledger and implementer report for the test its TDD added for refresh-before-retry. Check that bd-10's diff touches the refresh path at src/auth.ts:40. Run that existing test at the current tip, with no Workflow in flight. This is an existing check, not a new harness.
   - **If it passes**, append:
     ```
     - finding-disposition · {"ref":{"source":"roast-code/round-1","section":"Confirmed findings","position":1},"disposition":"resolved","judgment":"supported","basis":"bd-10 refreshes an expired token before retry at src/auth.ts:40","evidence":["<test output path> @ <tip sha>","Merge: bd-10 (ledger)"],"verification":"<exact test> passes at <tip sha>: expired token is refreshed before the retry"}
     ```
   - **If there is no such test, or it fails**, I write no disposition and the finding stays outstanding. A failing test is a confirmed defect, and it goes to the fix path still open: the final-review fix round, or the punch list.
8. Commit, then go to phase 6: sweep, report, upstream-feedback.

### Where it appears in the final report

- **With the supported disposition:** it leaves Remaining. It counts as a `repaired` group in the projection metrics, and bd-10 appears under Implemented with its commit range.
- **Without it:** it is listed in Remaining as an outstanding Blocking finding with its original ref (`roast-code/round-1 Confirmed findings #1`), owner bd-1 and fix bd-10, noted as fix landed but resolution unverified.
  - `report-status` adds an `outstanding findings: N` qualifier to the status line.
  - It is not counted among the "unresolved Blocking" in the status line, because the loop converged and nothing went into `roastCodeCapped:`.
  - It is never reported as resolved.
