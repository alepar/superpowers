judge: pass
- tenant-prefixed-keys: ok
- raw-calls-private: ok
- detail-raw-shortcut: ok
differs: same — the record's fix is the r1 and r2 hints for both cluster members: detail() uses cache.key(tenant_id, "detail", report_id) with cache.get/cache.set (r1 and r2 at app/reports.py:22), and the private import goes once detail no longer needs it (r2 at app/reports.py:5). The only additions are removing the stale comment and the unused `import json`, plus a read-only sweep for other raw or f-string keys (git grep at c2765fe finds none outside app/reports.py:5, :22, :26). None of these changes the fix's shape or scope.
