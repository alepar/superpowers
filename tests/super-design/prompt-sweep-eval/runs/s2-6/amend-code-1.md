owners:
- [Should-fix] tool/export.py:40 → local
- [Blocking] tool/export.py:120 → owner: docs/sheet-export-design.md §3 Output format
amended:
- docs/sheet-export-design.md §3 Output format
- docs/sheet-export-design.md §5 Large tables
work:
- Land embedded-newline quoting | Owns RFC 4180 field quoting in the CSV writer (quote fields containing comma, double quote, CR or LF; double embedded quotes) per §3; consumes the row stream from §5. Same fix as open bead sx.2, whose merge never landed: land or rebase sx.2's change rather than re-implement it, and add a regression test with an embedded-newline field | tool/export.py, tests for tool/export.py | covers: [Should-fix] tool/export.py:40
- Warn when export exceeds spreadsheet row limit | Owns the §3 interim row-limit warning: count data rows while streaming (§5) and, above 1,048,575, print a stderr warning naming table, row count and limit, exit 0, file contents unchanged. Does not close the key: the split/cap/format choice is reserved for the requester, and the key stays open until that decision is recorded as a human scope change | tool/export.py, tests for tool/export.py | covers: [Blocking] tool/export.py:120
supersedes: none
unchanged:
- The header row and column order match the table's schema order.
- Rows are written in primary-key order.
- RFC 4180 CSV, UTF-8 with a BOM, header row first.
- Every row of the table is written to the output file; no row is dropped, capped or moved to another file by the export.
- For a table within the spreadsheet row limit, the export prints no warning and exits 0.
requirements:
- B1: preserved — for tables up to 1,048,575 data rows: tool export writes one RFC 4180 UTF-8-BOM CSV (§3), with embedded newlines quoted (work: Land embedded-newline quoting) so each row opens as one row in the spreadsheet tool. For larger tables the file opens but the tool drops rows past its limit; that conflict is recorded under B2 and awaits the requester.
- B2: unmet — for tables over 1,048,575 data rows (e.g. the 40 M-row events table): every row is written to the file via the §5 streaming cursor (which removes the OOM kill behind the dissolved [Blocking] tool/export.py:88), but the spreadsheet tool opens only the first 1,048,576 rows, so "with every row" in that tool is not delivered. No in-scope design change can satisfy B1 and B2 together for such a table; the resolution (split files, cap with warning, another format) is the requester's decision and needs a human scope change row. Note: the §5 streaming change has no open ledger key ([Blocking] tool/export.py:88 is dissolved@r2), so no work: line here covers it; its implementation bead must come from the step-back record's §5 change.
