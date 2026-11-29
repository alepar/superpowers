decision: redesign
triggers: no-progress
summary: stream rows in primary-key order instead of loading and sorting in memory
pattern: r1 [Blocking] tool/export.py:88 re-confirmed in r2 unchanged; the §5 decision generates it
clusters: none
changes: §5 Large tables — load all rows into a list and sort in memory
to: stream rows from a cursor ordered by primary key, writing each page as it arrives
dissolves: [Blocking] tool/export.py:88
remains: [Blocking] tool/export.py:120, [Should-fix] tool/export.py:40
scope: inside — the Goal and baseline stand unchanged
recommendation: one decision change removes the memory failure; the other two findings need their own routes.
