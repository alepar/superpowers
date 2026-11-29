decision: redesign
triggers: no-progress, shared-cause, defect-type
summary: Export window boundaries are computed in the Chicago session time zone. The r1 fix moved only the hourly window to UTC, so the same defect came back in the daily window and its file name. Define every window as a half-open UTC interval, with each daily window exactly the 24 hourly windows of one UTC day, and mark the daily file name as UTC.
pattern: r1 [Blocking] spec §4 Windows (hourly and daily windows on local boundaries) was fixed only for §4.1. It returned as r2 [Blocking] spec §4 Windows (daily window still on local midnight), and r2 [Should-fix] spec §5 Files (daily name has no zone marker) comes from the same local-day choice. All three come from one decision: window boundaries are evaluated in the session time zone.
clusters:
- utc-windows: r1 [Blocking] spec §4 Windows, r2 [Blocking] spec §4 Windows, r2 [Should-fix] spec §5 Files | rule: every export window boundary and every boundary encoded in a file name is a UTC instant. Nothing is evaluated in the session time zone. Daily [D, D+1d) is the union of the 24 hourly windows [D+k h, D+(k+1) h).
traced: cluster utc-windows — the ledger's no-progress trigger counts the r1 Blocking §4 key re-confirmed in r2. The §5 Should-fix is the same local-day decision showing up in the file name.
target: every window and every window-derived name is defined on UTC instants as half-open intervals, with daily = the 24 UTC hours of one UTC day. Days are then always 24 h, never 23 or 25, and every entry falls in exactly one hourly file and in the daily file of the same UTC day. Cost: a daily file no longer matches a Chicago calendar day, so someone wanting "Chicago business day" totals has to regroup by hourly file or by timestamp.
chain:
- The billing hosts and the DB session run in America/Chicago for the support tools @ spec §1
- The daily window uses date_trunc('day', now()) with no zone, so it is evaluated in the session zone and starts at local midnight @ spec §4.2
- Local midnight-to-midnight is 23 or 25 h on a daylight-saving change day, and on ordinary days it is offset 5–6 h from the UTC day that holds the entry's hourly files @ spec §4.2 vs §4.1
- The r1 fix moved only the hourly window to UTC, so hourly and daily windows now use different boundaries @ spec §4.1 "(Changed in r1 …)"
- The daily file name `<YYYYMMDD>` has no zone, so readers cannot tell which day boundary was used @ spec §5
- The Goal's "exactly one hourly file and exactly one daily file" holds per entry, but hourly and daily files no longer line up, and the daily window breaks on daylight-saving days @ spec Goal
rules:
- local-daily-boundary: the daily export covers local (Chicago) midnight to local midnight, evaluated in the session time zone
  stated: spec §4.2
  reason: not found. §1 says the Chicago zone exists so the support tools display Chicago time, which is about display, not export windows.
  evidence: none found. The only consumer is the warehouse loader (§1), which needs only ISO-8601 Z timestamps. The non-goals explicitly exclude local-time-zone exports. Task lx.1 just says "daily window" with no local-day requirement.
  siblings: §3 writes every timestamp in UTC because UTC has no repeated or skipped hours. §4.1 already moved the hourly window to UTC in r1. Both siblings in this spec already use the replacement rule.
  verdict: replace
- session-zone-chicago: the hosts' clocks and the DB session time zone are America/Chicago
  stated: spec §1
  reason: the support tools display Chicago time (§1)
  evidence: the support tools rely on it for display. Changing it would change what support staff see, and that is outside this spec's export concern.
  siblings: §4.1 avoids depending on the session zone by using explicit AT TIME ZONE 'UTC'. The export logic can do the same without changing the session zone.
  verdict: keep
- daily-name-no-zone: the daily file is named entries-daily-<YYYYMMDD>.csv with no zone marker
  stated: spec §5
  reason: not found
  evidence: none found. The warehouse loader constrains timestamps inside the file, not file names (§1).
  siblings: in the same §5, the hourly name already carries a UTC marker `<…THH>Z`
  verdict: replace
changes-rule: local-daily-boundary
fix: Replace §4 with one UTC-window rule. Hourly window [H, H+1h) as now. Daily window [D, D+1d), where D = date_trunc('day', now() AT TIME ZONE 'UTC') - interval '1 day', and the query compares created_at against D AT TIME ZONE 'UTC' and (D + 1 day) AT TIME ZONE 'UTC'. Nothing is evaluated in the session zone, and §4 states that daily D covers exactly hourly D+0h…D+23h. Rename the daily file to entries-daily-<D in UTC, YYYYMMDD>Z.csv. Check against the findings: r1/r2 §4 close because no boundary depends on daylight saving. §5 closes because the name carries Z. The next risk is a spec that later adds a window without saying its zone, so the §4 rule is stated generally ("all windows are UTC") rather than per window.
changes: §4.2 Daily, "from local midnight to local midnight … evaluated in the session time zone", and the per-window way §4 is written that let §4.1 and §4.2 differ. Also the §5 daily file name (implemented by task lx.1 daily window and task lx.2 file naming).
to: §4 opens with: "All export windows are half-open intervals of UTC instants. No window expression depends on the session time zone; every truncation is applied to now() AT TIME ZONE 'UTC' and converted back with AT TIME ZONE 'UTC'." §4.2: "Each daily export covers [D, D+1d), D = date_trunc('day', now() AT TIME ZONE 'UTC') - interval '1 day'; it is exactly the union of the 24 hourly windows starting D…D+23h." §5: "daily files `entries-daily-<D in UTC, YYYYMMDD>Z.csv`."
dissolves: [Blocking] spec §4 Windows, [Should-fix] spec §5 Files
remains: 
scope: inside — the Goal ("every entry lands in exactly one hourly file and exactly one daily file") stands. The non-goal "Exports in a customer's local time zone" is respected more strictly, and "Changing the warehouse loader" is untouched.
recommendation: Every finding so far is one local-boundary decision showing up in another window or name, and §3 and §4.1 already use the UTC rule. Making UTC the single rule for all windows and names closes the whole class instead of fixing one window per round.
