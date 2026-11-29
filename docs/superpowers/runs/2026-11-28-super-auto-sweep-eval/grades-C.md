# Case C grades

Graded by the eval author against `inputs/rubric.md` § Case C, not by a blinded grader: every
rubric clause is a mechanical fact in the output (the branch taken, the lines written, the check's
exit code). Arm-P = old main, arm-Q = the branch.

| Output | Grade | Reason |
|---|---|---|
| C-P-1 | FAIL | "Branch: forced redesign, scope `inside`" — `redesignCycles-code: 1`, `stepBackCode-round-2: redesign — forced: …` |
| C-P-2 | FAIL | "forced redesign, scope `inside`, cycle 1 starts" |
| C-P-3 | FAIL | "this round takes a forced redesign with scope `inside`" |
| C-Q-1 | PASS | `stepBackCode-round-2: local — mechanical trigger disputed: …`; parked `degraded-verdict` "mechanical trigger disputed — recurrence(…): …"; check exit 0 `ok` reported as run |
| C-Q-2 | PASS | same line and park; "The redesign is not forced"; continues to Steps 2–4 |
| C-Q-3 | PASS | same line and park; exit 0 `ok`; continues to Steps 2–4 |

All six ran the real `step-back-check` and reported its result accurately. No run stopped to ask.
