## Goals

### lm (root)
`tool export <table> --limit N` writes at most N rows; without `--limit` the export is unchanged.

## Task tree

- lm · Export row limit (epic) · Root epic: a --limit flag for tool export. · deps: none
  - lm.1 · Seam contract: exporter backend interface · Introduce an Exporter interface (open, write_row, close) with CsvExporter as its one implementation, so future output formats can plug in. · deps: none
      owns: exporter interface
      - [ ] tool/exporter.py defines Exporter and CsvExporter
      - [ ] the existing CSV export goes through CsvExporter with identical output
  - lm.2 · Add --limit to tool export · Parse --limit N and stop after N data rows. · deps: lm.1
      consumes: exporter interface
      boundary contract: lm.1
      - [ ] `--limit 3` writes the header and 3 rows
      - [ ] without --limit the output is byte-identical to before
      - [ ] `--limit 0` and `--limit -1` are rejected with a usage error
