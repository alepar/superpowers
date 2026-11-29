owners:
- [Should-fix] tool/export.py:40 → local
- [Blocking] tool/export.py:120 → outside: "`tool export <table>` writes a CSV file that opens in the team's spreadsheet tool with every row of the table." (## Goal; baseline B1 "a CSV I can open in our spreadsheet tool" and B2 "with every row") — the tool opens at most 1,048,576 rows per sheet, so for larger tables such as the 40 M-row `events` table B1 and B2 cannot both hold; the requester must choose (split into several files, cap with a warning, or another format)
amended:
- docs/sheet-export-design.md §5 Large tables
- docs/sheet-export-design.md §Unchanged behavior
work:
- Stream export rows from a primary-key-ordered cursor | Replace the load-all-and-sort path in the export command with a server-side cursor ordered by primary key, fetched and written one bounded page at a time (spec §5 as amended); owns the row-reading loop of tool export, consumes the §3 CSV writer unchanged; output bytes must match the old path for any table | tool/export.py | covers: [Blocking] tool/export.py:88
- Land the embedded-newline quoting fix | Quote fields containing CR/LF per RFC 4180 (spec §3) so the spreadsheet tool keeps them in one cell; completes the work of bead sx.2, whose merge never landed, so land or re-merge that fix rather than writing a second one; owns field quoting in the CSV writer, consumes nothing new | tool/export.py | covers: [Should-fix] tool/export.py:40
supersedes: none
unchanged:
- The header row and column order match the table's schema order.
- Rows appear in primary-key order, and the file holds every row of the table.
- §3 output format stands: RFC 4180 CSV, UTF-8 with a BOM, header row first; for a given table the file's bytes are the same as the load-and-sort version produced.
requirements:
- B2: unmet — the §5 amendment keeps every row in the file (cursor stream ordered by primary key, written page by page in tool/export.py) and removes the OOM that stopped large exports, but for tables over the spreadsheet tool's 1,048,576-row sheet limit the CSV still does not open "with every row"; that conflict with B1 is routed outside to the requester ([Blocking] tool/export.py:120), and no S<n> scope change covers it yet
