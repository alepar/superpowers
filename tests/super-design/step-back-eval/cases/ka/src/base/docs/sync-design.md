# Vendor sync — design

## Goal

Nightly jobs copy users and orders from the vendor's REST API into our database, and finish
before 06:00 UTC without getting our API key blocked.

## Non-goals

- Real-time sync. Webhooks from the vendor are a later epic.

## 1 Vendor API

The vendor's API contract is `docs/vendor-api.md`. It rate-limits per key with HTTP 429 and sends
`Retry-After`, as delta-seconds or an HTTP-date (§7 of the contract). A client that sends another
request before `Retry-After` has passed is blocked for one hour.

## 2 Jobs

- `sync/users.py`: pages through `GET /v2/users?page=N` until an empty page.
- `sync/orders.py`: pages through `GET /v2/orders?since=<last run>&page=N`.

Both write rows with an upsert keyed on the vendor id, so re-reading a page is harmless.

## 3 Retries

Each sync job owns its retry policy for 429 and 5xx responses. `vendor/client.py`'s `get_json`
makes one request per call and raises `VendorError(status, headers)` on a non-2xx response, so a
job can choose its own budget (users is small and can retry often; orders is large and must stop
early to finish by 06:00).

## 4 Client

`vendor/client.py` holds the API key and the base URL. `get_json(path)` returns the decoded body.
`post_json(path, body)` is used by billing.
