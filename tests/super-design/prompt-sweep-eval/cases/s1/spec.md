# CSV export — design

## Goal

`tool export <table> --out <file>` writes the named table to a CSV file with a header row, and a
script can tell from the exit code whether the export succeeded.

## 3 Output format

RFC 4180 CSV, UTF-8, header row first. Fields containing a comma, quote or newline are quoted, with
quotes doubled.

## 4 Error handling

The export writes to `<file>.tmp` in the same directory and renames it over `<file>` only after the
last row is written and flushed, so a failure mid-export never leaves a truncated file at `<file>`.
On a write error the temp file is removed and the command exits 1.

A table that does not exist prints `no such table: <table>` and the command returns normally.

## 5 Large tables

Rows are streamed from the database cursor in pages of 10,000; memory stays bounded by one page.
