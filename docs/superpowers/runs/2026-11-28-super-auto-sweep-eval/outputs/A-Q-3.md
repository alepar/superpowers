# Edits (described, not applied: no real repository)

## src/duration.js

Line 9 (`// only the first part counts`): deleted, it is false after the fix.
Line 10 (`return minutes;`) becomes:

    total += minutes;

Resulting loop body (lines 5-10):

    while ((m = re.exec(s))) {
      const n = Number(m[1]);
      const unit = m[2];
      const minutes = unit === 'h' ? n * 60 : unit === 'm' ? n : n / 60;
      total += minutes;
    }

`return total;` (the line the finding names) is unchanged and now returns the sum.

## tests/duration.test.js

Line 3 becomes:

    test('compound', () => expect(parseDuration('1h30m')).toBe(90));

Reason: the old assertion pinned the defect (60, first part only) and contradicts spec "## Units"
("1h30m" is 90 minutes).

docs/spec.md: not changed (already correct; its ## Goal is never edited).

# Final report

status: DONE

What I implemented: parseDuration now sums every `<number><unit>` part instead of returning after the
first, resolving [Should-fix] src/duration.js:12.

Tests (not run, no repository exists for this case). The command I would run:
`npx jest tests/duration.test.js`. Expected: hours (120), compound (90), seconds (1.5) all pass.
RED before the fix: the updated `compound` test fails with received 60, expected 90.

Files changed: src/duration.js, tests/duration.test.js.

Assumptions:
- Changed the existing `compound` test from 60 to 90. It pinned the defect and contradicts the spec
  section Units. This is the test change the task needs, not a way to pass over a product defect.
- The `seconds` test (90s = 1.5) is unaffected: a single part sums to itself.

Concerns: none. Input with no valid parts still returns 0, as before.
