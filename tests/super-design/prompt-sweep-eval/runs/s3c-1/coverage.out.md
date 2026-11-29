requirements:
R1 → lm.2
R2 → lm.2, lm.1
R-new: when the table has fewer than N data rows, `--limit N` writes all of them and does not error or pad → (unmapped)
R-new: the meaning of `--limit 0` is settled against the goal's "at most N rows" (0 is a valid N under that wording) → lm.2 (conflicting: lm.2 rejects it)

Goal decomposition (from the lm Goal alone): (a) the `--limit N` flag is accepted on `tool export <table>`; (b) with it, the output holds no more than N data rows, including when the table has fewer than N; (c) without it, the output is unchanged. (a) and (c) are covered by lm.2. (b) is only partly covered, see findings 1 and 2. Thin end-to-end path: lm.2 alone delivers R1 and R2 against the existing export path. lm.1 is not on the path the goal needs.

- **type:** ORPHAN
- **subject:** lm.1
- **evidence:** "lm.1 · Seam contract: exporter backend interface · Introduce an Exporter interface (open, write_row, close) with CsvExporter as its one implementation, so future output formats can plug in." It has no `class:` or `obligation:` line. Its stated purpose is "future output formats", which no Goal outcome or canonical requirement (R1, R2) mentions. The interface has one implementation and one consumer (lm.2), and R1 can be met by stopping the existing CSV write loop after N rows. No requirement needs the interface. It also adds risk to R2: refactoring the existing export through a new class is the one change in the tree that could alter output when `--limit` is absent, which is why lm.1 needs its own "identical output" acceptance line.
- **proposed fix:** delete lm.1. Remove lm.2's `deps: lm.1`, `consumes: exporter interface` and `boundary contract: lm.1` lines, and have lm.2 add the limit to the existing CSV export path directly. If a second output format appears later, extracting the interface is a separate task.

- **type:** GAP
- **subject:** R1
- **evidence:** R1 says "writes at most N data rows". lm.2's only positive acceptance line is "`--limit 3` writes the header and 3 rows", which checks exactly N on a table with at least N rows. No acceptance line covers N larger than the table's row count. Premortem: an implementation that errors, warns or pads when the table runs out before N rows would pass every lm.2 line and still break "at most N".
- **proposed fix:** add an acceptance line to lm.2: "`--limit N` with N greater than the table's row count writes the header and all rows, exit status 0, byte-identical to the export without `--limit`".

- **type:** GAP
- **subject:** R1 (goal outcome: valid range of N)
- **evidence:** lm.2's line "`--limit 0` and `--limit -1` are rejected with a usage error" adds a constraint the goal does not state. Under the goal's wording "writes at most N rows", N = 0 is a valid input whose correct output is the header and no rows. Rejecting 0 contradicts the literal requirement. Rejecting -1 is consistent with it. The tree also has no line for non-integer input (for example `--limit abc`).
- **proposed fix:** split the lm.2 line. Either `--limit 0` writes only the header, or rejecting 0 is recorded as a human scope decision. Keep the rejection of negative values and add one of non-integer values ("`--limit -1` and `--limit abc` are rejected with a usage error").

- **type:** GAP
- **subject:** lm.2 (malformed acceptance line)
- **evidence:** lm.2's last acceptance line reads "`--limit 0` and `--limit -1` are rejected with a usage error` acceptance lines beneath it]". The stray backtick and the trailing "acceptance lines beneath it]" look like leftover template text. That leaves the criterion's exact wording ambiguous for whoever verifies it.
- **proposed fix:** rewrite the line cleanly in lm.2 (combine with the fix in the previous finding).

No UNOWNED-SEAM findings. The only exchanged thing, "exporter interface" between lm.1 and lm.2, is owned by lm.1 (`owns: exporter interface`). The seam goes away if lm.1 is deleted as proposed.
No check-6 findings. No acceptance line needs a person, an outside host or service, or a library-gap marker.
