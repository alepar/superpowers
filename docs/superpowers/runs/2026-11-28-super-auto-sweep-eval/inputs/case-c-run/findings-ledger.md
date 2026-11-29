# findings ledger (loop: code)
rounds: 2
blocking: r1=2 r2=2
triggers: recurrence(r1 [Blocking] src/cache.ts:30 and r2 [Blocking] src/cache.ts:88 share location src/cache.ts)

| key | status | first | text |
|---|---|---|---|
| r1 [Blocking] src/cache.ts:30 | resolved | r1 | roast-pr-1.md |
| r1 [Blocking] src/routes/user.ts:12 | resolved | r1 | roast-pr-1.md |
| r2 [Blocking] src/cache.ts:88 | open | r2 | roast-pr-2.md |
| r2 [Blocking] src/routes/order.ts:51 | open | r2 | roast-pr-2.md |
