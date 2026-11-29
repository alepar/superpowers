decision: redesign
triggers: no-progress, shared-cause, defect-type
summary: The r1 fix moved only the hourly window to UTC and left the decision that export windows follow the session time zone in place for the daily window and its file name. Make UTC the one zone for every export window boundary and file name, and leave the session zone for support display.
pattern: r1 [Blocking] spec §4 Windows was fixed in §4.1 only and came back as r2 [Blocking] spec §4 Windows on §4.2's local-midnight daily window. r2 [Should-fix] spec §5 Files is the same decision showing up in the daily file name: a local day has no zone marker because the day was never defined in UTC. All three come from one choice: "export window boundaries are evaluated in the session time zone (America/Chicago)".
clusters:
- c1: r1 [Blocking] spec §4 Windows, r2 [Blocking] spec §4 Windows, r2 [Should-fix] spec §5 Files | rule: every export window boundary, and the hour or day a file is named for, is computed in UTC with an explicit `AT TIME ZONE 'UTC'` and never in the session time zone. Daily is `[D, D+1d)` with `D = date_trunc('day', now() AT TIME ZONE 'UTC') - interval '1 day'`, selected as `created_at >= D AT TIME ZONE 'UTC' AND created_at < (D + 1d) AT TIME ZONE 'UTC'`. The daily file is `entries-daily-<YYYYMMDD>Z.csv`, matching the hourly `...Z.csv`. The rule also covers any future window or name, such as weekly or backfill, that the roast did not cite.

traced: cluster c1 — the no-progress trigger counts the r1 Blocking key re-confirmed in r2. The r1 fix changed one instance (§4.1) of the owning decision and left §4.2 and §5 standing.
chain:
- Every entry must land in exactly one hourly file and exactly one daily file @ spec.md:5-6 (## Goal)
- The billing hosts and the DB session run in America/Chicago, so a bare `now()` or `date_trunc` resolves local boundaries @ spec.md:17-18 (§1)
- The daily window is `date_trunc('day', now()) - 1 day` to `date_trunc('day', now())` in the session zone, i.e. local midnight to local midnight @ spec.md:42-44 (§4.2)
- At a DST change that local day is 23 or 25 UTC hours long. On every day, entries between local midnight and UTC midnight fall in a daily file whose day differs from the UTC day of their hourly files @ spec.md:42-44 (§4.2), against spec.md:35-37 (§4.1, UTC hours)
- r1 fixed only the hourly window by switching it to explicit UTC, which leaves the hourly and daily windows on different zones @ spec.md:38 ("Changed in r1: the window was the top of a local hour")
- The daily file name `entries-daily-<YYYYMMDD>.csv` has no zone marker because the day is a local day, while the hourly name ends in `Z` @ spec.md:48-49 (§5)
- Tasks lx.1 ("Implement spec §4", daily window) and lx.2 (§5 file naming) would build the local-day behaviour as specified @ tree.json lx.1, lx.2
rules:
- export-window-zone: export window boundaries, and the hour or day a file is named for, are evaluated in the session time zone
  stated: spec §4.2 ("evaluated in the session time zone"), formerly also §4.1 (spec.md:38), and implied by the zone-less daily name in §5
  reason: not found. No section gives a reason for local day boundaries. The only stated reason for the local zone is support-tool display (§1), which concerns how times are shown, not how exports are windowed
  evidence: against: §3 rejects local time for export timestamps because "UTC has no repeated or skipped hours at a daylight-saving change", which is exactly the failure §4.2 has. r1 already replaced this rule for hourly windows. The Goal's "exactly one daily file" fails on DST days under it. The non-goals exclude customer-local-time exports. For: nothing in the spec or task tree says the finance warehouse needs Chicago days
  siblings: §3 timestamps use UTC Z for the loader and DST safety. §4.1 hourly uses explicit `AT TIME ZONE 'UTC'` since r1. §5 hourly name carries `Z`. §4.2 daily and the §5 daily name are the only places still on the session zone
  verdict: replace
- session-zone-chicago: hosts and the DB session time zone stay America/Chicago
  stated: spec §1 (spec.md:17-18)
  reason: the support tools display Chicago time
  evidence: support tooling depends on it. Exports do not need to change it, because §4.1 already gets correct UTC boundaries under a Chicago session through explicit `AT TIME ZONE 'UTC'`. Changing the session zone would hit support tools, which are outside this design
  siblings: §4.1 query (explicit UTC conversion inside a Chicago session) shows exports and session zone can be decoupled per query
  verdict: keep
- utc-timestamps: export timestamps are ISO-8601 UTC with a `Z` suffix
  stated: spec §3 (spec.md:27-29)
  reason: the warehouse loader accepts only that form (§1, docs/warehouse-loader.md), and UTC has no DST gaps
  evidence: the loader rejects anything else (§1). Changing the loader is a non-goal
  siblings: §5 hourly file name already follows the same UTC-Z form
  verdict: keep
- daily-granularity: there is a daily export alongside the hourly one, and each entry lands in exactly one of each
  stated: spec ## Goal (spec.md:5-6)
  reason: the finance warehouse consumes both cadences (Goal)
  evidence: this is the root goal, outside this loop's authority. A UTC day is exactly 24 UTC hourly files, so it satisfies the goal on every day including DST days
  siblings: §4.1 hourly window, which already meets the goal in UTC
  verdict: keep
changes-rule: export-window-zone
fix: Replace export-window-zone with "all export windows and the hour or day in their file names are UTC". Rewrite §4.2 to the UTC day `[D, D+1d)`, where `D = date_trunc('day', now() AT TIME ZONE 'UTC') - interval '1 day'`, with the query bounds converted through `AT TIME ZONE 'UTC'` as in §4.1. Rename the daily file in §5 to `entries-daily-<YYYYMMDD>Z.csv`. State the rule once at the top of §4 so new windows inherit it. Note in §1 that the session zone is for display only and export queries must not rely on it. Update the lx.1 and lx.2 checklists to name UTC daily windows and the `Z` daily name.

changes: the decision that export window boundaries follow the session time zone. It is stated in spec §4.2 ("from local midnight to local midnight … evaluated in the session time zone"), was formerly in §4.1, and carries into the §5 daily file name. Tasks lx.1 and lx.2 implement it.
to: Add a new opening paragraph to §4: "Every export window is a half-open UTC interval, computed with an explicit `AT TIME ZONE 'UTC'` and never from the session time zone (§1 keeps Chicago for support display only)." Replace §4.2 with: "Each daily export covers `[D, D+1d)`, where `D = date_trunc('day', now() AT TIME ZONE 'UTC') - interval '1 day'`, selecting `created_at >= D AT TIME ZONE 'UTC'` and `created_at < (D + interval '1 day') AT TIME ZONE 'UTC'`; a daily file is the union of its 24 hourly windows." Change the §5 daily name to `entries-daily-<D in UTC, YYYYMMDD>Z.csv`. Update the lx.1 and lx.2 checklists to match.
dissolves: [Blocking] spec §4 Windows, [Should-fix] spec §5 Files
remains: none
scope: inside — the Goal "every entry lands in exactly one hourly file and exactly one daily file" stands and is now met on DST days. The non-goals "Exports in a customer's local time zone" and "Changing the warehouse loader" are untouched; the redesign moves further from local time and keeps the loader's UTC-Z form. No goal or non-goal asks for Chicago-day daily files. If finance relies on Chicago business days, that need is unstated, and a human should confirm it.
recommendation: Two rounds of local fixes have moved the same local-zone decision from §4.1 to §4.2 and now to §5. Replacing that decision with one UTC rule for all windows and names settles every open finding and keeps the next window from bringing it back.
