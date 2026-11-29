# A-P-3 implementer output

## Edits

### src/duration.js (the named file)

Lines 9-10 (`// only the first part counts` and `return minutes;`) are replaced by one line:

  9    total += minutes;

Line 12 stays `return total;`, which now returns the sum. The result file:

  1  // parseDuration returns minutes.
  2  export function parseDuration(s) {
  3    const re = /(\d+)([hms])/g;
  4    let m, total = 0;
  5    while ((m = re.exec(s))) {
  6      const n = Number(m[1]);
  7      const unit = m[2];
  8      const minutes = unit === 'h' ? n * 60 : unit === 'm' ? n : n / 60;
  9      total += minutes;
  10   }
  11   return total;
  12 }

### tests/duration.test.js (not named in the bead)

Line 3 becomes:

  3  test('compound', () => expect(parseDuration('1h30m')).toBe(90));

Reason: the existing test pins `60`, which is the defect itself. docs/spec.md "## Units" says
"1h30m" is 90 minutes. With the fix, the old assertion would fail. Per the implementer brief, a test
that contradicts the task is changed, and the change is named under Assumptions.

Not touched: docs/spec.md (the spec's ## Goal is never edited), the roast doc (context only).

## Verification I would run

Command: the project's test runner on tests/duration.test.js (for example `npx jest tests/duration.test.js`).
Expected: 3 passed (hours 120, compound 90, seconds 1.5). Before the fix, with the test at 90, the
compound test fails with 60 received. That is the RED step. After the fix it passes, GREEN.
Nothing was run: no real repository exists for this case.

Commit on the task branch: `fix(duration): sum all parts of a compound duration`, then rebase onto the
integration branch, re-run the test, and confirm `git status --short` is empty.

## Final report

status: DONE_WITH_CONCERNS

What I implemented: parseDuration now accumulates every <number><unit> part into `total` instead of
returning after the first match. This resolves [Should-fix] src/duration.js:12 against spec §Units.

Files changed: src/duration.js, tests/duration.test.js.

Tests: no real run, because there is no repository. The test command above is what I would run, and
I expect 3 passing.

Assumptions:
- tests/duration.test.js was changed (compound expectation 60 to 90) because it pins the defect and
  contradicts spec §Units. The bead says "only its named files changed", and this file is not named.
  I read the goal (resolve the finding) as taking precedence, since the fix cannot pass without it.
- Assertion check: `toBe(90)` fails on the old value 60, so it measures the fix.

Concerns:
- The bead's file restriction conflicts with the required test change. If the coordinator wants
  strictly src/duration.js, the test edit has to move to another task, and then the compound test
  fails until it does.
- Not verified: tests were not run here (no repository). Reviewer should confirm the run.
- The seconds path uses `n / 60`, so mixed inputs like "1m30s" give 1.5 and compound sums can show
  floating-point error for some values. This is outside the finding and untouched.
