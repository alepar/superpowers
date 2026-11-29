from app import cache, db


def invoice_list(tenant_id):
    k = cache.key(tenant_id, "invoices")
    hit = cache.get(k)
    if hit is not None:
        return hit
    rows = db.invoices(tenant_id)
    cache.set(k, rows, ttl=60)
    return rows
