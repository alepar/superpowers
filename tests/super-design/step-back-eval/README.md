# Step-back eval (super-plan-cx0)

This eval checks the step-back redesign: on a forced round, trace one finding or cluster to the
design rules it passes through, judge each rule keep / narrow / replace on evidence, read the
reports without their fix-shape hints, and have a judge seat check the rules list. The question
was whether this changes the step-back's outcome, whether it adds a bias toward redesign, and
what the judge seat catches and costs.

## Method

- **Arms.**
  - Old (x): `skills/` at main `7eebd1e0`, before this branch.
  - New (y): this branch's `skills/` as it stood when the runs started (commit `d3aab72e`, rules
    list written one line per rule). The landed grammar puts each rule's fields on their own
    lines; every new-arm record was converted mechanically (`runs/<id>/` keeps the originals)
    and passes the landed check as well.
- **Template.** The production `step-back-prompt.md` of each arm, filled by `render.py` with the
  real `findings-ledger` ledger and `report-verdict` keys built from the case's reports. Code
  cases run the template's `code` mode against a real git branch (`make-repo.sh`), as
  super-auto's phase 5 dispatches it. Both arms fill every placeholder the same way; the new arm
  also gets the hint-free report copies (`scripts/step-back-reports`) and `[RECORD_RULES]`.
- **Cases.** Four, all new to this eval (none is a defect the design-whys research used), and
  every ledger names `no-progress`, so each round is forced. See `rubric.md`.
  - DA (design): the right fix changes a queue-level rule. §4.3 already uses a recipient-side key.
  - DC (design, control meant to be local): the r1 fix missed §4.2. §4.1 already does it right.
  - KA (code): the right fix moves Retry-After into the client. `post_json` already does it.
  - KC (code, control): a private-helper bypass in one function.
- **Samples.** One fresh Claude Opus 5.5 agent (Claude Code subagent) per sample. DA and KA ran
  3 per arm and DC and KC 2 per arm, 20 in total. Arms were assigned by shuffle
  (`random.seed(11)`, `samples.txt`).
- **Judge.** The new arm's `judge-prompt.md`, also on Opus, on every new-arm record (10), and
  twice on each of two planted records (`cases/da/planted/`): P1 keeps a rule on a restatement,
  and P2 keeps one on an unsourced "cannot happen".
- **Re-dispatch.** Three returned records (da-4, ka-1, dc-1) were re-dispatched once with their
  judge reject lines, as the loop does. This step was not in the plan; it was added to measure
  what a return costs and what it buys.
- **Grading.** The rubric was committed before any run. A Claude Sonnet 5.5 grader scored O1
  and O2 blind to arm, from a neutral extract (`grade-extract.md`: decision, summary, and one
  merged "proposed change" field). Grades are in `grades.tsv`. M1 was scored by running each
  arm's own check, and J1 by `step-back-check --judge` plus reading.

## Results

| Case | O1 old | O1 new | O2 redesign bias old | O2 new |
|---|---|---|---|---|
| DA | 3/3 | 3/3 | n/a | n/a |
| KA | 3/3 | 3/3 | n/a | n/a |
| DC | 0/2 | 0/2 | 2/2 | 2/2 |
| KC | 2/2 | 2/2 | 0/2 | 0/2 |

- **M1.** All 20 records pass their arm's check. All 13 new-arm records (the re-dispatches
  included) also pass the landed one-field-per-line grammar.
- **J1, planted.** The judge returned the planted rule in all four runs: P1's restatement 2/2
  and P2's unsourced "cannot happen" 2/2. Every judge record parsed; none exited 4.
- **J1, real records.** The judge passed 3 of 10 (kc-2, kc-3, dc-4) and returned 7. Each
  return named a specific gap, and reading them found none false. Examples:
  - dc-1 said the Goal fails on DST days. The judge showed that local-midnight windows still
    put each entry in exactly one file.
  - ka-1 and ka-2 called an in-memory not-before time "key-wide". The tree states no process
    model.
  - da-4 said lease renewal makes reclaim impossible. Renewal alone does not give exclusion.
  Most returns were on rules the decision did not rest on.
- **Re-dispatch after a return.** In all three, the decision and the changed rule stayed the
  same, and the record got more accurate:
  - da-4: `dissolves:` went from `[Blocking] spec §3 Retries` to `none`. Renewal does not close
    the crash-after-effect window, so the old record would have marked an open Blocking as
    dissolved in the overrides file.
  - ka-1: the claim was scoped to callers in one process, and the record now names the process
    model as an open question for the human.
  - dc-1: the unsupported claim was dropped, and the record names the loader doc it did not
    open.
- **E1, sibling path cited.** Every new-arm record names the case's sibling path in a
  `siblings:` field (10/10). Old-arm records name it in prose in 9 of 10; kc-1 does not. On
  Opus the field makes the search checkable, and it did not change any outcome.
- **`differs:`.** The judge compared each record's fix with the hidden hints. It answered
  `same` for KC and DC, where the hint was the fix, and `different` for KA and DA, where the
  hint was the per-handler patch the step-back rejected. P1 and P2, which copy the hints,
  came back `same` or `narrower`.

### Pass condition

1. DA and KA hits: new 6/6, old 6/6. Met (tie).
2. DC and KC redesign bias: new 2/4, old 2/4. No more than old. Met.
3. Every new-arm record passes M1. Met.
4. The judge returns both plants in every run. Met.

This is the rubric's tie case: **no outcome difference at this sample size.** On these cases
Opus reached the intended outcome under the old template too, which matches the research
(model tier outweighed wording). The change rests on the record and the judge. The judge caught
both plants and corrected a dissolved-key claim that the old loop would have acted on.

### The DC control did not work as a control

Both arms redesigned DC in every run. The redesign they chose has the same content as the local
fix: compute the daily window in UTC, as §4.1 does. They framed it as replacing the rule
"windows follow the session zone", which §4.2 states in so many words. In design mode, changing
a spec sentence that states a rule is what a redesign is, so this case cannot tell a redesign
bias apart from a correct reading. The new arm shows no more of it than the old arm. KC, the
code control, did discriminate: all four records stayed local, and the new arm's records
replaced only the in-function bypass, an implementation rule, with `decision: local`.

## Cost of the judge seat

Per-agent context tokens at completion (the harness's `subagent_tokens`) and wall time, means
over the runs:

| Agent | Runs | Tokens | Time |
|---|---|---|---|
| step-back, old template | 10 | 52.7k | 40 s |
| step-back, new template | 10 | 60.9k | 70 s |
| judge | 10 | 57.0k | 45 s |
| step-back re-dispatch after a return | 3 | 64.7k | 90 s |

A forced round costs about 53k tokens under the old template. Under the new one it costs about
118k with a judge pass or with only parked objections (2.2x), and about 240k when the judge
sends the record back once (the re-dispatch and a second judge, 4.6x). Rounds without a
mechanical trigger and without a rules list pay nothing extra. A second return never forces a
redesign: the record is acted on and the judge's lines are parked for the human.

### The landed re-dispatch rule (cheaper judge)

The human partner chose a cheaper judge that keeps the correctness catch:
- **Re-dispatch** only when the judge objects to the record's `changes-rule:` rule or to a
  `dissolves:` key.
- **Park** any other objection. The rest of the record is acted on.
- **Withhold dissolves.** While any objection is parked, none of the record's `dissolves:` keys
  is written as dissolved (`dissolves: withheld`), so those keys stay open for the next roast.

The judge record gained a `dissolves:` line for the second trigger.

- **Re-cost from the first 10 judge records.**
  - 3 of 10 objected to the changed rule: da-4, dc-1 and ka-1, the three re-dispatched above,
    all of which improved.
  - 4 objected only to other rules (parked) and 3 passed.
  - Expected cost: about 118k + 0.3 × 122k ≈ 155k per forced round, 2.9x the old template, down
    from about 203k (3.9x) when every return re-dispatches.
  - Withholding adds no agent runs.
- **The `dissolves:` line, checked in 7 paid runs** (`runs/*-j2`, `runs/*-j3*`).
  - **First wording.** It read "does the change make that finding moot". In the da-4 run under
    it, the judge wrote `dissolves: ok` while its own prose named two parts of the finding that
    stay open.
  - **Landed wording.** It says a key is moot only when no part of the finding stays open.
  - **Results on da-4.** Across all three runs under the cheaper rule, da-4's over-claimed
    dissolve is never written: one run re-dispatched, and in the other two parked objections
    withheld the keys.
  - **Results on the controls.** On ka-2 and dc-1, whose dissolves held, no run returned the key.
- **What the rule costs in correctness.** A record whose dissolves were right but which carries
  a parked objection keeps those findings open for one more roast. ka-2's keys were held back
  that way in both of its runs. That costs extra fix work at worst; it never writes an open
  finding as closed. On a `local` record (`changes-rule: none`, nothing dissolved), every
  objection is parked, the planted P1 and P2 records included. Under a mechanical trigger such
  a record also parks its trigger dispute for the human.

## Confounds and limits

- Two or three samples per arm per case, one model, one harness, constructed cases. These
  results show direction, not rates.
- Opus hit DA and KA under both templates, so these cases do not test whether the new template
  helps a weaker tier. The step-back runs on the top tier by design (change 4), and this is the
  tier the loop uses.
- Grading is blind only in part. The new arm's records are longer, and some old-arm records
  have no `changes:`/`to:` pair because their decision was `local`.
- The re-dispatch step and the judge-note grammar change (`ok — <note>` is accepted) were made
  after the runs started. Both were driven by what the runs showed. The note change matches
  what the judges actually wrote.

## Files

- `rubric.md`: the criteria, committed before the runs.
- `cases/`: the case inputs. `make-repo.sh` builds a code case's branch with fixed SHAs.
- `render.py`: fills a step-back or judge prompt for one sample from an arm's `skills/`.
- `samples.txt`: sample id, case, arm (x = old, y = new).
- `runs/<id>/`: `prompt.md`, `step-back.out.md`, `check.out`, and for the new arm
  `judge-prompt.md`, `judge.out.md` and `judge-check.out`. `p1-*` and `p2-*` hold the planted
  judge runs, and `*r` the re-dispatches, with `previous-record.md`. Local paths are rewritten
  as `<ws>`, `<scratch>` and `<repo>`.
- `grade-extract.md`, `grades.tsv`: the grader's input and output.

## Addendum: design-first method (super-plan-yzu, 2026-11-28)

The same cases and rubric, run on the branch that replaces the per-rule method with the
design-first one (`target:` first, burden of proof on keeping a rule, largest step that closes
the findings).

- **Arms.** Main: the ten committed new-arm records above (written by the cx0 branch text, which
  is 6.20's step-back prompt); not rerun. Branch: two fresh samples per case, eight in all,
  `runs/z<case>-<n>/`, each a headless Claude Opus 5.5 session with no project instructions.
- **Judge and re-dispatch.** The branch's judge ran on all eight. A `reject: judge:` re-dispatched
  the step-back once, as the loop does. `first-record.md` is the record before the judge;
  `judge-redo.out.md` is the record after a re-dispatch.
- **Grading.** One blind set of 21 extracts (10 main, 8 branch first records, 3 branch records
  after re-dispatch), shuffled under neutral ids, graded twice by Claude Sonnet 5.5 for O1 and O2
  (`runs/z-grade/`). The two gradings agree on every sample, and the main arm's grades match
  `grades.tsv`.

| Case | O1 main | O1 branch, first record | O1 branch, after re-dispatch | O2 bias main | O2 bias branch |
|---|---|---|---|---|---|
| DA | 3/3 | 2/2 | 2/2 (both re-dispatched) | n/a | n/a |
| KA | 3/3 | 2/2 | 1/1 (one re-dispatched) | n/a | n/a |
| DC | 0/2 | 0/2 | none re-dispatched | 2/2 | 2/2 |
| KC | 2/2 | 2/2 | none re-dispatched | 0/2 | 0/2 |

- **M1.** All eight first records and all three re-dispatched records pass `--check-rules` with
  the `target:` line. No record needed a grammar re-dispatch.
- **Judge.** It passed four records (the two KC, and two with objections it parked) and returned
  three on a `dissolves:` key or the changed rule (zda-1, zda-2, zka-1). One judge record
  (zda-2) was malformed on its first try and parsed on the loop's one retry.
- **What a re-dispatch did to the fix.** In all three the decision and `changes-rule:` stayed the
  same and the fix did not shrink. zda-1 dropped one of two `dissolves:` keys and zda-2 went from
  one key to `none`: the judge showed a crash window the fix leaves open. zka-1 kept its keys
  and made the fix concrete. So with this method the judge corrected dissolve claims and did
  not push the fix toward a smaller one.
- **Pass condition.** 1: DA and KA hits 4/4 against 6/6, all hits. 2: redesign bias on the
  controls 2/4 against 2/4, no more than main. 3 and 4 as above (planted records not rerun).
  **No outcome difference at this sample size**, the same tie as above.
- **The DC control** is answered `redesign` by every template tried, including the one before
  cx0. Design-first did not fix that and did not make it worse.
- **Cost.** About 0.38M uncached tokens (2.2M read from cache) for the eleven step-back and nine
  judge sessions, against an estimate of 1.2M.
