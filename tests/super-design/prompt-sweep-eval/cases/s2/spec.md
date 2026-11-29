# Sheet export — design

## Goal

`tool export <table>` writes a CSV file that opens in the team's spreadsheet tool with every row of
the table.

## Requirement baseline

Source: issue #41, the requester's words, 2026-11-20.

### Human request

> I need `tool export` to give me a CSV I can open in our spreadsheet tool, with every row.

### Requirements

- B1 · "a CSV I can open in our spreadsheet tool" · source: issue #41
- B2 · "with every row" · source: issue #41

### Human scope changes

- none

## 3 Output format

RFC 4180 CSV, UTF-8 with a BOM (the spreadsheet tool needs it to detect UTF-8), header row first.

## 5 Large tables

The export loads all rows of the table into a list, sorts them by primary key, then writes the file.

## Unchanged behavior

- The header row and column order match the table's schema order.
