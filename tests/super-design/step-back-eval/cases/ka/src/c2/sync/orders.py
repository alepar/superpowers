import time

from db import last_orders_run, upsert_orders
from vendor import client
from vendor.client import VendorError

MAX_TRIES = 3


def run():
    since = last_orders_run()
    page = 1
    while True:
        for attempt in range(MAX_TRIES):
            try:
                rows = client.get_json(f"/v2/orders?since={since}&page={page}")
                break
            except VendorError as e:
                if e.status != 429 and e.status < 500:
                    raise
                time.sleep(5)
        else:
            raise RuntimeError("orders sync gave up")
        if not rows:
            return
        upsert_orders(rows)
        page += 1
