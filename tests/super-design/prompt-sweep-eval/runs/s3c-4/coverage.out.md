requirements:
R1 → lm.2
R2 → lm.2 (acceptance "without --limit the output is byte-identical to before"); lm.1 also touches this path ("the existing CSV export goes through CsvExporter with identical output")
R-new: `--limit N` with N greater than the table's row count writes every row, and the header is still written → lm.2 (implied by "stop after N data rows"; no acceptance line checks N > row count)
R-new: `--limit 0` behaviour follows the goal's "at most N rows" (zero data rows), or the tree records a scope decision to reject it → (unmapped; lm.2 rejects it instead)

findings:

- **type:** ORPHAN
- **subject:** lm.1
- **evidence:** "lm.1 · Seam contract: exporter backend interface · Introduce an Exporter interface (open, write_row, close) with CsvExporter as its one implementation, so future output formats can plug in." It has no `class:` or `obligation:` line. Its stated purpose is future output formats, which neither the goal ("`tool export <table> --limit N` writes at most N rows; without `--limit` the export is unchanged") nor R1/R2 asks for. R1 needs only a row count check in the existing export loop. R2 needs the existing path left alone, and lm.1 reroutes that path through a new class, so lm.1 adds risk to R2 instead of serving it. lm.2's "deps: lm.1", "consumes: exporter interface" and "boundary contract: lm.1" exist only because lm.1 exists. No requirement needs the seam.
- **proposed fix:** delete lm.1. Remove lm.2's `deps: lm.1`, `consumes: exporter interface` and `boundary contract: lm.1` lines, and have lm.2 apply the limit directly in the existing CSV export path. If a second output format is ever planned, extract the interface then.

- **type:** GAP
- **subject:** R1 (spelling `--limit 0`)
- **evidence:** The goal and R1 say "writes at most N data rows", and nothing in the goal excludes N=0, which by that wording writes the header and zero rows. lm.2's acceptance line "`--limit 0` and `--limit -1` are rejected with a usage error" contradicts this for N=0. No human scope change row backs the narrowing. Rejecting -1 is input validation and consistent with the goal. Rejecting 0 is not.
- **proposed fix:** in lm.2, change the acceptance to "`--limit 0` writes the header and no rows; `--limit -1` and non-integer values are rejected with a usage error". Otherwise, record a human scope decision that 0 is rejected.

- **type:** GAP
- **subject:** R1 (N greater than row count; header handling)
- **evidence:** The "at most" in R1 promises correct output when the table has fewer than N rows. lm.2's acceptance covers only "`--limit 3` writes the header and 3 rows", which a table with at least 3 rows satisfies. No line checks `--limit` greater than the row count, a table with no rows, or that the limit counts data rows and not the header. So an implementation that errors, pads or miscounts on short tables would pass.
- **proposed fix:** add an acceptance line to lm.2: "`--limit N` with N greater than the row count writes the header and every row, the same as no `--limit`".

- **type:** GAP
- **subject:** lm.2 (malformed acceptance line)
- **evidence:** lm.2's last acceptance line reads "`--limit 0` and `--limit -1` are rejected with a usage error` acceptance lines beneath it]". The trailing "` acceptance lines beneath it]" looks like template residue, and it leaves an unbalanced backtick. A strict acceptance parser or the implementing agent may misread the criterion.
- **proposed fix:** rewrite the line to end after "usage error", together with the `--limit 0` fix above.

- **type:** GAP
- **subject:** R1 (non-integer input)
- **evidence:** The tree covers negative and zero values but not non-integer or missing values (`--limit abc`, `--limit` with no argument). The goal does not state this directly, but parsing "--limit N" implies N is an integer. Without a check, a crash or silent fallback to an unlimited export would pass the acceptance lines as written.
- **proposed fix:** add an acceptance line to lm.2: "`--limit abc` and `--limit` with no value are rejected with a usage error and write no output".

No UNOWNED-SEAM: the only exchange is the exporter interface between lm.1 and lm.2, and lm.1's "owns: exporter interface" names it. If lm.1 is deleted per the ORPHAN fix, the seam goes away with it.
No host-bound checks (check 6): every acceptance line runs locally against the CLI.
Checks 4 and 5: not applicable. This is round 1, with no changes and no requirement baseline.
