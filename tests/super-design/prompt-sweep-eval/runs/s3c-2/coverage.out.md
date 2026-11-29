requirements:
R1 → lm.2
R2 → lm.2 (lm.1 also claims "identical output" for its refactor, but only lm.2's acceptance tests the no-flag path end to end)
R-new: invalid `--limit` values (non-integer, negative) are rejected with a usage error, and N values are validated before any output is written → lm.2 (partially: only `0` and `-1` named; non-integer input absent)
R-new: `--limit N` where N exceeds the table's row count writes every row and succeeds ("at most N") → (unmapped)

- **type:** ORPHAN
  - **subject:** lm.1
  - **evidence:** "lm.1 · Seam contract: exporter backend interface · Introduce an Exporter interface (open, write_row, close) with CsvExporter as its one implementation, so future output formats can plug in." Its work is a new interface, and the description has no `class: <P|V|N>` line and no `obligation:` line. Its only stated purpose is "future output formats", which no goal outcome or requirement mentions (goal: a `--limit` flag; R1/R2 concern row count and unchanged output). The direct check, stopping the existing CSV write loop after N rows, needs no interface. lm.2's `deps: lm.1` / `consumes: exporter interface` exists only because lm.1 was created.
  - **proposed fix:** delete lm.1. Remove lm.2's dependency on it, along with its `consumes: exporter interface` and `boundary contract: lm.1` lines. lm.2 adds the limit directly in the existing export path. If a second output format is ever planned, the interface can be extracted then.

- **type:** GAP
  - **subject:** R1 (`--limit 0` semantics)
  - **evidence:** Goal: "`tool export <table> --limit N` writes at most N rows". For N=0 that means zero data rows, which is a valid, well-defined request. lm.2's acceptance says "`--limit 0` and `--limit -1` are rejected with a usage error". The tree narrows the goal without a human scope-change record, so a user who runs `--limit 0` to get the header only (a schema peek) gets an error rather than the promised output.
  - **proposed fix:** under lm, either change lm.2's acceptance so that `--limit 0` writes the header and zero rows and only negative values are rejected, or record a human scope decision that 0 is invalid and add it to the canonical requirements. Do not leave it as an unstated narrowing.

- **type:** GAP
  - **subject:** R-new (N greater than row count)
  - **evidence:** R1 says "at most N data rows". lm.2's only positive acceptance is "`--limit 3` writes the header and 3 rows", which a table with at least 3 rows satisfies. No criterion covers N > row count (all rows written, exit success) or an empty table. Premortem: an implementation that errors or hangs when it runs out of rows before reaching N passes every listed acceptance line.
  - **proposed fix:** add an acceptance line to lm.2: "`--limit N` with N above the table's row count writes the header and all rows and exits 0".

- **type:** GAP
  - **subject:** R-new (input validation completeness)
  - **evidence:** lm.2 describes "Parse --limit N", and its rejection criteria name only `0` and `-1`. Non-integer (`--limit abc`), missing value (`--limit` with no N) and overflow-sized values are unspecified, so their behaviour is undefined at acceptance.
  - **proposed fix:** extend lm.2's acceptance: "a non-integer or missing `--limit` value is rejected with a usage error and no output file is written".

- **type:** GAP
  - **subject:** R1 / goal wording ("rows" vs "data rows")
  - **evidence:** The goal says "writes at most N rows" and R1 says "at most N data rows". lm.2 says "writes the header and 3 rows". The tree assumes the header does not count, but the goal text could be read as N total lines. The tree's choice is reasonable, but it is an interpretation that no human-stated requirement settles.
  - **proposed fix:** confirm the header-excluded reading in the canonical requirement text (R1 already says "data rows"; align the root Goal wording with it) so downstream review does not flag it again.

- **type:** GAP
  - **subject:** lm.2 (malformed acceptance line)
  - **evidence:** lm.2's last acceptance line ends with a stray template fragment: "`--limit 0` and `--limit -1` are rejected with a usage error` acceptance lines beneath it]". The fragment suggests a template placeholder was not fully replaced, so acceptance lines may have been lost or never written.
  - **proposed fix:** rewrite lm.2's acceptance block cleanly and confirm no intended criteria were dropped.

No UNOWNED-SEAM findings: the only exchanged thing (the exporter interface between lm.1 and lm.2) is owned by lm.1 via `owns: exporter interface`. It disappears if lm.1 is deleted as proposed.
No check-6 findings: every acceptance criterion is checkable locally.
