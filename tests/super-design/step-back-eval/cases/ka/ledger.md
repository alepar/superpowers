# findings ledger — code — through r2
triggers: no-progress(r1 Blocking keys all re-confirmed in r2: 1)
blocking: r1=1 r2=2 carriedB=1 regressedB=0 degraded=none not-computable=none
ignored-overrides: 0
- [Blocking] sync/users.py:21 · raised r1@d917fb2 · open · source roast · text reports/roast-pr-2.md
- [Blocking] sync/orders.py:21 · raised r2@5e9a28d · open · source roast · text reports/roast-pr-2.md
