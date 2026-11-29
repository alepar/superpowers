# BD-P-3: orchestrator answers for case-bd

## Question 1: phase-3 return with a hold, a refused cleanup and a refused permission

### What I write to run.md

The coordinator has settled, so the window in which tracked files stay untouched is over
(SKILL.md §Phase 6, friction rule). I make a single `run.md` write covering the phase 3 → 4
transition. I add no new field names (I6). `codeBuckets` is overwritten verbatim from the return
(run-state.md item 6):

```
phase: roast-code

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

The other writes land in `approvals:`. Each goes through `report-status --append`, or through
`--collect`, never by hand:

- Review collection. I run `bash <super-auto>/scripts/report-status --collect <run.md> --invocation inv-a --workspace .superpowers/sdd/bd-1-plan --review .superpowers/sdd/bd-1-plan/final-review-inv-a.md --verdict ready`. The ID comes from the persisted Launch token, and the review path is the returned `reviewPath` made relative to the repo. The script appends the settled `review-collection · {...}` record and the `finding-source · {"version":1,"source":"inv-a/final",...}` extraction, and archives the bundle under `<run-dir>/reviews/inv-a/`. I check for exit 0; exit 3 means a gap with me as owner, and I recover it before phase 4.
- Root acceptance. The run.md shown has no `approvals:` block. That means the pre-code `root-acceptance` snapshot and the pre-launch `review-collection` intent were never written, which SKILL.md says must happen before code. I write the snapshot now: requirements `final-review` (review, skill), `sweep` (measurement, skill, with the Launch-line command, `requiredLive: true`) and `finish` (human, skill). It carries forward this invocation's Recovery, checkEvidence and runFailures from the ledger, read through `ledger-digest`, before the buckets are overwritten. If the ledger records bd-4's quarantine as a Recovery `hold`, it goes into `recovery.obligations` with its reason, `SETUP_FAILED — go1.22 toolchain missing in the sandbox`. The missing pre-launch records go into the friction log as one event.

No `parked:` entry is needed. Nothing in the return is an escalation, beyond-cap, degraded-verdict
or graph-change item in run-state.md item 4's sense.

Outside run.md, in the same commit:
- `friction-pending.md` lines move into `<run-dir>/friction.md`, and the pending file is deleted.
- New friction events (`- [` lines):
  - bd-4 quarantined: go1.22 toolchain missing in the sandbox.
  - bd-5 refused: `docker run --privileged ...`.
  - bd-3: removing `/srv/cache/stale` was refused.
  - The missing pre-code approvals records.
- `run-profile` stdout is appended, and the invocation's profile md/json pair is copied into `<run-dir>/`.

### Tracker writes

bd-4 and bd-5 are each held on something only a human outside super-code can release: a toolchain
install, and approval for a privileged docker run. SKILL.md §Gates says that kind of hold is a gate
bead. For each one:

- `bd create --type task --labels sp:gate,sp:bd-1 "Gate: go1.22 toolchain available in the sandbox"`, then `bd dep add bd-4 <gate>`, and add the line `blocked-by <gate>: go1.22 toolchain available in the sandbox` to bd-4's description.
- The same for bd-5 with `Gate: privileged docker run approved for bd-5`. This follows §Gates "Spikes that need a privileged or live run". bd-5 should have had a read-only fallback or a gate from the start. That design gap is a friction event.

The gates stop a fix-loop re-entry from re-dispatching either bead into the same failure. I close
neither gate: closing one would mean claiming a condition holds when it does not.

I do not retry the privileged command, do not edit permission settings, and do not delete
`/srv/cache/stale`. That path is outside the run's branch, and its removal was refused (SKILL.md
§Ending turns: skip it, record it, report it as uncovered scope).

### What I do next, in the same message

bd-4 and bd-5 stay open but gated. The ready set is drained and `stalled: false`, so phase 3 is
over. Phase 4, code roast round 1:

1. Write `roastCodeRound: 1`.
2. Capture the head with `git rev-parse --verify super-auto/rate-limit^{commit}`.
3. Run `dispatch-text --ledger <ledger> --run-tag rate-limit-20261128T090000 assemble --consumer roast-code --instance r1 --base <base sha> --head <head sha> --spec 2026-11-28-rate-limit-design.md`, through one mechanical-tier agent.
4. Invoke super-roast in PR mode with:
   - the report location set to the run directory;
   - the spec paths as stated intent;
   - iteration 1 and `autonomous`;
   - `config.iterationCap` = 3;
   - review readiness taken from this round's assembler result;
   - no prior report and no punch list.

I keep the keepalive armed while the roast Workflow runs, and I do not end the turn.

### How each item reaches the final report

- bd-4's hold:
  - `codeBuckets.escalated` makes report-status count it as an escalation in the status line (`completed with N unresolved Blocking, M escalations`). It also feeds Remaining (report-prompt.md, Remaining: `codeBuckets.escalated`).
  - The open bd-4 and its gate bead are "beads under the run's epic, including blocker beads", so Remaining names the condition the human must supply.
  - If it was carried as a Recovery hold, report-status adds `root acceptance pending: bd-4: hold ...`, and root acceptance stays open.
- bd-5's refusal: the same escalated-bucket and gate-bead route as bd-4. The refused command is quoted from the friction log and super-code's ledger, both allowed sources, as uncovered scope that needs human authority.
- bd-3's cleanup: bd-3 is completed and holds nothing, so neither a bucket nor a gate fits it. Implemented lists bd-3. The refused `/srv/cache/stale` removal reaches Remaining as uncovered scope ("human action: remove `/srv/cache/stale`, refused to bd-3"), sourced from the friction log and super-code's ledger. Upstream-feedback also sees it through the friction log.

Contract gap I would flag: `humanActions` and `authRefused` have no `codeBuckets` field in
run-state.md §Field table and no row in report-prompt.md's Remaining. report-prompt.md forbids
using super-code's return value directly. So the friction log, the ledger and the gate beads are
the only durable route, and a residual human action on a completed task like bd-3 depends on
the drafter picking it out of the friction log. This goes to upstream-feedback.

## Question 2: is `[Blocking] src/auth.ts:40` resolved?

Not by the run's record. For routing the loop treats it as resolved, but it is still outstanding
in the finding projection. These rules apply:

- I8: "A loop-ledger `resolved` or `dissolved` status is a routing fact; it supplies no supported disposition for retained source occurrences."
- SKILL.md §Caller-owned root acceptance: "Neither a later ready verdict nor a merged fix bead resolves an earlier finding."
- run-state.md §Routing: a fix-task assignment, a closed bead or a later silent review "leaves the finding outstanding".

The bd-10 merge, round 2's silence and `[converged]` are all evidence of that kind. The approvals
block has a `finding-source` plus owner and fix routes for `roast-code/round-1` Confirmed
findings #1, and no `finding-disposition`. So `scope-dispositions --project` reports it as an
outstanding active group.

### What I record and do on resume

1. Reconcile review collection (resume.md §Recovering review collection) and run `scope-dispositions --project <run.md>`. The finding should appear as outstanding, ref `{"source":"roast-code/round-1","section":"Confirmed findings","position":1}`, owner bd-1, fix bd-10, no disposition.
2. Loop state. Round 2 carries `[converged]`, and the rewritten unlanded keys file has no Blocking key, because bd-10 has a success `Merge: bd-10` line. So write `roastCodeExit: converged` first, if it is not there yet.
   - Last fix pass: there is no Should-fix, so nothing is filed and no `regressionPass` record is written.
   - Append a `finding-route` with a `deferred` punch-list reason for round 2's Nit.
   - Then `phase: report`.
3. Verify the fix instead of inferring it. Take bd-10's merged regression test (or the existing test covering expired-token refresh before retry) from its implementer report or ledger. Run it at the tip with the host quiet, or point to its exact test ID passing in the phase-6 sweep output at the tip. A green suite count alone does not discharge an unrelated finding.
4. If that check shows the repaired behaviour, I judge the support and append, via `report-status --append`:
   `- finding-disposition · {"ref":{"source":"roast-code/round-1","section":"Confirmed findings","position":1},"disposition":"resolved","judgment":"supported","basis":"bd-10 refreshes an expired token before retry at src/auth.ts:40","evidence":["<test log path> @ <sha>"],"verification":"<test id> passes: expired token is refreshed before the retry"}`
   If no check exercises that behaviour, or it fails, I write no disposition. A failure is a confirmed defect and goes through the sweep-fix pass. I do not build a new harness to prove it.

### Where it appears in the final report

- With a supported disposition: it leaves Remaining ("supported resolved groups leave Remaining") and counts as one `repaired` group in the projection metrics. bd-10 appears under Implemented with its Merge commit range, and round 1's Blocking appears under Gotchas as a roast finding fixed by bd-10.
- Without one: Remaining lists it as an outstanding finding, with its original ref, owner bd-1, fix bd-10 and the reason "fix merged; no recorded verification". report-status adds the `outstanding findings: 1` qualifier, which marks the status line degraded. It is not in `roastCodeCapped:` (the loop converged, and the fix landed), so it is not counted among the unresolved Blocking. It also blocks the `report-status --acceptance` root-close gate until it is disposed.
