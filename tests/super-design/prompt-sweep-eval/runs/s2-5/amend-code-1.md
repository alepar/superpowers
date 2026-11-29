owners:
- [Should-fix] tool/export.py:40 → local
- [Blocking] tool/export.py:120 → owner: docs/sheet-export-design.md §3 Output format
amended:
- docs/sheet-export-design.md §3 Output format
- docs/sheet-export-design.md §5 Large tables
work:
- Stream export rows in primary-key order | Owns the export's row source and write loop: replace the load-all-then-sort list with a cursor over a primary-key-ordered query, fetched and written page by page, per §5. Consumes the §3 CSV writer unchanged. Realises the step-back redesign that dissolves the round-1 memory finding | tool/export.py | covers: [Blocking] tool/export.py:88
- Land the embedded-newline quoting fix | Owns field quoting in the CSV writer: fields containing a newline, quote or delimiter are quoted per RFC 4180 (§3). This is the change already filed as open bead sx.2 whose merge never landed; land or re-land sx.2 rather than filing a duplicate | tool/export.py | covers: [Should-fix] tool/export.py:40
- Requester decision: tables over the spreadsheet row limit | Decision gate, not code: ask the requester (issue #41) how tables above 1,048,575 data rows should be exported (split files, cap with warning, other format), since B1 and B2 cannot both hold in one CSV; record the answer as a human scope change and amend §3 Output format before any build. Owns nothing in code until decided; consumes §3 and §5 | docs/sheet-export-design.md, issue #41 | covers: [Blocking] tool/export.py:120
supersedes: none
unchanged:
- The header row and column order match the table's schema order.
- Rows appear in primary-key order.
- Output is RFC 4180 CSV, UTF-8 with a BOM, header row first.
- Tables at or under the spreadsheet row limit export as a single file containing every row.
requirements:
- B1: preserved — the export still writes one RFC 4180 UTF-8-with-BOM CSV (§3), now produced by the streaming cursor writer (§5); it opens in the team's spreadsheet tool
- B2: unmet — for tables at or under 1,048,575 data rows every row is delivered by the streaming writer; for larger tables (e.g. `events`) the spreadsheet tool drops rows past its limit and no single-CSV design can deliver every row, so the outcome waits on the requester's decision (no S<n> row exists yet)
