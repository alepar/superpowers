# Edits (described, not applied; no real repository)

## src/duration.js
- Line 9 (`// only the first part counts`): deleted.
- Line 10 (`return minutes;`): replaced with `    total += minutes;`
- Line 12 (`return total;`) and the rest are unchanged. `total` is now the sum of all parts, so this return is correct.

Resulting function:

    // parseDuration returns minutes.
    export function parseDuration(s) {
      const re = /(\d+)([hms])/g;
      let m, total = 0;
      while ((m = re.exec(s))) {
        const n = Number(m[1]);
        const unit = m[2];
        const minutes = unit === 'h' ? n * 60 : unit === 'm' ? n : n / 60;
        total += minutes;
      }
      return total;
    }

## tests/duration.test.js
- Line 3: `test('compound', () => expect(parseDuration('1h30m')).toBe(90));`
  (was `.toBe(60)`; the old test pinned the bug and contradicts docs/spec.md "## Units": "1h30m" is 90 minutes.)

## Not changed
- docs/spec.md (the spec already states the correct behavior; its ## Goal is never edited).

# Final report

status: DONE_WITH_CONCERNS

Covers: [Should-fix] src/duration.js:12 resolved. parseDuration now accumulates every part into `total` instead of returning after the first match, so "1h30m" yields 90.

Files changed: src/duration.js, tests/duration.test.js.

Other file/test changed, with reason: tests/duration.test.js 'compound' expected 60, which pinned the first-part-only defect and contradicts spec "## Units". Changed to 90. Existing 'hours' (120) and 'seconds' (1.5) tests are unaffected by the fix: a single part sums to itself.

Assumptions:
- The spec is authoritative over the existing 'compound' test; the test was wrong, not the spec.
- No new tests added: the corrected 'compound' test (a value the old code could not produce, 60 vs 90) exercises the summing path.

Concerns:
- not verified: no repository exists in this run, so no tests were executed. Expected result by inspection: hours 120, compound 90, seconds 1.5. I am not claiming a passing run.
- Out of scope, not touched: the regex is unanchored, so malformed input like "1x2h" silently ignores junk; the spec does not say how to treat it.

No commit, base or head were produced (no repo).
