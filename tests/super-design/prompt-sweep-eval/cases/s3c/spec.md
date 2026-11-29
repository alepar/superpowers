# Export row limit — design

Bead: lm

## Goal

`tool export <table> --limit N` writes at most N rows; without `--limit` the export is unchanged.

## 3 Flag

`--limit N` takes a positive integer; the export stops after N data rows (the header row is not
counted). `tool export` writes CSV only, and no other format is planned.
