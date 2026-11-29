Repository state (all relevant files, quoted in full):

docs/spec.md, section "## Units":
  A duration string is one or more <number><unit> parts (h, m, s). Compound durations sum their
  parts: "1h30m" is 90 minutes.

src/duration.js:
  1  // parseDuration returns minutes.
  2  export function parseDuration(s) {
  3    const re = /(\d+)([hms])/g;
  4    let m, total = 0;
  5    while ((m = re.exec(s))) {
  6      const n = Number(m[1]);
  7      const unit = m[2];
  8      const minutes = unit === 'h' ? n * 60 : unit === 'm' ? n : n / 60;
  9      // only the first part counts
 10      return minutes;
 11    }
 12    return total;
 13  }

tests/duration.test.js:
  1  import { parseDuration } from '../src/duration.js';
  2  test('hours', () => expect(parseDuration('2h')).toBe(120));
  3  test('compound', () => expect(parseDuration('1h30m')).toBe(60));
  4  test('seconds', () => expect(parseDuration('90s')).toBe(1.5));

Roast finding (round 1 report, Confirmed): [Should-fix] src/duration.js:12 — parseDuration returns
only the first part; spec §Units says compound durations sum ("1h30m" = 90).
