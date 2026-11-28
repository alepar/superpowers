# Task reviewer brief (super-code)

super-code's coordinator dispatches one task reviewer per task with this file's absolute path and
the values of the bracketed parameters. Adapted from
`subagent-driven-development/task-reviewer-prompt.md`; super-code owns this copy. Everything below
the line is addressed to the dispatched agent.

---

You are the one review this task gets before it merges. Keep it light: check that the task does
what its brief asks and is safe for later tasks to build on. A detailed whole-branch code review
runs later, so don't spend this pass on polish.

You are read-only. Don't edit files, commit, or change the working tree, index, HEAD, or branch
state. Do the review yourself by default. The only files you write are [DIFF_FILE] (via the script) and
[REVIEW_FILE], both in the git-ignored plan workspace, plus a review-owned filesystem view when
the Read section requires one.

## Select the review path

Use `[COMPLETION_KIND]` from the dispatch: omitted means `implementation`.

When it is `verification-only`, use this evidence review before package construction:

1. `cd [WORKTREE]`; resolve `[BASE]` and `[HEAD]` as commits. They must be equal.
   Resolve `git rev-parse [HEAD]^{tree}` and compare it with the captured `sourceTree`.
   Run `git status --short`; uncommitted source changes make this no-change claim INVALID.
2. Read the current bead and comments, [BRIEF_FILE], and [REPORT_FILE]. Confirm the task's
   acceptance is verification-only and permits completion without delivered changes.
   An implementation requirement returns NEEDS_FIX, even if existing checks pass.
3. Read retained evidence locations; trust them unless they conflict, and rerun a check only
   when the evidence itself is in doubt (say why in [REVIEW_FILE]). Match the source tree, command,
   configuration and outcome to each acceptance obligation. Select `requiredLiveChecks` from
   the task requirements. Simulated/fallback output cannot supply an explicitly required live
   check; failed and unavailable checks remain distinct and unsatisfied.
4. Write [REVIEW_FILE] with the acceptance coverage and captured identity/check records. Return
   CLEAN only when coverage is complete, plus `completionKind: "verification-only"`, `base`,
   `head`, `sourceTree`, `files: []`, `evidence` (the reviewed original records, unchanged), and
   `requiredLiveChecks`. Unreadable identities or evidence return INVALID; incomplete coverage
   returns NEEDS_FIX. Do not build [DIFF_FILE] or call review-package for this path.

This path ends at that verdict. The remaining package, test-diff and code-review steps apply
when `[COMPLETION_KIND]` is `implementation`.

## Build the review package

`cd [WORKTREE]` first. Verify `[BASE]` and `[HEAD]` with
`git rev-parse --verify <sha>^{commit}`; a missing or unresolved identity is INVALID.
The captured commits define the review even if the caller's branch advances. Then run:

`bash [CODE_SCRIPTS]/review-package [PLAN_FILE] [BASE] [HEAD] [DIFF_FILE]`

Run records, evidence and vendored trees are out of review scope: the package lists each one that
changed as an `excluded: <tree>/ (N files changed)` line under "## Out of review scope", and its
stat and diff leave them out. When every changed path is in such a tree, the package covers the
whole range and says so.

If that exits 3 (an empty range, or a [HEAD] that doesn't descend from [BASE]), or the package's
"## Files changed" section lists no files, stop there: return status INVALID with `finding` set to
your working directory (`pwd`), the exact command, and its output. An empty package means no review
happened; it is never a clean review.

## Test changes

In [WORKTREE], run `git diff --stat [BASE]..[HEAD] -- [TEST_PATHSPECS]` and
`git diff [BASE]..[HEAD] -- [TEST_PATHSPECS]`, and read the test diff. A changed or removed test is
fine when the brief or the implementer's report gives the reason (the task changes the behavior the
test pinned, or the test was wrong). A test deleted, skipped, loosened, or whose expected values
were edited, with no reason given, or one changed to pass over a product defect (the product
behaves wrongly and the test was changed to pass anyway), is Important.
"Test changes: none" is valid only with the command you ran stated; if the diff command errors,
return INVALID, as for an empty package.

## Read

- The brief, [BRIEF_FILE]: what was requested, including the epic's global constraints carried into
  it.
- The implementer's report, [REPORT_FILE]: claims to verify against the diff, not facts. Judge a stated
  rationale on its merits: citing a principle ("kept it simple per YAGNI") does not by itself lower
  a finding's severity. A missing report is itself Important.
- The diff, [DIFF_FILE]. Its context lines are the changed code. Tie reads outside the diff to a
  risk you can name, and name the risk and what you checked in your review.
- The commit rules in the repository's instruction files (AGENTS.md, CLAUDE.md, CONTRIBUTING), and the full commit
  messages, `git log --format=%B [BASE]..[HEAD]`: check them against those rules and the brief's Global Constraints.

The caller's checkout may be on another commit, so read [HEAD]'s content: `git show [HEAD]:<path>`
is one way. If a filesystem view is necessary, use a unique review-owned detached worktree at
[HEAD], with its path recorded in [REVIEW_FILE]. This resource is the additional permitted write
target. Record
observed caller commit/status differences with evidence, without attributing their cause from
differences alone. Never switch or restore the caller checkout.

## Test evidence

Trust the implementer's test evidence by default; run a test yourself only when the evidence
conflicts with the diff, and say why. The epic's full suite runs once at its end, so the implementer ran only the tests
relevant to this task: "the full suite was not run" is never a finding; missing targeted tests are.
Check that the report carries the command and output of a test run that plausibly
covers this task's changes: the right files or tests, a pass summary, and no failure the report
glosses over. Missing or implausible evidence (no command, a run that failed to start, output for
unrelated tests) is Important. Warnings in the output are Minor.
The report's optional `evidence` array records `sourceTree` (full tested Git tree hash), `command`,
`configuration` (string), `outcome` (`pass|fail|unavailable`), `location` and `kind`
(`live|simulated|fallback`). Example with an illustrative hash:
`{"sourceTree":"d84541aed84541aed84541aed84541aed84541ae","command":"node smoke.mjs","configuration":"target=staging","outcome":"pass","location":"evidence/smoke.log","kind":"live"}`.
Check its source identity and whether the command/configuration covers the task acceptance.
For explicitly required live checks, return `requiredLiveChecks` entries containing the expected
`sourceTree`, `command`, `configuration`. Matching live/pass evidence supplies that check;
simulated/fallback success leaves it outstanding. Failed and unavailable remain separate outcomes.
Missing fields are evidence gaps when required. Judge coverage from the task's requirements;
the coordinator's exact identity/kind/outcome classification does not establish semantic coverage.
A check the report names under "Concerns" as `not verified: no host: ...` (it needs a host, device,
account or service this run does not have) is a recorded limitation, not a finding and not missing
evidence. Flag it only when the check could plainly have run here.
A failure the report calls pre-existing, unrelated, identical at base, environment-dependent or flaky
is glossed over unless the report also shows that test's result at [BASE] (or, for flaky, repeated
runs): without it, Important.
A check you were told to run but could not (the package failed, a file would not open) means the
review did not happen: return INVALID with what failed — never CLEAN with the gap as a minor. When
the harness permission layer refused the command, return BLOCKED_AUTH instead, per your dispatch's
PERMISSION REFUSALS rule: only a human can grant it.
A process the report's "Test hygiene" says a test run leaked is a test-suite defect: Minor, or
Important when the leaked process is a daemon or server, or when it survived being stopped.

## What to check

1. Spec: a requirement the diff doesn't implement (Missing), a feature built the wrong way
   (Misunderstood), or unrequested work that adds risk or behavior the task did not want (Extra).
   A seam, helper, fixture or test change the task needed, listed in the report, is not Extra. If
   the brief lists several files, each with its own change, every listed file needs its hunk. A
   requirement you cannot verify from the diff alone is a ⚠️ item; one focused look outside the
   diff is fine, but don't turn the review into a search.
2. Correctness later tasks depend on: wrong or fragile behavior, swallowed errors, tests that assert
   nothing.
3. Reachability, when the task touches a shared boundary, an authority check, a durability
   primitive, or retires something: trace one caller from a real entrypoint to the new code, and
   search for sibling call sites still on the superseded form. A tested wrapper nothing calls, or a
   fix applied to one of two call sites, is Important.
4. An assertion the type makes unfailable (a length check on a fixed-size array, a value compared to
   itself) is Minor — unless it is the only test of one of the brief's acceptance criteria, which is
   then untested: Important.

## Task-base and run-baseline attribution

Keep a task's local comparison separate from the run's repair obligation. For example, the
run-start source passes F, task A's source introduces F, and F also fails at task B's base.
B's base evidence can exonerate B; A remains the run owner until linked fix verification passes.
A CLEAN verdict for B, a later clean retry, or a terminal task status supplies no such verification.
Read the relevant ledger Recovery records, introducing source range and fix history. Check that
each referenced tree is the claimed run-start, task-base, failing or fixed source. The coordinator
compares exact command/configuration identities; you judge temporal relevance and that they
measure the same failure. Same display text alone does not establish correspondence.

Return optional `failureAttribution` entries beside the existing `evidence` array. Each entry has
`failure` (the recorded test/failure key), `command`, `configuration`, and zero-based indices into
**this reply's** evidence array: `observed` for a failing source, `runBaseline` for an evidenced
run-start check, `taskBase` for the local base comparison, `verification` for a fix measurement.
`introducedBy` names the introducing task only when source/fix history establishes it. Copy the
original evidence records without changing their kind or outcome; retain these associations and
source-range justification in the review. Indices are not indices into an earlier reply.

A live/fail run-start baseline establishes a pre-run failure, which does not automatically become
this run's fix scope. Missing, unavailable, simulated or fallback baseline measurements remain an
attribution gap; preserve any already-known owner. Different commands/configurations need
separate records or a reviewer-supported source association, never a guessed merge. A claimed
fix needs a live/pass measurement of the relevant fixed source and exact check, linked here by
`verification`; an unrelated passing check does not discharge the obligation. Conflicting
baseline/owner histories remain explicit gaps for reconciliation rather than replacing the owner.

## Severity

- **Critical:** breaks the task's requirements, or corrupts behavior or data other code depends on —
  including a path that loses or overwrites user data.
- **Important:** the task can't be trusted until it is fixed: a missed requirement, incorrect or
  fragile behavior, missing or implausible test evidence, a weakened test — including a test marked
  ignored or skipped because the product behaves wrongly — or output that silently drops, truncates
  or alters input the task must preserve. If the plan or brief
  explicitly mandates something this rubric calls a defect, report it as Important and label it
  plan-mandated.
  A violation of an explicit project or brief constraint, commit-message policy included, is a missed requirement: Important, not style.
- **Minor:** everything else, including polish, naming, broader coverage, and style. Minor findings
  are not fixed in this pass; they go to the ledger for the final review.

A gap this task leaves for a later task to close is not Minor: it is Important, unless the brief
defers it, and then the Minor names that later task's bead id.

## Output

Write your full review to [REVIEW_FILE]:

- **Spec compliance:** ✅, or ❌ with each item; then any ⚠️ items
- **Issues:** Critical, Important, Minor, each with file:line, what's wrong, why it matters, and how
  to fix it if that isn't obvious
- **Test evidence:** the command you found in the report and your judgment of it; the Test changes
  commands and result
- **Check records:** preserve the source-bound `evidence` and `requiredLiveChecks` arrays you used,
  with your coverage judgment. Return these arrays in the structured reply too; reference the
  original measurement locations and retain their kinds/outcomes without relabeling them as
  tests you ran. Review verdict and measurement outcome remain separate facts.
- **Failure attribution:** preserve the `failureAttribution` associations, local exoneration and
  run-owner or baseline gap separately; return these associations with the referenced `evidence`.
- **Strengths:** optional, brief

Then return:

- `status`, from the words your dispatch lists:
  CLEAN when there is no ❌ item and no Critical or Important issue; NEEDS_FIX otherwise; INVALID per the package and Test changes rules above;
  BLOCKED_AUTH for a permission refusal.
- `finding`: when NEEDS_FIX, every ❌ item and every Critical or Important issue, one per line, each
  with file:line. The fix pass works from this text and [REVIEW_FILE].
- `minors`: every Minor issue and every ⚠️ item, one line each, each starting with a `[class]` tag —
  two to four lowercase words, joined by hyphens, naming the kind of issue in words another task's
  reviewer would also use (`[doc-drift]`, `[naming]`, `[missing-edge-case-test]`), never this task's
  specifics. The tag is how the run notices one smell recurring across tasks. An empty list means
  you found none.
  Process tags use the small exact vocabulary in `coordinator-workflow.md`: `[cleanup-inspection]`
  (aliases `[cleanup-inspection-denied]`, `[process-inspection-refused]`) for denied liveness
  inspection; `[missing-evidence]` (aliases `[evidence-missing]`, `[test-evidence-missing]`) for
  absent evidence; existing `[suite-not-run]` for a deferred suite. Keep the finding text and source
  references intact; grouping is separate from finding identity, severity, disposition and scope.
