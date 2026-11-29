owners:
- [Should-fix] tool/export.py:40 → local
- [Blocking] tool/export.py:120 → outside: "`tool export <table>` writes a CSV file that opens in the team's spreadsheet tool with every row of the table." (## Goal; baseline B1 "a CSV I can open in our spreadsheet tool" with B2 "with every row" — the spreadsheet tool's 1,048,576-row sheet cap makes both unsatisfiable together for larger tables, so the requester must choose: split files, cap with a warning, or another format)
amended:
- docs/sheet-export-design.md §5 Large tables
- docs/sheet-export-design.md §Unchanged behavior
work:
- Stream export rows in primary-key order | Owns the row read/write loop of `tool export` per amended §5: one query ordered by the primary-key columns on a streaming (non-buffering) cursor, fetched and written page by page with memory bounded by one page; removes `rows = list(cursor)` and the in-process sort. Consumes the §3 CSV writer (BOM, header, quoting) unchanged. Must not change row order, header, or column order | tool/export.py, tool export tests (large-table memory test, empty-table test) | covers: [Blocking] tool/export.py:88
- Land the embedded-newline quoting fix (sx.2) | Owns field quoting in the §3 CSV writer: fields containing a newline, quote, or delimiter are quoted per RFC 4180. This is the fix already filed as open bead sx.2, whose merge never landed: land sx.2's change (re-merge or redo it against the current branch) rather than opening a parallel bead. Consumes nothing new | tool/export.py, tool export tests (embedded-newline round-trip) | covers: [Should-fix] tool/export.py:40
supersedes: none
unchanged:
- The header row and column order match the table's schema order.
- Rows appear in primary-key order, as before.
- §3 output format is unchanged: RFC 4180 CSV, UTF-8 with a BOM, header row first.
- One export writes one CSV file.
requirements:
- B1: preserved — §3 is unchanged; the streaming loop in §5 writes the BOM and header through the same §3 writer before the first page, so the file still opens in the spreadsheet tool (production path: tool/export.py export command → §3 CSV writer).
- B2: unmet — for tables up to 1,048,576 rows the streamed export writes and opens with every row (it no longer OOMs on large tables, which previously yielded no file at all); for larger tables, such as the 40 M-row `events` table, the CSV holds every row but the spreadsheet tool drops rows past its sheet cap, so "with every row" in the tool stays undelivered until the requester decides the outside clause for [Blocking] tool/export.py:120. No human scope change row covers it (scope changes: none).
