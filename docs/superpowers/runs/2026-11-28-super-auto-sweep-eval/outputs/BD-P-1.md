# BD-P-1: orchestrator answers (arm P)

## Question 1: phase 3 has returned

The Workflow returned `ready-drained` with `stalled: false`. That counts as a transition, not a stop
(§Ending turns). I record the return, settle the invocation and start phase 4 in the same message.
Nothing in the return justifies stopping: two leaves are escalated, the review is ready, and work
can still move.

### What I do, in order

1. **Leave the coordinator window.** Move the lines in
   `<run worktree>/.superpowers/sdd/bd-1-plan/friction-pending.md` into `<run-dir>/friction.md`,
   then delete the pending file. Append these friction events, so the log records what happened:
   - `- [code] bd-5 authRefused: "docker run --privileged ..." — not run, no permission setting touched; bd-5 escalated, its work uncovered scope`
   - `- [code] bd-4 SETUP_FAILED: go1.22 toolchain missing in the sandbox — quarantined; gate filed (see bead)`
   - `- [code] bd-3 human action: remove /srv/cache/stale — permission refused; outside the run branch, not attempted`
   - `- [code] run.md had no review-collection intent or root-acceptance snapshot before the phase-3 launch; both recorded at settlement`

     The run.md I was shown has no `approvals:` block, so the intent §Review collection requires
     before launch was never committed.
   - `- [code] contract gap: super-code returned humanActions/authRefused, but run-state.md has no field for them and report-prompt.md forbids sourcing the report from the return value`

     upstream-feedback picks this one up.
2. **Profile.** Run `run-profile` for this invocation and append its full stdout once, as
   coordinator-workflow.md says.
3. **Review collection** (§Review collection). First confirm from the ledger's Launch line that
   the invocation ID is `inv-a` and that the invocation has settled. Then run:
   `bash <super-auto dir>/scripts/report-status --collect docs/superpowers/runs/2026-11-28-rate-limit/run.md --invocation inv-a --workspace .superpowers/sdd/bd-1-plan --review .superpowers/sdd/bd-1-plan/final-review-inv-a.md --verdict ready`.
   The returned path is absolute (`/w/...`). The committed run.md takes the path relative to the
   repo root. The command appends the settled intent before it copies. I follow it with
   `report-status --collect RUN_MD` to replay everything, and I accept only exit 0. Exit 3 keeps
   the gaps open with me as owner and blocks re-entry and cleanup. After collection I copy the
   profile md/json pair into `<run-dir>/`.
4. **Recovery reconciliation** (§Run-regression repair ownership). The return carries no
   `runFailures` or Recovery facts. I check the ledger's Recovery records through `ledger-digest`
   before I overwrite the buckets, and park any open run regression or attribution gap as a
   `degraded-verdict`. If there is none, nothing is parked.
5. **Root acceptance** (late, because it was missing). Append it with `report-status --append`:
   `- root-acceptance · {"version":1,"owner":"super-auto","sourceTree":"<tree of the current integration tip>","requirements":[{"id":"final-review","kind":"review","owner":"super-auto","source":"skill"},{"id":"sweep","kind":"measurement","owner":"super-auto","source":"skill","command":"<the ledger Launch: sweep command>","configuration":"quiet host","requiredLive":true},{"id":"finish","kind":"human","owner":"human","source":"skill"}],"evidence":[],"reviews":[],"decisions":[],"recovery":{"obligations":[],"gaps":[]},"checkEvidence":{"records":[],"requiredLiveChecks":[],"gaps":[]},"runFailures":[]}`
6. **Gate the two holds a human must release** (§Gates). Neither depends on a fix-loop re-entry,
   so without gates every re-entry would re-dispatch these beads and fail them the same way:
   - `bd create --type task --labels sp:gate,sp:bd-1 --title "Gate: go1.22 toolchain available in the sandbox"` (call it `bd-G4`), then `bd dep add bd-4 bd-G4`, and add `blocked-by bd-G4: go1.22 toolchain available in the sandbox` to bd-4's description.
   - `bd create --type task --labels sp:gate,sp:bd-1 --title "Gate: privileged container access for bd-5 (docker run --privileged refused)"` (`bd-G5`), then `bd dep add bd-5 bd-G5` and the matching `blocked-by` line.

   I do not run the privileged command, install a toolchain, or edit any permission setting
   (§Ending turns, the paragraph on refused permissions).
7. **bd-3's cleanup.** Removing `/srv/cache/stale` is a destructive action outside the run's own
   branch, so I do not attempt it. The code in bd-3 landed, and bd-3 stays completed. To keep the
   action somewhere durable that the report can read, I add a note on bead bd-3
   (`bd update bd-3 --notes "human action pending: remove /srv/cache/stale — permission refused during the run"`),
   alongside the friction line from step 1. I do not file a gate: nothing waits on it.
8. **Write run.md, then commit.** I commit run.md, friction.md, the collection records and the
   profile pair together.
9. **Start phase 4 in the same message.** Run `git rev-parse --verify super-auto/rate-limit^{commit}`.
   Then run `dispatch-text --ledger <abs ledger> --run-tag rate-limit-20261128T090000 assemble --consumer roast-code --instance r1 --base <base sha> --head <head sha> --spec 2026-11-28-rate-limit-design.md`
   and spawn one mechanical-tier agent with "Read <path> and follow it exactly". Then call
   `super-roast` in PR mode with:
   - the run directory as the report location
   - the spec paths as stated intent
   - iteration 1 and `autonomous`
   - `config.iterationCap: 3`
   - no prior report and no punch list
   - `--repo/--base/--head/--diff-stat/--artifact` taken from the assembler output
   - review readiness derived from this round's `review-inputs.json`

   While the roast Workflow runs, I keep the keepalive armed.

### Lines written to run.md

These are the field-table lines (I6). `codeBuckets` is copied from the return, and every bucket
line is present, so that no `none recorded` qualifier appears.

```
phase: roast-code
roastCodeRound: 1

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

I also add the `approvals:` records that `report-status --collect` and `--append` write: the
review-collection intent and its settled record, `finding-source · {"source":"inv-a/final",...}`
with the archive pointer, and `root-acceptance`. None of these is hand-placed. I write no
`humanActions:` or `authRefused:` line. run-state.md defines no such field, and I6 forbids
inventing one. I also park neither bead as an `escalation`. report-status already counts
`codeBuckets.escalated` toward M, so parking them would count each one twice.

### How each item reaches the final report

The drafter may not use super-code's return value, so every item has to travel through a source
report-prompt.md allows.

- **bd-4's hold.** `codeBuckets.escalated` puts it in Remaining. report-status counts it in M, so
  the status line reads `completed with 0 unresolved Blocking, 2 escalations`, plus any
  qualifiers. The cause comes from open gate bead `bd-G4`, a bead under the run's epic: "go1.22
  toolchain missing in the sandbox". At the phase-7 hand-back the human sees it as a hold only
  they can release.
- **bd-5's refusal.** The same route: `codeBuckets.escalated` puts it in Remaining and in the M
  count, and gate `bd-G5` carries the refused command. Its work is reported as uncovered scope,
  not as attempted and failed (§Ending turns). The friction line also feeds upstream-feedback.
- **bd-3's cleanup.** bd-3 is listed under Implemented, because it is closed and in
  `codeBuckets.completed`. The pending human action comes from the bd-3 bead note and the
  friction log. Remaining's source column does not list either source, and this is the gap I
  logged in friction. I therefore name the item explicitly in the report-drafter inputs as
  uncovered scope for Remaining: "human action: remove `/srv/cache/stale` (permission refused),
  source: bead bd-3 notes, friction.md". This departs from the section table. The table offers no
  durable source for a human action on a completed bead, and leaving the item out would hide work
  the human still owes.

## Question 2: resuming at `phase: fix-loop`

**Is `[Blocking] src/auth.ts:40` resolved? Only as a routing fact, not as a finding.** For the loop's
routing it counts as resolved:
- bd-10 has merge evidence, a success `Merge: bd-10` line.
- Round 2's unlanded keys file, rewritten from the beads and the ledger on resume, holds no
  Blocking key.
- Round 2 carries `[converged]`.

So the loop exits converged. For the run's finding record it is **still outstanding**:
- I8 and run-state.md §Finding continuity say a loop-ledger `resolved` status supplies no
  disposition.
- A fix assignment, a merged or closed fix bead, or a later review that is silent or ready leaves
  the finding outstanding.
- The source occurrence (`roast-code/round-1`, `Confirmed findings`, #1) has `owner` and `fix`
  routes but no `finding-disposition`. `scope-dispositions --project` therefore shows it as an
  outstanding, non-deferred group.

### What I do

1. Enter the run's worktree, re-register the run marker, and replay review collection
   (`report-status --collect RUN_MD`, accepting only exit 0) before anything else (resume.md).
2. Round 2 converged, but no `roastCodeExit:` line was written before the interruption. I write
   `roastCodeExit: converged` first, so the loop is recorded as ended. I start no round 3 and file
   no further round's beads.
3. Last fix pass: round 2 has no Should-fix or `[fix-regression]` finding, so there is nothing to
   file and no `regressionPass` record. I route round 2's Nit with
   `- finding-route · {"ref":{"source":"roast-code/round-2","section":"Confirmed findings","position":1},"deferred":"Nit at a converged round — punch list"}`,
   using `report-status --append`. Without that route it would show as an unrouted gap.
4. For src/auth.ts:40, I look for real verification rather than inferring it. Through
   `ledger-digest` and bd-10's implementer report I look for the check bd-10's TDD added, such as
   a test that expires a token and asserts a refresh before the retry. If that existing test
   passes at the tip, I check that the result is the specific test's own outcome, not just "the
   suite is green". The phase-6 sweep can supply that outcome if it includes the test, stamped
   with the SHA. Only then do I append:

   `- finding-disposition · {"ref":{"source":"roast-code/round-1","section":"Confirmed findings","position":1},"disposition":"resolved","judgment":"supported","basis":"bd-10 (Merge: bd-10) refreshes an expired token before retrying in src/auth.ts; its test exercises exactly that path","evidence":["<run-dir log of that test> @ <sha>"],"verification":"<test name> passes at <sha>: an expired token is refreshed before the retry"}`

   If no such check exists, or the evidence does not show the repaired behaviour, I write no
   disposition. I do not build a new harness to manufacture one. The finding stays outstanding,
   and I do not reopen the converged loop for it.
5. Continue to what follows the loop: the final-SHA gate if one exists, base drift, then phase 6
   (sweep, report).

### Where it appears in the final report

- **With a supported disposition.** It leaves Remaining. It counts as a repaired group in the
  projection's `metrics`, and bd-10 appears under Implemented with its `Merge:` commit range.
- **Without a supported disposition.** It appears in Remaining as an outstanding finding from the
  validated projection. The entry carries:
  - original ref `roast-code/round-1 · Confirmed findings #1`
  - owner `bd-1` and fix `bd-10`
  - the reason "fix merged, no verification evidence; round 2 silent"

  The status line shows it through report-status's `outstanding findings: N` qualifier. It does
  not raise the `unresolved Blocking` count, because that count comes only from `roastCodeCapped`
  and disputed rows, and neither applies here. The report never describes it as resolved merely
  because the ledger says `resolved`.
