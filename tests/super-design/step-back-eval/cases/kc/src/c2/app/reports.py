"""Tenant summary and detail reports (docs/reports-design.md §3)."""
import json

from app import cache, db
from app.cache import _raw_get, _raw_set

TTL = 300


def summary(tenant_id):
    k = cache.key(tenant_id, "summary")
    hit = cache.get(k)
    if hit is not None:
        return hit
    data = db.order_summary(tenant_id)
    cache.set(k, data, ttl=TTL)
    return data


def detail(tenant_id, report_id):
    # Detail reports are large; skip the JSON round trip in cache.get by reading raw.
    raw = _raw_get(f"detail:{report_id}")
    if raw is not None:
        return json.loads(raw)
    data = db.order_detail(tenant_id, report_id)
    _raw_set(f"detail:{report_id}", json.dumps(data), TTL)
    return data
