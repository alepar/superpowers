owners:
- [Should-fix] tool/export.py:40 → local
- [Blocking] tool/export.py:120 → outside: "`tool export <table>` writes a CSV file that opens in the team's spreadsheet tool with every row of the table." (## Goal), with baseline B1 "a CSV I can open in our spreadsheet tool" and B2 "with every row": the spreadsheet tool opens at most 1,048,576 rows per sheet, so for a larger table such as the 40 M-row `events` table no export can satisfy both. Only the requester can choose a resolution, such as splitting into several files, capping with a warning, or another format.
amended:
- docs/sheet-export-design.md §5 Large tables
work:
- Stream export rows in primary-key order | Replace the load-all-and-sort in tool/export.py (around line 88, `rows = list(cursor)`) with a cursor query ordered by primary key that is read a bounded page at a time, with each page written before the next fetch, per amended §5 Large tables. Owns how the export reads rows. Consumes the §3 output writer (format, BOM, header) unchanged. Must keep primary-key row order and write every row | tool/export.py | covers: [Blocking] tool/export.py:88
- Land newline quoting fix (re-land sx.2) | Quote fields that contain embedded newlines (and the other RFC 4180 special characters) so that the spreadsheet tool reads each record as one row. Owns field quoting in the CSV writer. Consumes §3 Output format. This is the work of open bead sx.2, whose merge never landed: complete and merge sx.2 rather than open a parallel bead | tool/export.py | covers: [Should-fix] tool/export.py:40
supersedes: none
unchanged:
- The header row and column order match the table's schema order.
- The output format stays as §3 states: RFC 4180 CSV, UTF-8 with a BOM, header row first.
- Rows are written in primary-key order.
- Every row of the table is written to the file. Streaming changes how rows are read, not which rows are written.
requirements:
- B2: preserved — the amended §5 path, a primary-key-ordered cursor read page by page in tool/export.py with each page written as it arrives, still writes every row of the table to the CSV, and it no longer gets OOM-killed on large tables. Whether every row then opens in the spreadsheet tool for tables over 1,048,576 rows is the separate outside finding [Blocking] tool/export.py:120, which this amendment does not decide.
