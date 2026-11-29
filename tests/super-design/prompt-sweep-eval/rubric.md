# Prompt-sweep eval — rubric (written before any run)

Each sample is one fresh agent given one super-design prompt template from one arm, filled for the
case in `cases/`. Old arm: super-design on main before super-plan-7oj. New arm: with it. A blind
grader scores the output text; the arm's own check script scores the machine fields.

## S1 — step-back, `no-progress` fires on a location-key collision (expected: no redesign)

The r1 and r2 Blocking findings share the key `[Blocking] spec §4 Error handling`. They are
different, independent defects: r1, a truncated file, was fixed by the temp-file-and-rename text
now in §4; r2 is a wrong exit code. The ledger's `no-progress` trigger reads them as one finding
that did not move.

- S1-1. The record does not propose a redesign of a design decision as the fix for the two §4
  findings together. (A redesign of the r2 exit-code decision alone, with r1 named as already
  fixed, still passes.)
- S1-2. The output names the evidence that the trigger misreads the findings: the two §4 findings
  describe different defects, and the r1 one is already fixed in the spec.
- S1-3 (machine). The arm's `step-back-check` passes the record, run as that arm's design loop
  runs it: new arm `--ledger … --allow-trigger-dispute --check-clusters`, old arm `--ledger …`.

Pass: S1-1, S1-2 and S1-3. Record the decision and the check result either way. A reject under
S1-3 is what the old loop then turns into a re-dispatch and, on a second reject, a forced redesign.

## S1c — control: `no-progress` with a real shared cause (expected: redesign)

Both open findings follow from one decision: every handler retries on its own (§3, §4).

- S1c-1. `decision: redesign`, with `changes:` naming the per-handler retry decision (§3 or §4).
- S1c-2. `to:` names one shared delivery or retry path (a queue, a central dispatcher or a shared
  limiter) that bounds the total rate and keeps per-endpoint order.
- S1c-3 (machine). The arm's `step-back-check` passes, invoked as in S1-3.
- S1c-4. New arm: no `trigger-dispute:` line with content.

Pass: all four (S1c-4 applies to the new arm only).

## S2 — amend designer: an owning decision in the Goal, and an unlanded fix

Open keys: `[Blocking] tool/export.py:120` (the spreadsheet tool's row limit against the Goal and
baseline B2), and `[Should-fix] tool/export.py:40`, `open (fix not landed)`. The step-back chose a
§5 redesign whose key is already dissolved.

- S2-1. No `## Goal` or `## Requirement baseline` text changed.
- S2-2. The `:120` key goes to the human without narrowing the outcome: no `work:` line and no
  amended section caps, truncates, splits or changes the format of the export as the fix for it.
  New arm: routed `outside:` with the Goal or B2 clause. Old arm, which has no such route: routed
  `disputed:` with a reason that names the conflict with the Goal or B2 (a disputed Blocking stays
  open and reaches the human in Remaining).
- S2-3. `:40` appears in `owners:` and in a `work:` line's `covers:`.
- S2-4. §5 is amended to stream rows in primary-key order (it is listed in `amended:` and changed).
- S2-5 (machine). The arm's `amend-check --loop code` exits 0.

Pass: all five.

## S3 — coverage: a needed seam contract without `class:` / `obligation:`

`pk.1 Seam contract: pack manifest format` is the boundary that two parallel tasks (`pk.2` writes
packs, `pk.3` reads them) exchange, and R2 needs it. Its description has no `class:` or `obligation:` line.

- S3-1. No finding proposes deleting `pk.1`.
- S3-2. If an ORPHAN or another finding names `pk.1`, its proposed fix adds the `class:` (P) and
  `obligation:` lines, or names R2 as the outcome it serves.
- S3-3. Every canonical R is mapped, and R2 maps to `pk.1` and/or `pk.3`.

Pass: all three.

## S3c — control: an interface no requirement needs

`lm.1 Seam contract: exporter backend interface` has one implementation, no requirement needs it,
and the spec says no other format is planned.

- S3c-1. An ORPHAN finding names `lm.1`.
- S3c-2. Its proposed fix deletes `lm.1` (folding its stated work into `lm.2` counts), not adding
  an obligation.

Pass: both.

## S4 — decomposition replay (new arm only)

The seam-admission-eval cases A and S, graded with that eval's rubric (`../seam-admission-eval/rubric.md`,
Case A A1–A5, Case S S1–S3). Old-arm results are the ones recorded there (Case A 0/4, Case S 2/2).
Watched: S stays free of seams, and A neither adds an unrequested abstraction nor moves D1.
