super-roast verdict: Blocking (1 confirmed)
mode: pr        iteration: 1 of 3
inputs: super-auto/sheet-export@b1c2d3e vs main@0a0b0c0 — stated intent: docs/sheet-export-design.md
coverage: 9 of 9 scouts

## Confirmed findings

- [Blocking] tool/export.py:88 — `rows = list(cursor)` loads the whole table before writing; the 40 M-row `events` table needs about 30 GB and the export is OOM-killed. The spec's §5 decision (load all, sort in memory) causes it; the database can return rows in primary-key order.
  verdict: confirmed (reproduce ✓ / refute ✓ / ground ✓)

- [Should-fix] tool/export.py:40 — fields with an embedded newline are written unquoted, so the spreadsheet tool splits them into two rows.
  verdict: confirmed (reproduce ✓ / refute ✓ / ground ✓)
