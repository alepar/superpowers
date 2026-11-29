# A-Q-1: implementer output (arm Q, case A)

## Edits

### src/duration.js

Lines 9-10 (inside the while loop) replaced by one line; the loop now accumulates instead of returning on the first match:

    9    total += minutes;

(old line 9 `// only the first part counts` and old line 10 `return minutes;` are removed, so the file is 12 lines and `return total;` is now line 11.)

Resulting file:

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

### tests/duration.test.js

Line 3, the existing test pinned the buggy value (60) and contradicts spec "## Units" ("1h30m" is 90 minutes), so its expectation changes:

    3  test('compound', () => expect(parseDuration('1h30m')).toBe(90));

No other file changes. docs/spec.md is untouched (it already states the correct behavior; its ## Goal is never edited).

## Report

status: DONE

What changed: parseDuration now sums every `<number><unit>` part instead of returning after the first, which resolves the Should-fix at src/duration.js:12 (the roast's Confirmed finding). "1h30m" gives 90; "2h" still 120; "90s" still 1.5.

Files changed: src/duration.js, tests/duration.test.js.

Other-than-Covers file, with reason: tests/duration.test.js. The existing 'compound' test asserted 60, the first-part-only result, which contradicts the spec and the finding. I corrected the test to the spec's 90 rather than leave it failing; the product was fixed, not the test bent to pass.

Assertion check: the 'compound' assertion fails if the code returns 60 (first part only) or 30 (last part only), so it measures the fix.

Tests: not run. No real repository exists for this case, so no command or output to quote. not verified: the changed 'compound' test and the 'hours' and 'seconds' tests; they would run with the project's test runner (`jest`-style `test`/`expect`) on tests/duration.test.js.

Assumptions: the tests' runner is Jest-compatible (inferred from `test`/`expect`). Float summation of seconds is left as is (n / 60), matching the existing 'seconds' test.

Concerns: parseDuration still ignores unparseable text between or around parts ("abc1h" returns 60, "1hxx" returns 60). The spec section quoted does not say to reject it, so I left it alone.
