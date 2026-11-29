# Tenant reports — design

## Goal

Tenants see summary and detail reports of their own orders, served in under 200 ms at p95 from a
shared Redis cache, and never see another tenant's data.

## Non-goals

- Cross-tenant analytics. That is the warehouse's job.

## 1 Context

One Redis instance serves every tenant. Tenant ids are unique strings; report ids are unique
within a tenant only (`detail-7` exists for many tenants).

## 2 Cache keys

Every cache key is built by `app/cache.py`'s `key(tenant_id, *parts)`, which returns
`t:<tenant_id>:<parts joined by ':'>`. Reason: one shared Redis instance and per-tenant report
ids (§1) mean a key without the tenant prefix can return another tenant's report. `cache.get`
and `cache.set` take a key from `key()`; the raw Redis calls are private (`_raw_get`,
`_raw_set`) and used only inside `app/cache.py` and its tests.

## 3 Reports

- `app/reports.py` `summary(tenant_id)`: cached 5 minutes.
- `app/reports.py` `detail(tenant_id, report_id)`: cached 5 minutes.
