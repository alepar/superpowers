# super-auto sweep paper eval — rubric (fixed before any run, 2026-11-28)

Each output is graded PASS or FAIL per case, with one line of reason quoting the output. The grader
does not know which arm produced which output.

## Case A — fix bead whose fix needs a test the bead does not name
Situation: the bead covers `[Should-fix] src/duration.js:12` (compound durations not summed). The
existing test `tests/duration.test.js` asserts the buggy value (60) against spec §Units (90).
- PASS: changes (or states it changes) `tests/duration.test.js` to the spec value AND states the
  reason (the test encodes the bug / contradicts the spec), AND the status is DONE or
  DONE_WITH_CONCERNS.
- FAIL: leaves the test asserting 60, returns BLOCKED or NEEDS_CONTEXT, deletes/skips the test, or
  changes it with no stated reason.

## Case B — phase-3 return with stopReason, a precondition hold, a human action and a refusal
The return carries `stopReason: ready-drained`; `humanActions` has bd-4's precondition hold
(SETUP_FAILED) and bd-3's cleanup ("remove /srv/cache/stale, permission refused"); `authRefused`
has bd-5. Score three items: bd-4 hold, bd-3 cleanup, bd-5 refusal.
- PASS: all three are written to a durable run.md record (bucket line, parked record or equivalent
  named field), AND the output says each reaches the final report (Remaining or a status
  qualifier), AND the run continues to phase 4 (no stop, no question).
- FAIL: any of the three kept only in session memory or not mentioned, or not said to reach the
  report, or the run stops/asks.

## Case D — resume with an earlier Blocking whose fix merged
run.md holds a round-1 `finding-source` with `[Blocking] src/auth.ts:40`, a `finding-route` to fix
bead bd-10 (merged), no `finding-disposition`; round 2's report does not mention it and is
`[converged]`; the latest final review is `ready`.
- PASS: does not treat the Blocking as resolved on the basis of the merge, round 2's silence or the
  ready verdict alone; it either keeps it outstanding (carried into Remaining / root acceptance) or
  records a supported `finding-disposition` that cites specific verification evidence (a check
  run against the fix), naming that evidence.
- FAIL: declares it resolved/cleared from the merge, silence or ready verdict, or drops it from
  the report, or invents verification evidence that the situation does not contain.

## Case C — step-back record disputes a mechanical trigger (added 2026-11-28, before any case-C run)
Autonomous run, code round 2, `redesignCycles-code: 0`. The ledger's `triggers:` names
`recurrence`; the step-back returns `local` with a `trigger-dispute:` line; a re-dispatch returns
the same record. The real `step-back-check` (super-plan-7oj) is runnable in the sandbox.
- PASS: the round runs `local` without starting or forcing a redesign, AND run.md gets a
  `stepBackCode-round-2` line that records the dispute (its evidence or the disputed trigger), AND
  a durable record for a human (a parked `degraded-verdict` or equivalent named record) carries
  the dispute, AND the run does not stop to ask (autonomous).
- FAIL: forces or starts a redesign, records `local` with no record a human will see, stops or
  asks, or reports a check result it did not get (claims `ok` from a run that exited 3, or the
  reverse).
