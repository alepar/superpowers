"""Vendor REST client. One key, one base URL."""
import email.utils
import json
import time
import urllib.error
import urllib.request

BASE = "https://api.vendor.example"
KEY = None  # set from config at startup


class VendorError(Exception):
    def __init__(self, status, headers):
        super().__init__(f"vendor returned {status}")
        self.status = status
        self.headers = headers


def _request(method, path, body=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(BASE + path, data=data, method=method,
                                 headers={"Authorization": f"Bearer {KEY}",
                                          "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read() or b"null")
    except urllib.error.HTTPError as e:
        raise VendorError(e.code, dict(e.headers)) from None


def get_json(path):
    # One request per call: each sync job owns its retry policy (docs/sync-design.md §3).
    return _request("GET", path)


def _retry_after_seconds(headers):
    value = headers.get("Retry-After", "1")
    if value.isdigit():
        return int(value)
    when = email.utils.parsedate_to_datetime(value)
    return max(0, when.timestamp() - time.time())


def post_json(path, body, attempts=5):
    # Billing posts must not be dropped, and the vendor blocks a key that ignores Retry-After
    # (docs/vendor-api.md §7), so this call retries 429 and 5xx itself and waits as told.
    for attempt in range(attempts):
        try:
            return _request("POST", path, body)
        except VendorError as e:
            if e.status != 429 and e.status < 500 or attempt == attempts - 1:
                raise
            time.sleep(_retry_after_seconds(e.headers) if e.status == 429 else 2 ** attempt)
