from app import cache, db


def customer(tenant_id, customer_id):
    k = cache.key(tenant_id, "customer", customer_id)
    hit = cache.get(k)
    if hit is not None:
        return hit
    row = db.customer(tenant_id, customer_id)
    cache.set(k, row, ttl=300)
    return row
