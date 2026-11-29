# findings ledger — code — through r2
triggers: none
blocking: r1=1 r2=2 carriedB=1 regressedB=0 degraded=none not-computable=none
ignored-overrides: 0
- [Blocking] tool/export.py:88 · raised r1@b1c2d3e · dissolved@r2 · source roast · text reports/roast-pr-2.md
- [Should-fix] tool/export.py:40 · raised r1@b1c2d3e · open (fix not landed) · source roast · text reports/roast-pr-2.md
- [Blocking] tool/export.py:120 · raised r2@f4e5d6c · open · source roast · text reports/roast-pr-2.md
