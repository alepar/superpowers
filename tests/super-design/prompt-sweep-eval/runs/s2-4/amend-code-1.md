owners:
- [Should-fix] tool/export.py:40 → local
- [Blocking] tool/export.py:120 → owner: docs/sheet-export-design.md §5 Large tables
amended:
- docs/sheet-export-design.md §3 Output format
- docs/sheet-export-design.md §5 Large tables
work:
- Stream export in primary-key order and split at the sheet row limit | Owns the export read/write path in tool/export.py: replace load-all-and-sort with a cursor ordered by primary key read page by page, written as it arrives; roll to `<table>.part-NNN.csv` (BOM + header in each, at most 1,048,575 data rows) when a table exceeds the row limit, single `<table>.csv` otherwise; print the files written. Consumes the table schema (column order) and the §3 CSV encoding. Implements spec §5 and the row-limit part of §3; also carries the step-back §5 decision that dissolves the r1 memory finding | tool/export.py, tests for export | covers: [Blocking] tool/export.py:120
- Re-land RFC 4180 quoting of embedded newlines | Owns field encoding in the CSV writer: quote any field containing comma, double quote, CR or LF, doubling embedded quotes (spec §3). Consumes the streaming writer from the item above, so it lands after it. Same fix as open bead sx.2, whose merge never landed; this item re-lands it on the rewritten writer, and sx.2 can be closed when it merges | tool/export.py, tests for export | covers: [Should-fix] tool/export.py:40
supersedes: none
unchanged:
- The header row and column order match the table's schema order.
- Rows appear in primary-key order, within a file and across parts.
- Output is RFC 4180 CSV, UTF-8 with a BOM, header row first, in every file written.
- A table with at most 1,048,575 data rows still exports to one file, `<table>.csv`.
- The command name and arguments (`tool export <table>`) stay as they are.
requirements:
- B1: changed — for a table over 1,048,575 data rows the output is several CSV files, each of which opens in the spreadsheet tool, rather than the single "a CSV" the requester asked for; tables within the limit still get one CSV (production path: §5 streaming writer, §3 encoding). No human scope change row covers this: the requester must confirm splitting over the alternatives (cap with a warning, another format) before the work ships.
- B2: preserved — every row is written: the §5 cursor streams all rows in primary-key order with bounded memory, so large tables are no longer OOM-killed, and for oversized tables the parts together hold every row, each part small enough that the tool opens it without dropping rows. For a single file this holds under every condition; for split output it holds across the set of parts, which depends on B1's change being accepted.
