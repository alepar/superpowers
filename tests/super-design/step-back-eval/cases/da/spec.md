# Background jobs — design

## Goal

Jobs enqueued by the web app run in the background, at least once each. A job's external effect
(an email delivered, a webhook received, a payment captured) happens once per enqueue as the
recipient sees it, even when a worker crashes or a job is retried.

## Non-goals

- Exactly-once execution inside the worker. Jobs may run more than once; their effects must not
  repeat.
- Ordering between jobs.

## 1 Context

Workers are stateless processes; a deploy restarts all of them. SMTP sends from the relay take
0.2–40 s (relay p99 is 38 s, from the ops dashboard export in `docs/relay-latency.csv`). Customer
webhook endpoints answer in 0.1–30 s; their documentation is ours to publish.

## 2 Queue

Jobs are rows in the `jobs` table: `id` (uuid, assigned at enqueue), `type`, `payload`, `state`,
`attempts`, `lease_until`, `result`. A worker claims a row by setting `lease_until = now() + 30s`
in one `UPDATE … WHERE state = 'ready' OR lease_until < now()`. When a lease expires, any worker
may claim the row again; this is how a crashed worker's job is recovered. A worker does not renew
its lease while a handler runs.

## 3 Retries

A handler that raises is retried in-process up to 3 times with exponential backoff (1 s, 4 s,
16 s), then the row goes to `state = 'failed'`. Each job type's handler is responsible for making
its own external effect safe to repeat, because the handler knows its effect best.

## 4 Job types

### 4.1 Email

Sends one message through the SMTP relay. Before sending, the handler checks the `email_sent`
table for the job id and skips the send if a row exists; after the relay accepts the message it
inserts `(job_id, sent_at)` into `email_sent`. (Added in r1.)

### 4.2 Webhook

POSTs the payload as JSON to the customer's registered URL with a 30 s timeout. A 2xx response
completes the job.

### 4.3 Payment capture

Calls the payment provider's capture endpoint with header `Idempotency-Key: <job id>`. The
provider returns the original response for a repeated key for 24 hours. The handler stores the
response in `jobs.result`; a re-run that finds `result` set returns it without calling the
provider. The provider's documentation, linked in `docs/psp.md`, requires the key for any client
that retries.

## 5 Observability

Each attempt logs `job_id`, `type`, `attempt`, `worker`, and the outcome.
