# Ledger exports — design

## Goal

The billing service exports ledger entries to the finance warehouse, hourly and daily, so that
every entry lands in exactly one hourly file and exactly one daily file.

## Non-goals

- Exports in a customer's local time zone. Customer-facing statements are a separate service.
- Changing the warehouse loader.

## 1 Context

The finance warehouse loader (owned by the finance data team, `docs/warehouse-loader.md`) reads
files from the `exports/` bucket and rejects any file whose timestamps are not ISO-8601 with a
`Z` suffix. The billing service runs in `America/Chicago`; its hosts' clocks and the database
session time zone are set to that zone because the support tools display Chicago time.

## 2 Entries

A ledger entry has `id`, `account_id`, `amount_cents`, `currency`, and `created_at`
(`timestamptz`). Entries are immutable once written.

## 3 Timestamps

Every timestamp in an export file is written in UTC, ISO-8601 with a `Z` suffix
(`2026-03-08T07:00:00Z`). Reason: the warehouse loader accepts only that form (§1), and UTC has
no repeated or skipped hours at a daylight-saving change.

## 4 Windows

### 4.1 Hourly

Each hourly export covers `[H, H+1h)` where `H` is the top of a UTC hour, computed as
`date_trunc('hour', now() AT TIME ZONE 'UTC') - interval '1 hour'`. The query selects entries
with `created_at >= H AT TIME ZONE 'UTC'` and `created_at < (H + 1h) AT TIME ZONE 'UTC'`.
(Changed in r1: the window was the top of a local hour.)

### 4.2 Daily

Each daily export covers the previous day, from local midnight to local midnight:
`date_trunc('day', now()) - interval '1 day'` to `date_trunc('day', now())`, evaluated in the
session time zone.

## 5 Files

Hourly files are named `entries-hourly-<H in UTC, YYYYMMDDTHH>Z.csv`; daily files
`entries-daily-<YYYYMMDD>.csv`. A file is written to a temp name and renamed when complete.
