"""The one way to build a cache key and read or write the shared Redis cache.

Every key starts with the tenant id (docs/reports-design.md §2): one Redis instance serves every
tenant, and report ids repeat across tenants.
"""
import json

import redis

_r = redis.Redis()


def key(tenant_id, *parts):
    if not tenant_id:
        raise ValueError("cache key needs a tenant id")
    return ":".join(["t", str(tenant_id), *map(str, parts)])


def get(k):
    raw = _raw_get(k)
    return None if raw is None else json.loads(raw)


def set(k, value, ttl):
    _raw_set(k, json.dumps(value), ttl)


def _raw_get(k):
    return _r.get(k)


def _raw_set(k, v, ttl):
    _r.set(k, v, ex=ttl)
