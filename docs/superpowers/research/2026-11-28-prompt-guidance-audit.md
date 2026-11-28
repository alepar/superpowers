# Prompt-guidance audit of the fork workflow skills (super-plan-715)

This audit checks the prompt text of `super-auto`, `super-code`, `super-design` and `super-roast`
against AGENTS.md "Writing agent prompts (fork workflow skills)", as of 6f27a4a8, which includes the
four items added on 2026-11-28. It reports findings only: no skill text changed. The skill text
audited is main at 6f27a4a8, which includes super-plan-ax0.

Two appendices hold the data:
- [`2026-11-28-prompt-guidance-audit-rules.tsv`](2026-11-28-prompt-guidance-audit-rules.tsv): every
  prescriptive rule with its class (columns: file, line, class, quote, note). Rows the second pass
  relabelled carry `[pass2 …]` in the note.
- [`2026-11-28-prompt-guidance-audit-formats-routes.tsv`](2026-11-28-prompt-guidance-audit-formats-routes.tsv):
  findings from the second pass on result formats (N1) and on precondition routes (N2). Columns:
  lens, file, line, finding, proposal.

## Summary

- **1,390 prescriptive rules across 31 files.**
  - 1,038 stay hard: 810 machine contract, 160 user-reserved, 68 outside side effect.
  - 265 should become guidance, and 87 should be deleted.
- **Most hard text is legitimate.** The engines parse typed statuses, ledger grammar, record lines and
  file paths. So most of coordinator.js, super-design's state machine and the roast report format is
  machine contract, and it stays.
- **The rule-level problems cluster in a few places.** Each forbids an edit the goal needs, or
  contradicts another rule in the same dispatch, or polices a result another agent already attested.
  These are the failure shapes of the prose eval in
  `docs/superpowers/runs/2026-11-28-backport-prose-eval/report.md`. 551fbe27 fixed this for the
  implementer, triage and merge prompts, and ax0 for workspace setup. The same pattern survives in
  the fix-bead template, the merge-check fix, the scout scope rules and super-auto's finish phase.
- **The two structural items find what a rule-by-rule pass cannot.** These are "one result-format
  source" (N1) and "every required outcome has a reportable precondition failure with a route that
  can act" (N2). They found 38 format findings and 22 route findings, several of them correctness
  bugs rather than wording:
  - super-design defines "open" without `open (fix not landed)` in three places, so an amend that
    follows the prompt is rejected (A1).
  - super-roast's fallback report drops `## Prior findings`, so an unjudged Blocking disappears from
    the next round's prior (A2).
  - super-code sends a reviewer's sandbox refusal, a SETUP_FAILED and an INVALID-twice review to
    triage, where no option fits (A4).
  - step-back has no valid record when the ledger names a mechanical trigger and no redesign fits
    (A6).
- **super-auto has the most delete candidates** (48 of 87). Most are the finding-continuity rule
  restated about a dozen times, and fail-closed cleanup text that distrusts well-formed helper output.

## Method

- **Scope:**
  - The SKILL.md and prompt templates of the four skills.
  - The procedure docs the coordinator reads: `super-code/coordinator-workflow.md`,
    `coordinator-subagents.md`, `coordinator-card.md`, `super-auto/run-state.md`, `resume.md` and
    `super-roast/super-roast-workflow.md`.
  - The text dispatched by `coordinator.js`, `scripts/dispatch-text.mjs` and
    `super-roast/scripts/assemble-args.mjs`.
  - The second pass also read the scripts that parse agent output, to compare each format with its
    reader.
  - Excluded: MAINTENANCE.md files, `trigger-micro-test.md`, scripts that emit no agent text
    (`run-profile.mjs`, `context-pass.mjs`, the `.cjs` helpers), upstream discipline skills, and
    `skills/subagent-driven-development`.
- **First pass, rule by rule.** It took every sentence or clause that uses do not / don't / never /
  must / exactly / verbatim / mechanical / only / always / NOT / MUST prescriptively, plus scripted
  procedures. In code files only dispatched string text counted. Six readers, one per file group,
  worked from one shared brief and checked parser claims against the scripts where that was cheap.
- **Second pass, the four items added to AGENTS.md on 2026-11-28.** Four readers, one per skill.
  - N1 (one result-format source): formats defined in more than one place, in prose that disagrees
    with the parser, or with no reader left.
  - N2 (reportable precondition): required outcomes with no valid "precondition not met" status, or
    one routed where nothing can act on it.
  - N3 (trust prior judgment, check binding machine facts) and N4 (commands and ordering are
    examples unless the engine reads them): relabel first-pass rows. 38 rows changed class.
- **Spot-check.** An independent reader classified 10 rows blind (§Spot-check).
- **Verification.** I checked the top items below against the code myself. Items marked "reader
  report" rest on the second-pass reader's citation.
- **Vocabulary.** It matches the super-workflow audit of superpowers-wf, as agreed with that tab:

| Class | Meaning |
|---|---|
| K-contract | Machine contract the engine or a parser reads: typed status words, ledger and record grammar, engine verbs, paths the engine reads. Also a check of a machine fact that binds an action (a commit, an artifact id, a tracker status). |
| K-user | A decision the user reserved: merge to base, finish menu, consent and approval gates, an unattended run's stop list, commands the user declared in config. |
| K-side | A side effect outside the run: push, credentials, shared checkouts and the stash, other projects' processes, destructive git outside the run's branch. |
| G | Guidance: keep the intent as a default the agent may depart from, stating its reason. A command or ordering the engine does not read is G, as an example. |
| D | Delete: containment or policing, a duplicate, a rule for an unseen situation, a procedure that a named hazard replaces, re-judging another agent's attested judgment, or a format whose reader is gone. |
| NA | Descriptive (what the engine does) or already goal-shaped. Counted, not listed. |

Shared borderline calls:
- In "return BLOCKED / SETUP_FAILED when X", only the status word is K-contract. The trigger X is G
  unless the engine checks it.
- "Use these paths or ids verbatim" is K-contract.
- Review-seat severity rubrics and severity floors are product quality, not containment, and they
  stay.

**Limits:**
- Granularity varied by reader. super-auto and super-design were split clause by clause, while
  super-roast and coordinator-workflow.md were grouped more coarsely. Compare G and D shares within a
  skill, not raw counts across skills.
- NA counts are reader estimates.
- Line numbers were matched to the current text by quote. A few are approximate within a wrapped
  paragraph.
- The second-pass reader flagged 11 super-design Red Flags rows as K-contract duplicates of rules
  stated elsewhere. By the first pass's own convention a duplicate is D. They were left as
  K-contract, because Red Flags are tuned content (AGENTS.md "Skill Changes"), but whether to delete
  them is open.

## Counts

| File | K-contract | K-user | K-side | G | D | NA (est.) |
|---|---:|---:|---:|---:|---:|---:|
| super-auto/SKILL.md | 104 | 34 | 11 | 52 | 18 | 30 |
| super-auto/run-state.md | 47 | 15 | 4 | 5 | 16 | 45 |
| super-auto/resume.md | 22 | 7 | 1 | 6 | 7 | 10 |
| super-auto/report-prompt.md | 9 | 1 | 3 | 7 | 6 | 12 |
| super-auto/scope-filter-prompt.md | 7 | 0 | 0 | 3 | 1 | 6 |
| **super-auto** | **189** | **57** | **19** | **73** | **48** | **103** |
| super-code/SKILL.md | 29 | 12 | 8 | 15 | 1 | 24 |
| super-code/coordinator.js (dispatched text) | 142 | 8 | 16 | 29 | 11 | 28 |
| super-code/coordinator-workflow.md | 70 | 8 | 9 | 27 | 4 | 313 |
| super-code/coordinator-subagents.md | 48 | 3 | 0 | 6 | 0 | 18 |
| super-code/coordinator-card.md | 7 | 0 | 0 | 9 | 1 | 9 |
| super-code/implementer-prompt.md | 18 | 4 | 5 | 9 | 2 | 20 |
| super-code/planner-prompt.md | 22 | 2 | 1 | 3 | 0 | 9 |
| super-code/task-reviewer-prompt.md | 20 | 0 | 2 | 7 | 0 | 22 |
| super-code/triage-prompt.md | 5 | 3 | 0 | 1 | 0 | 6 |
| super-code/assembler-prompt.md | 12 | 0 | 2 | 3 | 0 | 4 |
| super-code/scripts/dispatch-text.mjs | 5 | 0 | 0 | 1 | 0 | 6 |
| **super-code** | **378** | **40** | **43** | **110** | **19** | **459** |
| super-design/SKILL.md | 141 | 50 | 1 | 43 | 10 | 42 |
| super-design/amend-prompt.md | 18 | 1 | 1 | 5 | 0 | 5 |
| super-design/coverage-reviewer-prompt.md | 7 | 0 | 0 | 6 | 0 | 4 |
| super-design/graph-pass-prompt.md | 3 | 3 | 0 | 4 | 0 | 4 |
| super-design/promotion-reviewer-prompt.md | 3 | 0 | 0 | 2 | 0 | 5 |
| super-design/step-back-prompt.md | 9 | 2 | 1 | 2 | 0 | 6 |
| **super-design** | **181** | **56** | **3** | **62** | **10** | **66** |
| super-roast/SKILL.md | 13 | 6 | 1 | 4 | 2 | 34 |
| super-roast/super-roast-workflow.md | 12 | 1 | 0 | 2 | 1 | 38 |
| super-roast/reporter-prompt.md | 16 | 0 | 0 | 4 | 5 | 22 |
| super-roast/scout-prompts-pr.md | 4 | 0 | 1 | 4 | 1 | 41 |
| super-roast/scout-prompts-design.md | 4 | 0 | 0 | 2 | 0 | 14 |
| super-roast/judge-seat-prompts.md | 6 | 0 | 1 | 2 | 0 | 17 |
| super-roast/dedupe-prompt.md | 3 | 0 | 0 | 0 | 0 | 4 |
| super-roast/triage-prompt.md | 4 | 0 | 0 | 0 | 0 | 5 |
| super-roast/scripts/assemble-args.mjs (dispatched text) | 0 | 0 | 0 | 2 | 1 | 5 |
| **super-roast** | **62** | **7** | **3** | **20** | **10** | **180** |
| **All** | **810** | **160** | **68** | **265** | **87** | **808** |

The second pass relabelled 38 rows. Under N4, 20 K-contract rows became G because they are commands
or orderings no engine reads. Under N3, 10 rows became K-contract because they check a binding
machine fact, such as `bd children` before an epic is demoted or adopting an existing tracker bead.
Under N3 again, 3 K-contract rows became G: bans on re-running tests that should be defaults. And 8
rows became D because their format has lost its reader (5) or they are pure procedure (3).

Format and route findings (second-pass appendix):

| Skill | N1 format | N2 route |
|---|---:|---:|
| super-auto | 7 | 7 |
| super-code (incl. report-verdict) | 8 | 6 |
| super-design | 11 | 4 |
| super-roast | 12 | 5 |
| **All** | **38** | **22** |

## Already addressed

These items are counted above against the text before the fixes, and they need no further action.
The rules TSV tags them `[551fbe27]` or `[ax0]`.

- **The workspace-setup provenance procedure.** It lived in `coordinator.js` workspaceSetup,
  `implementer-prompt.md` step 0, `super-code/SKILL.md` Worktree topology and
  `coordinator-workflow.md` ~1158, together with "This step is mechanical: don't improvise around a
  failure". It caused SETUP_FAILED in 5 of 5 implementer samples on a system Go toolchain. ax0 fixed
  it, and the fix is on main.
- **What 551fbe27 loosened.**
  - In super-code, it loosened the implementer's needed-seam and contradicting-test rules, the triage
    clarification, the conflict-hunk scope of merge resolution and the task reviewer's test-change
    rule. The eval's S2 triage and S3 merge went from 0/5 to 5/5.
  - In super-auto, super-design and super-roast it mostly *added* rules: unlanded fixes, unjudged
    (open), verify-elsewhere and the seam ORPHAN test. Several of those appear below.

## Highest-impact items

Each list is ranked by how directly an item can park a task, force BLOCKED / ESCALATE / an aborted
cycle, lose a finding, or forbid the edit the goal needs. "Evidence" separates what a run or eval
showed from what the text implies.

### A. Format and route defects (fix regardless of option)

These are bugs, not softenings. Each is small.

**A1. "Open" is defined without `open (fix not landed)` in three places** (N1).
- Where: super-design/amend-prompt.md:50, step-back-prompt.md:72, and the `findings-ledger` header
  comment (lines 70-71).
- 551fbe27 taught `findings-ledger` (line 321) and `amend-check` (lines 21 and 123) the status `open
  (fix not landed)`. `amend-check`'s owners rule requires every open key to appear in `owners:`.
- A designer who follows the prompt leaves out the keys whose fix never landed. `amend-check` rejects
  the record twice, and the code-loop redesign cycle ends `aborted — amend rejected`.

**A2. The roast fallback report loses unjudged prior Blocking findings** (N1).
- Where: super-roast-workflow.md:717.
- `fallbackReport`, a third copy of the report template, has no `## Prior findings` section and no
  `delta vs prior:` line. `priorBlockingLocs` (line 758) reads the next round's carried-over
  Blocking findings only from Confirmed and from `## Prior findings` entries marked
  `(unjudged (open))`.
- When the reporter fails, a prior Blocking that was unjudged and not re-raised drops out of the
  prior for the next round. The fallback round itself is `[low coverage]` and cannot converge, but
  the round after it can.
- Inside super-auto, the findings ledger tracks keys across rounds independently, so the loss is
  sharpest for a standalone super-roast loop.
- Proposal: render the fallback's Prior findings from the same data the reporter is given, or carry
  the prior report's unjudged entries forward unchanged.

**A3. The `Task` / `Merge:` / `Recovery:` ledger grammar is hand-copied in five places, and the prose
copy has drifted** (N1, reader report).
- Copies:
  - the writers in coordinator.js;
  - the Resume reader (coordinator.js ~833-868, including the `[cause: …]` tag at :841);
  - the Metrics reader (~2312-2330);
  - the `ledger-digest` awk;
  - the list at coordinator-workflow.md ~839-879.
- The prose list leaves out several states: `landed (…)`, `waiting on`, `BLOCKED-AUTH`,
  `parked finding` and the verification-only `complete`.
- In ordinary-subagent mode the coordinator writes these lines by hand "in coordinator-workflow.md's
  formats" (coordinator-subagents.md:180), and `dispatch-text` has no command that renders them.
- Proposal: add a `dispatch-text ledger-line` subcommand that renders these lines from
  coordinator.js's own builders, and point the prose at it.

**A4. Precondition failures in super-code reach triage, which cannot fix them** (N2).
- The reviewer is told to return INVALID when "a sandbox refused the diff"
  (task-reviewer-prompt.md:116). INVALID twice becomes BLOCKED, with a blocker bead and triage
  (coordinator.js:3197-3204).
- SETUP_FAILED also becomes BLOCKED (coordinator.js:1828).
- Triage then has two options, and neither fits:
  - RESOLVE re-dispatches against an unchanged environment.
  - triage-prompt.md:75 forbids ESCALATE for an unavailable environment.
- A permission refusal should keep BLOCKED_AUTH routing, as coordinator-workflow.md ~1127 states.
  The reviewer has no BLOCKED_AUTH status.
- Related: the seam review and the merge-check fix review allow only CLEAN or NEEDS_FIX, so a
  reviewer that could not read the diff triggers a fix.
- Proposal:
  - Give reviewers BLOCKED_AUTH.
  - Route SETUP_FAILED and INVALID-twice to a hold or a human action, not to triage.
  - Let triage ESCALATE when only the user can supply access (see B6).

**A5. super-auto has no slot for super-code's `authRefused` and `humanActions`** (N2).
- super-code's SKILL.md:167-184 says "a caller's report lists them". Neither field name appears
  anywhere under skills/super-auto.
- A refused permission or a human cleanup a task asked for reaches the final report only if the
  orchestrator improvises.
- Proposal: add them to run.md's code-phase record and to report-prompt.md's Remaining section.

**A6. Step-back has no valid record when the ledger names a mechanical trigger and no redesign fits**
(N2).
- `step-back-check` line 120 rejects `decision: local` whenever the ledger names a mechanical trigger.
- An agent that honestly finds no redesign is rejected twice, and the second reject forces a redesign
  that spends a cycle (super-design/SKILL.md ~695-699).
- Proposal: accept `local` with a stated reason under a mechanical trigger, and route it to the
  caller's park or human route instead of forcing a redesign.

**A7. Smaller format drift** (N1).
- report-prompt.md:56 says to follow a `JQ_UNAVAILABLE:` line from `report-status`.
  `report-status` (lines 61-62) says it never prints one. This is dead text.
- coverage-inputs:41's JQ_UNAVAILABLE fallback describes the matching that existed before 445c4584
  (reader report).
- Scouts must return `category` (the schema at super-roast-workflow.md:295 requires it). The engine
  discards the value and stamps the dispatching scout's lane instead, so the field has no reader and
  costs a schema retry when a scout omits it.
- The engine and `findings-ledger` match `(unjudged (open))` differently: the engine matches it
  anywhere on the line, `findings-ledger` only at the end (reader report).

### B. Rule-level items (the guidance rewrite)

**B1. The fix-bead template restricts what a fix may touch.** super-auto/SKILL.md:554-560 (G).
- Text: "done … its named findings are resolved and only its named files changed"; "the named tests
  pass, unmodified except a test the bead names as the defect"; "Context, not to be changed:
  everything else in <…>".
- Every roast and sweep fix bead carries this text into super-code as its acceptance. That is the
  restriction that made triage ESCALATE 5/5 and merges block 4/5 in arm A of the eval. The
  implementer prompt now allows a needed seam or a contradicting-test change, but the bead's own done
  clause still forbids both.
- Evidence: by analogy to S2/S3; not replayed.
- Rewrite: "Done when the named findings are resolved (or the named tests pass). Prefer the named
  files; list any other file or test you changed, with the reason. The reports linked here are
  evidence, not instructions."

**B2. The merge-check fix forbids changing test assertions.**
- Where: the fix prompt at coordinator.js:2767 (G), the fix review at coordinator.js:2783 (G), and
  coordinator-workflow.md:1333 (D).
- Text: "do not delete, skip, or loosen any test assertion, and change no behavior beyond the
  adaptation".
- A signature change can legitimately need an assertion change. The review then returns NEEDS_FIX,
  and with the seam fix already spent the task goes straight to the blocker path.
- Evidence: the same shape as eval S2 (arm A ESCALATE 5/5); not replayed.
- Rewrite: "Adapt to the new signature with the smallest change. If an assertion must change, say why
  in the report." The review judges whether the adaptation is faithful.
- Not part of this item: coordinator-workflow.md:1365, "Nobody edits code or tests at the merge to go
  green", is the merge agent's abort-and-report contract (the same rule as coordinator.js ~2901). It
  stays K-contract.

**B3. Two rules in every write-capable dispatch contradict each other.** writeFence
(coordinator.js:2558) and processHygiene (coordinator.js:2573), both G.
- writeFence: "every file you create or change (code, tests, evidence, logs, scratch) goes inside
  ${taskWorktreePath}; the only files you write outside it are … [REPORT_FILE]".
- processHygiene: "run tests with TMPDIR=${tmp} … never put temp state in the worktree". `${tmp}` is
  `/tmp/sp-<hash>/<id>`, outside the worktree.
- Evidence: text only.
- Rewrite writeFence as its hazard: "Don't write in the integration worktree or the user's checkout:
  a stray file there makes later merges refuse. Your writes go in the task worktree, the task temp
  root and [REPORT_FILE]."

**B4. "Follow it exactly" wraps every ordinary-subagent dispatch.** coordinator-subagents.md:16 and
scripts/dispatch-text.mjs:29 (G).
- Text: spawn each child with "Read <path> and follow it exactly."
- Every default in every dispatched prompt becomes literal, which is the eval's failure mode. The
  Workflow path's assembler dispatch already says just "follow it".
- Rewrite: "Read <path> and do the task it describes."

**B5. Scout scope rules drop findings the goal needs.** super-roast/scout-prompts-pr.md:44 and
scout-prompts-design.md:30 (G).
- PR text: "A finding is out of scope, and must not be reported, if its evidence cites a file the
  diff does not touch and does not call/get called by".
- Design text: "a finding whose evidence cites any file other than the named spec is out of scope:
  drop it".
- A PR scout therefore cannot report that the change violates its stated spec, because the spec file
  is untouched, and that is the class the Blocking severity floor exists for. A design scout drops
  contradictions between the spec and the code.
- Rewrite: name the hazard ("don't review a different branch or neighbouring spec"), and let
  evidence cite any file that shows the defect in the artifact under review.

**B6. Triage sends judgment calls to ESCALATE.** coordinator-workflow.md:1430 (G): RESOLVE "Use only
when the answer is genuinely derivable from the existing plan/beads".
- This sends calls an engineer could reasonably make to ESCALATE, which quarantines the task.
- The companion line, triage-prompt.md:75, "An unavailable environment is never a reason to escalate"
  (added in 551fbe27), needs the route change in A4, not just softer wording.
- Rewrite: "RESOLVE when the plan, beads, code or a sound default settles it; ESCALATE what only the
  user can decide or supply."

**B7. Unattended coverage review can delete a needed interface task.**
super-design/coverage-reviewer-prompt.md:68 (G, added in 551fbe27).
- A `Seam contract:` or new-interface task "serves a goal outcome only when its description carries a
  `class:` … and an `obligation:` line …; otherwise it is an ORPHAN, whatever its title".
- Non-interactive runs apply ORPHAN fixes, deletion included.
- Rewrite: report ORPHAN only when no requirement needs the task. When one does and the lines are
  missing, propose adding them.

**B8. Seam admission at design time is a strict gate.** super-design/SKILL.md:266, repeated at :295,
:605 and amend-prompt.md:77 (G).
- Text: "A new seam is admitted, never assumed … adds one only when it falls in one of three classes."
- This is the design-time twin of the needed-seam rule that 551fbe27 loosened for implementers. The
  eval's S1 case was a missing seam (kxp.7).
- Rewrite: say when a seam is warranted and what to record about it.

**B9. super-auto's finish-phase cleanup is a fail-closed procedure with case law.**
- Where: super-auto/SKILL.md:185-244 (G, with D at 202, 215, 225 and 243), restated at
  run-state.md:579-601 and report-prompt.md:78-93 (D).
- About 60 lines, appearing three times, distrust helper exit codes ("an exit-zero empty output from
  a wrapper … supplies no such proof") and re-verify results the helper already confirmed. This is
  the policing that N3 rules out.
- Keep the K-side hazard: never delete a worktree, temp root or parent that holds unmerged work or a
  live run process; when the helper can't confirm, keep it and report the path and reason; never
  broaden kill roots.

**B10. The finding-continuity rule is restated about a dozen times.**
- Where: super-auto/SKILL.md:268, 273, 444 and 468; run-state.md:447, 459, 477 and 494; resume.md:43
  and 61; report-prompt.md:30 and 35 (D, except one).
- The `scope-dispositions` projection already enforces it.
- Keep one goal-level statement in run-state.md §Finding continuity. This is the largest context
  saving in the audit.

**B11. The implementer's limits on testing.** implementer-prompt.md (G):
- :90: "Do not run the whole suite".
- :133: "If the test setup itself is slow, report it under 'Concerns' instead of fixing it in this
  task".
- :134-136 script one method (`git worktree add --detach`) for proving a failure is pre-existing.
  Under N4 that command is an example. The hazard to name is that unproven "pre-existing" claims hide
  regressions.

**B12. Scouts given patch data skip repository reads.** super-roast/scripts/assemble-args.mjs:256 (G
and N2).
- Text: "obtain captured base/head commit identities before opening repository source or running a
  reproduction".
- A scout has no way to obtain those identities. The FINDINGS schema also has no field for "couldn't
  read the source", so an empty array reads as clean.
- Rewrite: "Repository source may not match the patch; say which you read." Give scouts a coverage
  note field.

**B13. The roast reporter is told to copy lines the engine owns.** super-roast/reporter-prompt.md:233-247
and super-roast/SKILL.md:354 (D/N1).
- The engine overwrites `coverage:`, `seat-agreement:` and `independence:`, and it strips
  `[converged]` under every disqualifying condition.
- `enforce()` keeps a differing reporter `coverage:` line as `reporter coverage:`
  (super-roast-workflow.md ~778, ~850), and that line is the reporter's channel for source limits.
- Deleting the copy instructions therefore needs a replacement: "report source limits as a
  `reporter coverage:` line".

**B14. super-auto agent checks forbid the tooling a check needs.** super-auto/SKILL.md:293.
- G: "Run it only when an existing command or test already performs it … Never build a new harness,
  runner, oracle …".
- D: "never repeat a run or prepare a new variant to turn its failure into a pass", which is
  anti-weakening policing.

Lower impact, same pattern:
- coordinator.js:2918, "never loosen a test to make the resolution pass". 551fbe27 loosened that
  prompt only in part.
- coordinator.js:2544, "never needed here" in the permission rule. Keep its K-side half.
- coordinator-card.md:13 ("never stop a slow task") contradicts super-code/SKILL.md:50 ("relaunch a
  hung Workflow").
- coordinator-workflow.md:998 still says a test change is justified "in the brief", but
  `testChangesBlock` now also accepts the report or the merge notes.
- scout-prompts-pr.md:67 bans the severity words even when the scout is quoting them.
- graph-pass-prompt.md:56 contradicts line 68 of the same prompt (reader report).

## Implementation options

**Option A: format and route defects, plus the high-impact rules.**
- Scope: A1-A7 and B1-B8.
- Size: about 20 edits in 16 files, roughly 100-150 changed lines.
  - A1 and A7 are one-line prompt fixes.
  - A2 and A3 are engine changes: a fallback Prior findings section, and a `ledger-line` render
    command.
  - A4-A6 change routes in coordinator.js, step-back-check and super-auto's run.md and report.
- Engine work: A2-A4 add or change template literals, so the replay harness's template-literal
  baseline and possibly the dryRun dispatch counts (48/19/23) move with them. Update them in the same
  change. B1-B8 stay inside existing text.
- Verification:
  - A1: an `amend-check` test with an unlanded key.
  - A2: a replay of a failed reporter round followed by a converging one.
  - A4 and A6: replay cases.
  - B1-B3 and B6: replays from the super-plan-4wr local pack (S2 implementer, S3 merge, plus a
    merge-check fix case). The 4wr report lists those as its open follow-ups.
- Ship as three changes: A1 and A7 (prompt fixes, can land today); A2-A6 (engine and routes); B1-B8
  (guidance rewrite).

**Option B: full sweep.**
- Scope: Option A, plus all remaining G and D rows (265 G, 87 D) and the 38 + 22 format and route
  findings.
- Size: about 700-1,000 changed lines across 31 files and several scripts. Most of the line count is
  super-auto deletions (the finish phase, the continuity restatements and the run-state disclaimers),
  super-design's seam and Red Flags text, and super-roast's report-format consolidation.
- Split by skill (four changes). Each runs that skill's tests, and super-code and super-roast also
  need dryRun counts.
- Roughly four times the review effort of A. It touches heavily tuned, incident-driven text, so each
  skill needs a replay or an eval before it lands, not text review alone. B includes A. Doing A first
  and measuring it shows whether B is worth it.

## Spot-check

A fresh reader classified 10 first-pass rows blind, given the file, the line and the quote but not
the audit's class. The rows were drawn at random, stratified by class: 3 K-contract, 3 G, 2 D, 1
K-user and 1 K-side.

| # | Rule | Audit | Spot-check | Agree |
|---|---|---|---|---|
| 1 | super-design/SKILL.md:591, the baseline is the human's declared scope | K-user | K-user | yes |
| 2 | coordinator-workflow.md:1037, task ordinals are not renumbered | K-contract | K-contract (checked in coordinator.js) | yes |
| 3 | super-design/SKILL.md:837, the amend facade never writes `redesignCycles-*` | K-contract | D (no script parses the field) | no |
| 4 | dispatch-text.mjs:78, `--invocation-id` matches the Launch record | K-contract | K-contract (checked in dispatch-text.mjs) | yes |
| 5 | super-design/SKILL.md:324, a decomposition default | G | G | yes |
| 6 | coordinator.js:2783, the merge-check fix review's "no loosened assertion" | G | NA (it is the review's done criterion) | no |
| 7 | coordinator.js:2544, no pattern kills | K-side | K-side | yes |
| 8 | super-roast/SKILL.md:97, the scratch `git worktree add --detach` recipe | G | G (the next sentence is K-side) | yes |
| 9 | super-auto/run-state.md:244, null promotion only through the recovery marker | D | K-contract (append-only record grammar) | no |
| 10 | super-design/SKILL.md:424, record "unchanged" explicitly | D | G, borderline D | partly |

Six of ten agree outright, and one more agrees in part. The disagreements fall on one boundary: D
against K-contract, for text that restates a state or record rule.
- #9: the spot-check reads the run-state sentence as the record grammar itself, not as policing.
- #3: the audit kept a single-writer rule that the spot-check would delete.
- #6: only the label differs (G against NA). Both readers take the text the same way, as the review
  forbidding a justified assertion change, so B2 stands either way.

Consequence: the D count for super-auto's run-state and resume text (23 rows) is the least certain
number in this audit. Option B should re-judge those rows against the helper scripts before it
deletes anything. Option A does not depend on them.

## Follow-ups not done

- A1 (and A7's dead `JQ_UNAVAILABLE` text) are plain defects. They deserve their own bug bead,
  whichever option is chosen.
- The 11 super-design Red Flags rows that duplicate K-contract rules elsewhere (see §Method, Limits):
  delete them or keep them as tuned emphasis.
- MAINTENANCE.md files were not audited. They are maintainer docs, not agent prompts.
