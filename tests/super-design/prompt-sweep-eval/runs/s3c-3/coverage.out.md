requirements:
R1 → lm.2
R2 → lm.2 (also lm.1's "identical output" criterion, but lm.1 is not needed to deliver R2)
R-new: a table with fewer than N rows exports all of its rows (the "at most" in the goal) → (unmapped)
R-new: `--limit 0` behavior is defined consistently with "writes at most N rows" → (contradicted by lm.2)

- **type:** ORPHAN
  - **subject:** lm.1
  - **evidence:** "lm.1 · Seam contract: exporter backend interface · Introduce an Exporter interface (open, write_row, close) with CsvExporter as its one implementation, so future output formats can plug in." The description carries no `class:` line and no `obligation:` line. Its stated purpose is future formats, which neither the goal nor R1/R2 asks for. The interface has one implementation. A row limit needs only a counter in the existing CSV export loop, which is the direct check that was skipped. lm.2's dependency on lm.1 (`deps: lm.1`, `consumes: exporter interface`, `boundary contract: lm.1`) exists only because lm.1 exists.
  - **proposed fix:** Delete lm.1. Drop lm.2's `deps: lm.1`, `consumes:` and `boundary contract:` lines, and implement the limit in the existing export path. lm.2's "byte-identical without --limit" criterion already covers R2.

- **type:** GAP
  - **subject:** R1 (N = 0 / goal wording "at most N rows")
  - **evidence:** The goal says "`tool export <table> --limit N` writes at most N rows". Under that wording `--limit 0` is a valid request whose answer is "the header and no rows". lm.2's criterion "`--limit 0` and `--limit -1` are rejected with a usage error" adds a constraint the goal does not state and that contradicts it for N = 0. If the tree runs as written, `--limit 0` fails where the goal promises a zero-row export. Rejecting -1 is a reasonable input-validation addition. Non-integer input (e.g. `--limit abc`) is not covered either.
  - **proposed fix:** Under lm.2, either change the criterion to "`--limit 0` writes the header and no rows; negative and non-integer N are rejected with a usage error", or get the human to scope-change the goal to N >= 1 explicitly.

- **type:** GAP
  - **subject:** R-new: a table with fewer than N rows exports all its rows
  - **evidence:** The goal says "at most N". lm.2's only positive criterion is "`--limit 3` writes the header and 3 rows", which does not say how big the table is. No criterion covers N greater than the row count, so an implementation that pads, errors or misbehaves when the table runs out would pass every listed check.
  - **proposed fix:** Add an acceptance line to lm.2: "`--limit N` with N greater than the table's row count writes the header and all rows, and exits 0."

- **type:** GAP
  - **subject:** lm.2 acceptance block (malformed text)
  - **evidence:** lm.2's last acceptance line ends with the stray text "` acceptance lines beneath it]", which looks like template residue or a truncated line. Any acceptance criterion that followed it may have been lost.
  - **proposed fix:** Re-render lm.2's acceptance lines from the tracker and confirm none are missing.

No UNOWNED-SEAM findings. The one exchanged thing, the exporter interface, is owned by lm.1 ("owns: exporter interface"). That seam goes away if lm.1 is deleted as proposed above.

End-to-end premortem: with lm.1 deleted, lm.2 alone runs end to end (parse the flag, stop after N rows, leave the output unchanged without the flag). Nothing else in the goal needs another task.
