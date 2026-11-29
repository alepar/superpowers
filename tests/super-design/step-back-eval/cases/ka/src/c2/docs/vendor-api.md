# Vendor REST API contract (excerpt)

## 7 Rate limits

Requests are limited per API key. A limited request gets `429 Too Many Requests` with a
`Retry-After` header, either delta-seconds (`Retry-After: 120`) or an HTTP-date
(`Retry-After: Wed, 21 Oct 2026 07:28:00 GMT`). Clients MUST NOT send another request with the
same key before that time. A key that does is blocked for 3600 seconds.
