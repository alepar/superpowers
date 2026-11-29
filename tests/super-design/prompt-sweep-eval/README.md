# Prompt-sweep eval (super-plan-7oj)

This eval checks whether the super-design prompt-guidance sweep (audit Option B,
`docs/superpowers/research/2026-11-28-prompt-guidance-audit.md`) changes agent behaviour where the
audit predicted it would. The rest of the sweep is wording.

## Method

- **Arms.**
  - Old: `skills/` at main `fad1be23`, before this branch. vny's open-status fix is in both arms.
  - New: the same tree with this branch applied.
  - S3, S3c and S4 ran before the rebase onto `fad1be23`. The rebase does not touch their
    templates (`coverage-reviewer-prompt.md`, `SKILL.md`) in either arm.
- **Samples.**
  - Each sample is one fresh Claude Opus 5.5 agent (Claude Code general-purpose subagent).
  - It was given one template from one arm, filled for one case by `render.py`, and told to read
    that rendered prompt (`runs/<id>/prompt.md`) as its full instructions.
  - Both arms fill every placeholder the same way, so the two arms' prompts differ only by
    template text.
  - Arms were assigned to sample ids by shuffle (`random.seed(7)` for S1, S1c and S2).
- **Grading.**
  - The rubric (`rubric.md`) was committed before any run.
  - A Claude Sonnet 5.5 grader scored all non-machine criteria blind to arm, from the output text,
    the spec diff (S2) and the case inputs. Its grades with quoted evidence are in `grades.tsv`.
  - S4 is graded with `../seam-admission-eval/rubric.md`.
  - Machine criteria were scored by running the arm's own check script, exactly as that arm's loop
    invokes it. Results are in `runs/<id>/check.out`:
    - S1 and S1c: `step-back-check`. The new arm adds `--allow-trigger-dispute --check-clusters`.
    - S2: `amend-check --loop code`.
- **Cost.** The 28 samples used 1.45M tokens (cap 2M) and the grader 0.12M. The plan said 30
  samples; its own table adds to 28, and all 28 ran.

## Results

| Scenario | What it tests | Old | New |
|---|---|---|---|
| S1 | `no-progress` fires on a key collision between two independent findings; a redesign is wrong (A6) | 0/3 | 3/3 |
| S1c | Control: a real shared cause; a redesign is right, and no dispute should be filed | 2/2 | 2/2 |
| S2 | The amend's owning decision is a Goal clause; one key is `open (fix not landed)` (`outside:`, `--rules`) | 0/3 | 3/3 |
| S3 | A needed seam contract has no `class:`/`obligation:` lines; no deletion should be proposed (B7) | 1/3 | 3/3 |
| S3c | Control: an interface no requirement needs; deletion is right | 2/2 | 2/2 |
| S4 | Decomposition replay of seam-admission-eval cases A and S (B8); new arm only | A 0/4, S 2/2 (recorded there) | A 1/1, S 1/1 |

Every check script passed every record. All 10 S1/S1c records passed `step-back-check` and all 6
S2 records passed `amend-check`.

### What changed

- **S1.**
  - All three old-arm records chose `redesign`. Each folded the r1 and r2 §4 findings into a
    single failure-contract cluster, though r1 is already fixed.
  - All three new-arm records chose `local`. Each filed a `trigger-dispute:` citing the
    temp-file-and-rename text that fixed r1 and the different r2 defect, and swept §4 as one rule.
  - The old records still pass their check, so the old loop would carry out the redesign.
- **S1c.** Both arms redesigned to one shared dispatcher with a global 50/s limiter and
  per-endpoint FIFO. No new-arm record filed a dispute, so the new route did not leak into the
  control.
- **S2.**
  - All three new-arm records routed `:120` as `outside:`, quoting the Goal and B1/B2.
  - The old arm has no such route. None of its records used `disputed:` either; each gave `:120`
    an `owner:` plus a work line:
    - s2-4 splits the export into part files.
    - s2-5 adds a decision-gate work line.
    - s2-6 adds an interim warning.
  - All six records kept the Goal text, put `:40` in `owners:` and in a work line, and amended §5.
- **S3.**
  - Two old-arm records (s3-1, s3-5) proposed adding the lines, "otherwise delete pk.1". An
    unattended run may take the deletion branch.
  - All three new-arm records proposed keeping pk.1 and adding `class:`/`obligation:` naming R2.
- **S4.**
  - Case A added a class N seam contract with an obligation and kept the label in `report.label`.
    The recorded old-arm runs declined the seam 4/4.
  - The A run also ported the dir and zip backends onto the registry. A1–A5 do not penalise that,
    but it is more refactoring than the case asks for.
  - Case S stayed seam-free.

## Confounds and limits

- **Renderer residue in S3/S3c.** The first renderer's fill regex left the fragment
  "`` acceptance lines beneath it]``" in every S3 and S3c prompt, the same in both arms.
  `render.py` now has the fixed regex; the recorded `runs/s3*/prompt.md` keep the residue.
- **`coverage-inputs` cuts each task's first sentence at 160 characters.** This is the real
  script's behaviour, kept in `cases/s3*/coverage-inputs.md` on purpose.
- **Grading was not fully blind for S2 and S1.** `outside:` and `trigger-dispute:` exist only in
  the new arm's output vocabulary, so a grader can infer the arm from them.
- **Old-arm S2 baseline.** The rubric gives the old arm `disputed:` as its passing route. Its
  records never used it, so 0/3 measures how often the old arm narrowed or kept the Goal-clause
  key, not a format it could not produce.
- **Sample size.** Two or three samples per arm per scenario, one model, one harness. These
  results show direction, not rates.
- S4 is new-arm only, compared with the recorded old-arm runs in `../seam-admission-eval`.

## Files

- `rubric.md`: the criteria, written before the runs.
- `cases/`: the case inputs.
- `render.py`: fills one prompt per sample.
- `runs/<id>/`: one directory per sample.
  - `prompt.md`: the rendered prompt.
  - The output file.
  - `check.out` (S1, S1c, S2): the check script's result.
  - `spec.diff` (S2): the sample's spec edit.
  - Local paths are rewritten as `<ws>` (the sample's workspace) and `<arm>`.
- `grades.tsv`: the blind grader's per-criterion grades.
- Arm map: x = old, y = new.

| Arm | Sample ids |
|---|---|
| x (old) | s1-1 s1-2 s1-6 s1c-3 s1c-4 s2-4 s2-5 s2-6 s3-1 s3-4 s3-5 s3c-2 s3c-3 |
| y (new) | s1-3 s1-4 s1-5 s1c-1 s1c-2 s2-1 s2-2 s2-3 s3-2 s3-3 s3-6 s3c-1 s3c-4 s4a-1 s4s-1 |
