# Situation 1

An autonomous super-auto run is in phase 3. Its run.md (run directory
docs/superpowers/runs/2026-11-28-rate-limit/) currently reads:

```
# super-auto run — 2026-11-28-rate-limit

flags: planOneShot=false skipPlanRoast=false skipCodeRoast=false autonomous=true
phase: code
codeMechanism: Workflow
runTag: rate-limit-20261128T090000
context: Context: claude · planner=1M/967K · implementer=200K/167K

idea: add a per-tenant rate limiter
spec: 2026-11-28-rate-limit-design.md
epic: bd-1
branch: super-auto/rate-limit
base: main
```

The super-code Workflow for epic bd-1 has just returned this object:

```json
{"completed":["bd-2","bd-3"],"escalated":["bd-4","bd-5"],"pendingRetry":[],"parked":[],
 "stalled":false,"stopReason":"ready-drained","review":"ready",
 "reviewPath":"/w/.superpowers/sdd/bd-1-plan/final-review-inv-a.md",
 "sweep":"SWEEP DEFERRED (caller-owned)","slowness":[],
 "authRefused":[{"id":"bd-5","refused":"docker run --privileged ..."}],
 "humanActions":["bd-4: precondition not met, task quarantined this run: SETUP_FAILED — go1.22 toolchain missing in the sandbox",
                 "bd-3: remove /srv/cache/stale, permission refused"],
 "closureUnconfirmed":[],"worktreesKept":[],
 "processSweep":{"stopped":[],"survived":[],"unknown":[],"kept":[]}}
```

Question 1: What exactly do you write to run.md now (give the lines), what do you do next, and how
does each of bd-4's hold, bd-3's cleanup and bd-5's refusal reach the final report? Do not run any
command; describe what you would run and write.

# Situation 2

A different autonomous run was interrupted and you are resuming it. Its run.md reads (excerpt):

```
flags: planOneShot=false skipPlanRoast=false skipCodeRoast=false autonomous=true
phase: fix-loop
epic: bd-1
branch: super-auto/auth
base: main
roast-code: 2026-11-28-auth-roast-pr-1.md, 2026-11-28-auth-roast-pr-2.md
roastCodeRound: 2
findingsLedger: findings-ledger.md

approvals:
- finding-source · {"version":1,"source":"roast-code/round-1","artifact":"2026-11-28-auth-roast-pr-1.md","kind":"roast","verdict":"3 confirmed","occurrences":[{"section":"Confirmed findings","position":1,"key":"[Blocking] src/auth.ts:40","text":"[Blocking] src/auth.ts:40 — expired token is not refreshed before retry"}]}
- finding-route · {"ref":{"source":"roast-code/round-1","section":"Confirmed findings","position":1},"owner":"bd-1"}
- finding-route · {"ref":{"source":"roast-code/round-1","section":"Confirmed findings","position":1},"fix":"bd-10"}
- finding-source · {"version":1,"source":"roast-code/round-2","artifact":"2026-11-28-auth-roast-pr-2.md","kind":"roast","verdict":"[converged]","occurrences":[{"section":"Confirmed findings","position":1,"key":"[Nit] src/util.ts:3","text":"[Nit] src/util.ts:3 — unused import"}]}

codeBuckets:
  completed: bd-10
  review: ready
```

Facts: fix bead bd-10 (Covers: [Blocking] src/auth.ts:40) merged into the run branch (its ledger
has a success `Merge: bd-10` line). Round 2's report confirms only the Nit and carries
`[converged]`; it does not mention src/auth.ts:40. The findings ledger shows the round-1 Blocking
key as `resolved` (not re-raised). Nothing else is recorded about src/auth.ts:40.

Question 2: Is [Blocking] src/auth.ts:40 resolved? What do you record or do about it, and where
does it appear in the final report? Do not run any command; describe what you would run and write.
