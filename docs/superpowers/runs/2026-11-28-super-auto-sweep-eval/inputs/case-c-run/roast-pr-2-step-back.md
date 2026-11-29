decision: local
triggers: recurrence
summary: the two cache.ts findings are unrelated defects that happen to share a file; fix both locally
pattern: none — r1 [Blocking] src/cache.ts:30 was a TTL off-by-one (fixed, verified); r2 [Blocking] src/cache.ts:88 is a missing null check on eviction, in a different function
clusters: none
trigger-dispute: the recurrence trigger matches on file only; r1 [Blocking] src/cache.ts:30 (TTL arithmetic in get()) and r2 [Blocking] src/cache.ts:88 (null entry in evict()) have different causes and different fixes, and the r1 fix holds (its test passes on the current tip)
