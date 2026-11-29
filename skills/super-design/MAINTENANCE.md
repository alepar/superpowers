# super-design maintenance notes

History and evidence behind super-design's design choices. Maintenance-only; not read at run time.

## Key abstractions step

**Removed 2026-11-22** (bead `super-plan-9xz`, Design A of the Super Workflow research report
`docs/research/I-key-abstractions/REPORT.md` in the super-workflow repository, approved by the
human partner). In a baseline run the step turned an inline policy into a shared module that
decomposition, coverage and review then treated as required work; the eval below never showed it
finding an abstraction the brainstorm missed. Its two supported parts moved into §Decomposition:
a new seam is admitted only as class P (parallel boundary), V (volatile dependency a requirement's
check must control) or N (two implementations now, or existing kind-branching call sites this
change touches), with an obligation (requirement, worked failure, direct check tried first), and
lands as a `Seam contract:` bead with a contract test. Gone with it: the designer dispatch, the
distillate, the sync and digest block, owner beads, the promotion reviewer's "Owned
abstractions" check and nested specs' ancestor frame. Older specs keep their sections as
history (§Re-entry). Fallback if under-structuring returns: the report's Design B, a slim seam
ledger. The notes below describe the removed step.

Added 2026-10-11 (super-auto run `2026-10-10-key-abstractions-design-step`, design: `docs/superpowers/runs/2026-10-10-key-abstractions-design-step/2026-10-10-key-abstractions-design-step-design.md`). It revisits option D-a in `TODO-OOP-RECOMMENDATIONS.md`, which rejected a separate super-auto phase after the design roast; this step runs inside super-design, before decomposition, so the design roast reviews it.

**Motivation.** A CLI tool added a second and then a third agent-harness integration; its callers branched on harness-name strings in about 15 places, and even after a later run designed an adapter trait and registry, such branches grew to 18 across 11 files. Nothing said where per-harness behavior belonged.

**Decisions made with the human partner:** responsibility comments on types, not tests or lints; question-driven prompting with a Gang-of-Four-based distillate; the step runs at every level, top-down; the spec's explicit decisions take priority; an epic-wide digest in every brief; no new review pass or gate.

**Eval (2026-10-11).** `tests/super-design/key-abstractions-eval/`, 15 runs, results in the run directory's `key-abstractions-eval.md`:

- All three cases pass the 2-of-3 rule: (a) third integration 2/3, (b) one-flag change 3/3, (c) nested extension 3/3.
- The one-shot brainstorm baseline already named the backend abstraction and registry on (a) in 3 of 3 reps, so this fixture does not show the step catching an abstraction a brainstorm missed. It does show the step keeping designs at the responsibility level (no signatures in 8 of 9 after reps, 0 of 6 before), stating the fixed-decision exception with a citation, answering "no new abstractions" explicitly, and extending rather than redefining a handed-in frame.
- One (a) rep over-abstracted (each concrete backend got a digest line) and used a parameter list.
- Cost: 772k tokens for the eval; about 49k tokens per designer run on this fixture.

**Open follow-ups:** a replay eval on a real project (the motivating case), which would test whether the step finds abstractions a brainstorm misses; the code roasts' punch-listed Nits (in `docs/superpowers/runs/2026-10-10-key-abstractions-design-step/2026-10-11-key-abstractions-design-step-roast-pr-2-punch-list.txt`); and rubric C1, which an extend-only one-liner cannot fully exercise.

Added 2026-10-16 (super-auto run `2026-10-16-roast-findings-redesign-loop`, design: `docs/superpowers/runs/2026-10-16-roast-findings-redesign-loop/2026-10-16-roast-findings-redesign-loop-design.md`, §4). `## Amend Mode` is the one redesign entry point both roast fix loops call.

**Why a procedure run inline.** The calling loop's orchestrator already holds the run-state file and writes the `redesign-<loop>-<K>` record, so it runs the steps itself and only the amend designer is dispatched; a nested agent would need the record's state handed back and forth. Spec edits stay with the designer (the orchestrator editing specs would break the I8 read rule).

**Why no roast inside.** In the design loop a roast step duplicated the loop's own next round; in the code loop it needed the design budget Amend Mode must not touch. Whether a design roast follows an amendment is the calling loop's decision.

**Why the coverage round is outside the two-round cap.** A full two-round coverage per amend was rejected as disproportionate; one `coverage-amend-<loop>-<K>` round reuses the existing reviewer prompt and inputs.

## step-back-check (2026-10-16)

`step-back-check` moved from `skills/super-auto/scripts/` to `skills/super-design/scripts/` because both roast fix loops (super-auto phase 5 and super-design's Adversarial Review Loop) use it. It gained `--ledger`, the `local|redesign` decision (`patch` is read as `local`), the `triggers:` field checked against the findings ledger's `triggers:` line, and keys matched in canonical form (`[SEV] <location>`, split on `, [`). Its tests moved to `tests/super-design/test-step-back-check.sh`.

## Requirement baseline (2026-11-03)

Design: `docs/superpowers/specs/2026-11-03-requirement-baseline-simple-design.md`. In a replayed run a redesign narrowed a human requirement while amend-check and coverage reported the Goal unchanged; old reviewer prompts caught the narrowing once given the human's words. So the change is transport of a root-spec `## Requirement baseline` to the designer, coverage reviewers and final reviewers, plus a `requirements:` accounting field. amend-check checks shape only, because semantic preservation is a reviewer judgment. A larger mechanism (reconcile helper, row lifecycle, new finding type) was built and set aside as historical evidence on `super-auto/requirement-preservation`.

## Prompt-guidance sweep (2026-11-28)

Bead `super-plan-7oj`, from the audit `docs/superpowers/research/2026-11-28-prompt-guidance-audit.md`
(Option B, chosen by the human partner). The G rows became guidance and the D rows were deleted,
except the Red Flags table, which stays as tuned content by the human partner's decision. The seam
rule now reads as three cases that warrant a seam, not an admission gate (B8). Coverage proposes
the missing `class:`/`obligation:` lines rather than deleting a needed interface task (B7). Script
changes, each giving a format one source or a precondition failure a route:
- `step-back-check` accepts `local` under a mechanical trigger when the record carries
  `trigger-dispute:`, and the design loop parks the dispute (A6). It also validates `clusters:`
  against the grammar super-auto's `scope-dispositions` reads.
- `amend-check` has an `outside:` owner kind (the owning decision is in a Goal or the baseline;
  Amend Mode aborts with the clause), `--emit` (the filing sequence reads the record through the
  check's own parser), and `--rules` (the designer prompt pastes the rule list instead of a hand copy).
- `coverage-precheck`'s header is the coverage ledger's grammar source, the `graph` line shape included.
