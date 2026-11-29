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

## Step-back: design-first method (2026-11-28)

Bead `super-plan-yzu`, the human partner's call after a blind trial of the per-rule method
below on thirteen landed fixes. That trial found its fixes narrower than the owner's (coded
narrower than the landed fix in 10 of 18 ratings against 4 for a plain "how should this be
fixed?") and its main change left to the owner in 7 to 11 of 18. A design-first prompt was the
closest of four where the owner went on to redesign and the furthest where the owner fixed
locally, and it loosened about four times as many rules the owner kept. A forced round is the
case where local fixes have already failed, so the method goes there and nowhere else.
- **What changed.** The traced-defect section starts from `target:`, the design in which the
  finding could not occur. The rules are what stands between the current design and it. A rule
  is kept on evidence of who relies on it and what would break; reliance alone is the cost of
  a change. The fix is the largest step toward the target that closes the traced findings; a
  local fix names the kept rule that blocks every larger step. "Change the one fewer things
  rely on" and "keep is a normal verdict" are gone.
- **Grammar.** One new required line, `target:`, ahead of `chain:`. Everything else in the
  rules list and the judge record is as it was, so the callers and the judge route are
  unchanged.
- **Known lean.** This method recommends more than a local fix needs. The record check, the
  `scope:` park and the judge's `dissolves:` check are what stand against that; rounds without
  a mechanical trigger keep `local` as a normal answer.

## Step-back: traced defect, rules list, judge seat (2026-11-28)

Bead `super-plan-cx0`, all five changes the human partner chose. Eval:
`tests/super-design/step-back-eval/`.
- **Traced defect.** On a forced round (the ledger names a mechanical trigger), and for any
  redesign, the step-back traces the finding or cluster behind the trigger to the design rules
  it passes through. It gives each rule a keep, narrow or replace verdict on collected
  evidence, including how the code or spec handles the same situation elsewhere. This replaces
  the old "local is the right answer when…" default, so a no-redesign call is argued rule by
  rule, the same as a redesign.
- **Hidden fixes.** `scripts/step-back-reports` writes report copies without `fix-shape hint:`
  lines for the step-back. The judge reads the originals and fills `differs:`. The bead asked
  for the hints to be shown to the step-back after its verdicts. A second turn to the same
  agent was declined: one task per agent, and harness portability. The coordinator accepted
  the deviation.
- **Rules list.** `step-back-check --check-rules` validates `traced:`, `chain:`, `rules:`,
  `changes-rule:` and `fix:`. `--rules` prints that grammar and the judge record's, and both
  prompts paste it. Each rule has one field per line, because a field split on ` | <field>:`
  shifts when a rule's own text holds the separator. The field names are shared with
  superpowers-wf's typed JSON, kebab-case here and snake_case there.
- **Judge seat.** `judge-prompt.md` checks that each verdict rests on found evidence, that the
  sibling search names where it looked, and that every "cannot happen" has a source, and checks
  each `dissolves:` key against the fix. A return on the `changes-rule:` rule or a `dissolves:`
  key becomes a `reject: judge:` line on the existing re-dispatch route. Other returns are parked.
  `cannot-check` is parked and the record is acted on. A record the judge returns twice (or whose
  re-dispatch then fails its grammar) is a judge-disputed record: acted on for its decision and
  clusters, with none of its `dissolves:` written and the judge's lines parked. It is never
  forced into a redesign: under a mechanical trigger a rejected `local` record becomes a forced
  redesign, and an evidence dispute is no reason for one. A step-back that cannot trace writes
  `traced: cannot-trace — <what>`, which is parked.
- **Model tier.** Both seats run on the top tier. super-auto's dispatch table defers model to
  the templates, so code mode keeps it.

**Why the judge stays, and why only some objections re-dispatch.** On Opus, outcomes did not
differ between templates (see the eval). In the eval, a return corrected a `dissolves:` key that
the old loop would have written to the overrides file while the finding was still open: a ledger
correctness error, not a wording one. The human partner chose the cheaper rule: a return on the
record's `changes-rule:` rule or on a `dissolves:` key sends the record back, and any other
objection is printed as `judge: parked — …` and parked, and the rest of the record is acted on.
While any objection is parked, the record writes none of its `dissolves:` keys (`dissolves:
withheld`): they stay open for the next roast, so a bad dissolve the judge saw but did not
return is not written. This keeps the correctness catch the human partner chose. Measured cost per forced round: about 2.2x the old step-back with no re-dispatch, and
about 2.9x expected. On the eval's da-4 record (an over-claimed dissolve), all three
cheaper-rule judge runs either sent the record back or parked an objection, so its keys would
not have been written in any of them.
