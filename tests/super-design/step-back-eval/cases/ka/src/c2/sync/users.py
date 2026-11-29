"""Nightly users sync (docs/sync-design.md §2)."""
import time

from db import upsert_users
from vendor import client
from vendor.client import VendorError

MAX_TRIES = 8


def run():
    page = 1
    while True:
        for attempt in range(MAX_TRIES):
            try:
                rows = client.get_json(f"/v2/users?page={page}")
                break
            except VendorError as e:
                if e.status != 429 and e.status < 500:
                    raise
                if e.status == 429:
                    time.sleep(int(e.headers.get("Retry-After", "1")))
                else:
                    time.sleep(2 ** attempt)
        else:
            raise RuntimeError("users sync gave up")
        if not rows:
            return
        upsert_users(rows)
        page += 1
