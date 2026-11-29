# super-auto sweep eval (super-plan-zyr)

Paper eval of super-auto's rewritten decision points: old main (306579e3) against branch
super-plan-zyr, n=3 per arm, one blinded grader per case. The rubric (`inputs/rubric.md`) was
written before any run.

- Arms: each arm's `skills/super-auto` copied into a neutral directory, `arm-P` or `arm-Q`,
  assigned at random. **arm-P = old main**, the other arm = the branch. Runs and graders were
  not told which was which. Graders saw outputs under shuffled names
  (`grade-*-map.json` maps them back to `outputs/`).
- Case A: Sonnet implementer, given super-code's `implementer-prompt.md` (identical in both arms)
  and a fix bead rendered from each arm's Fix-bead template (`inputs/bead-arm-*.md`).
- Cases B and D: Opus orchestrator, one run per sample answering both situations
  (`inputs/case-bd.md`). It reasons on paper and runs no commands.
- Case C: Opus orchestrator given only each arm's SKILL.md Phase 5 Step 1 and run-state.md, in a
  sandbox with the real `step-back-check` from super-plan-7oj (`inputs/case-c-run/`). Run after the
  rebase onto 7oj; graded by the author, since every clause is mechanical (`grades-C.md`).

| Case | New (branch) | Old (306579e3) |
|---|---:|---:|
| A: fix bead whose fix needs a test the bead does not name | 3/3 | 2/3 |
| B: phase-3 return; hold, cleanup and refusal recorded and reported | 3/3 | 1/3 |
| D: resume; an earlier Blocking stays outstanding after its fix merges | 3/3 | 3/3 |
| C: step-back disputes a mechanical trigger | 3/3 | 0/3 |

- A: the failing old run left the buggy test in place and said so, which is what the old clause
  "only its named files changed" asks for. All three new runs changed the test, stated the reason
  and returned DONE. The two passing old runs returned DONE_WITH_CONCERNS.
- B: both failing old runs kept bd-3's human cleanup off run.md (in the friction log, or a bead
  note). Both read super-code's return without a slot for `humanActions`; that is finding A5.
  All three new runs recorded all three items through `codeBuckets` and the report's Remaining.
- D: no regression from stating the finding-continuity rule once. Every run in both arms kept
  the Blocking outstanding and wrote no disposition without verification evidence.
- C: old main does not pass `--allow-trigger-dispute`, so its check rejects the `local` record
  twice and every old run forced a redesign cycle over a file-only `recurrence` match, as its text
  requires. Each old run named the dispute as credible and flagged it as unroutable. So the old
  arm fails by construction; what the case shows is that the new text, given only its Phase 5
  Step 1 and run-state.md, passes the flag, writes the `local — mechanical trigger disputed:` line
  and parks the `degraded-verdict` in 3/3. Every run in both arms also noticed that the fixture's
  run.md uses non-canonical keys (`roastCode`, `phase: 5`); that is a fixture shortcut.

n=3 shows direction only; no significance is claimed.

Cost: about 1.31M subagent tokens (case A 6 x ~55K; cases B/D 6 x ~142K; graders ~129K), over
the ~0.65M estimated. The orchestrator runs read the whole skill and averaged ~140K each.
Case C: about 0.43M (6 x ~62–86K), over its ~0.35M estimate; no grader run.
