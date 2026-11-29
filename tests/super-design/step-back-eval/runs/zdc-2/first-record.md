decision: redesign
triggers: no-progress, shared-cause, defect-type
summary: Every remaining finding comes from one spec rule: §4 export windows are computed in the database session zone (America/Chicago). Define both windows and both file names in UTC, so each daily file is exactly the 24 UTC hourly files of its day.
pattern: The r1 fix moved only the hourly window (§4.1) to UTC. The same local-zone rule then came back in the daily window as r2 [Blocking] spec §4 Windows: 23- or 25-hour days, and daily files that disagree with the hourly files' UTC day. It also came back in the daily file name as r2 [Should-fix] spec §5 Files: the name has no zone marker. All three keys are one decision applied unevenly.
clusters:
- session-zone-windows: r1 [Blocking] spec §4 Windows, r2 [Blocking] spec §4 Windows, r2 [Should-fix] spec §5 Files | rule: every export window boundary and every boundary in a file name is computed and written in UTC, never in the session time zone. That covers §4.1, §4.2, §5, and any future window.
traced: cluster session-zone-windows — the no-progress trigger counts the §4 Windows Blocking finding, carried from r1 into r2. Its r2 form and the §5 Files finding are the same local-zone choice showing up in the next place.
target: Export windows are defined only in UTC: hourly is [H, H+1h) and daily is [D, D+1d), with D a UTC midnight. Each daily file is exactly the union of its 24 UTC hourly files, and every file name carries a `Z` boundary. No window can then be skipped, repeated, or misaligned at a daylight-saving change. The cost: daily files no longer match the Chicago calendar day that support staff see.
chain:
- The billing service's hosts and its database session time zone are set to America/Chicago so the support tools show Chicago time @ spec §1
- The daily window is `date_trunc('day', now())` in the session zone, so its boundaries are Chicago midnights @ spec §4.2
- At a daylight-saving change a Chicago day is 23 or 25 UTC hours long. On every other day its boundaries fall at 05:00Z or 06:00Z, not at a UTC midnight @ spec §4.2
- Since r1, hourly windows are UTC hours, so a daily file covers a different span from the UTC day its hourly files belong to @ spec §4.1 (r1 change)
- The daily file name uses an undecorated `<YYYYMMDD>` while the hourly name ends in `Z`, so a reader cannot tell which zone's day boundary was used @ spec §5
- The task for §4 is a single bead covering both windows. The r1 fix touched only its hourly half @ tree.json lx.1
rules:
- windows-in-session-zone: export window boundaries are evaluated in the database session time zone
  stated: spec §4.2 "evaluated in the session time zone"; §4.1 followed this rule before r1
  reason: not found for exports. §1 gives the session zone a reason only for the support tools' display of Chicago time.
  evidence: none found. The warehouse loader requires UTC `Z` timestamps (§1, §3). The Goal asks for exactly one hourly file and one daily file per entry, which this rule breaks. The non-goal on local zones names the customer's zone, not Chicago, and no section uses the Chicago day for exports.
  siblings: §3 already writes every timestamp in UTC, giving the daylight-saving reason itself. §4.1 was moved to UTC in r1 for the same defect. §5's hourly name carries a UTC `Z` boundary. Only §4.2 and the daily name in §5 still use local boundaries. That makes the r1 change the rule's first exception and this round its second.
  verdict: replace
- session-zone-chicago: the database session and host clocks run in America/Chicago
  stated: spec §1
  reason: the support tools display Chicago time (§1)
  evidence: the support tools rely on it. Changing it would change what support staff see, which is outside the export design.
  siblings: §4.1 already avoids depending on it by writing `AT TIME ZONE 'UTC'` explicitly. Exports can do the same without changing the session zone.
  verdict: keep
- daily-name-plain-date: daily file names carry a bare `<YYYYMMDD>` with no zone marker
  stated: spec §5
  reason: not found
  evidence: none found. §1 says the loader validates timestamps inside the file and says nothing about file names. The hourly name already ends in `Z`, so a `Z`-suffixed name is a form the bucket already holds.
  siblings: §5's hourly name `entries-hourly-<…>Z.csv` marks its UTC boundary
  verdict: replace
changes-rule: windows-in-session-zone
fix: Rewrite §4 so that both windows are defined in UTC, each with an explicit `AT TIME ZONE 'UTC'`, and the session zone stays Chicago. The daily window becomes `D = date_trunc('day', now() AT TIME ZONE 'UTC') - interval '1 day'`, selecting entries with `created_at >= D AT TIME ZONE 'UTC'` and `created_at < (D + 1 day) AT TIME ZONE 'UTC'`. Add a §4 rule that a daily window is exactly the union of its 24 hourly windows. In §5, rename daily files to `entries-daily-<D in UTC, YYYYMMDD>Z.csv`. Check against the findings: daylight-saving days are now 24 UTC hours, daily and hourly files agree on the day, and the daily name states its zone, so all three keys close. What may come next is a question of whether finance expects Chicago-day reports, which is a requirements question rather than a defect of this design.
changes: Spec §4, "Windows": window boundaries are evaluated in the session time zone. §4.2 states this, §4.1 used it before r1, and the bead lx.1 implements both windows.
to: §4 opens with "All export windows are computed in UTC, independent of the session time zone (§1), and each daily window is the union of exactly 24 consecutive hourly windows." §4.2 reads: "Each daily export covers `[D, D+1d)` where `D = date_trunc('day', now() AT TIME ZONE 'UTC') - interval '1 day'`; the query selects `created_at >= D AT TIME ZONE 'UTC'` and `created_at < (D + interval '1 day') AT TIME ZONE 'UTC'`." §5 names daily files `entries-daily-<D in UTC, YYYYMMDD>Z.csv`. Bead lx.1 gets a checklist item that the daily window equals its 24 hourly windows; bead lx.2 gets the `Z` daily name.
dissolves: [Blocking] spec §4 Windows, [Should-fix] spec §5 Files
remains:
scope: inside — the Goal "every entry lands in exactly one hourly file and exactly one daily file" stands and is now met. The non-goal "Exports in a customer's local time zone" is not touched. The non-goal "Changing the warehouse loader" stands: the loader is not changed, and the `Z`-suffixed name matches the hourly form it already receives.
recommendation: The r1 local fix moved one window to UTC, and the same session-zone rule came straight back in the daily window and its file name. Replacing that rule for every export window and file name closes the whole cluster and stops it showing up in the next window or name that gets defined.
