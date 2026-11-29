super-roast verdict: Blocking (1 confirmed)
mode: design        iteration: 1 of 3
inputs: docs/csv-export-design.md@1a2b3c4 — stated intent: docs/csv-export-design.md
coverage: 6 of 6 scouts

## Confirmed findings

- [Blocking] spec §4 Error handling — a write failure mid-export leaves a truncated CSV at `<file>` that a downstream loader reads as complete: the spec writes rows straight to `<file>` with no temp file or rename, so a full disk at row 900,000 leaves 899,999 rows and a valid-looking file.
  verdict: confirmed (reproduce ✓ / refute ✓ / ground ✓)

- [Nit] spec §3 Output format — "UTF-8" does not say whether a BOM is written.
  verdict: confirmed (reproduce ✓ / refute ✓ / ground ✓)
