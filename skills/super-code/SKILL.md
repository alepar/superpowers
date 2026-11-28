---
name: super-code
description: Use when executing a beads (`bd`) epic as a work queue — autonomous or interactive. Not for running a hand-written plan file task by task (that is subagent-driven-development) and not for ad-hoc parallel investigation with no shared epic or work queue (that is dispatching-parallel-agents).
---

# super-code

Drive a beads epic to completion: an epic-scoped `bd ready` loop, per-task worktrees off an epic integration branch, single-flight merge-back, and blocker beads for anything that can't proceed — autonomous or interactive. Use the shipped Workflow coordinator when available; otherwise drive the same loop yourself with ordinary subagents (`./coordinator-subagents.md`).

**Core principle:** tasks coordinate only through beads and the integration branch, never through session memory. An interrupted epic resumes from the ledger, not from coordinator memory.

## Unattended runs: when to end your turn

In autonomous mode nobody is watching your turn, and ending it stops the run. Keep working until
the run reaches a terminal state. Don't end a turn to report progress, to announce the next phase,
at a milestone (a Workflow launched, a relaunch done, Finish reached), or with a list of decisions
that don't block you; put status in the same message as your next tool call. A Workflow returning,
a subagent's report, or a sibling skill handing back is not completion: read `stopReason`. Context
is compacted automatically, so a long run is no reason to stop early. A wait (a lock, a slow
child, a quiet Workflow) is not a stop either: while any task is ready or any child is running,
do not end the turn.

End your turn only for:
1. **A question only the user can answer, before launch:** an ambiguous epic scope when no caller
   named the epic, or an operation class the permission check (Pre-flight step 5 in
   `./coordinator-workflow.md`) found not allowed.
2. **A protected resource:** the base-branch merge in `finishing-a-development-branch`.
3. **A risky or destructive action** outside the declared operation classes.
4. **This skill's hard stops:** Finish completed after `stopReason` `root-closed`, `ready-drained`
   or `stalled`, a `closure-unconfirmed` stop (report unresolved tracker closure; preserve the integration
   worktree and never claim completion or automatically merge it), a fourth consecutive outage stop (below), or an
   `integration-blocked` stop whose cause is not yours to clear. When the named stray files are
   your own (a friction-log or run-state append you have not committed), commit them, or check the
   integration branch out again for a detached HEAD, and relaunch; anything else goes to the user.

The following relaunch and monitoring rules apply to Workflow mode. In ordinary-subagent mode you
are the coordinator, so resume from the ledger, beads and git (`./coordinator-subagents.md`).

When the Workflow ends on the agent-budget cap (no return value, no `stopReason`) or with an outage
stop (`ready-unavailable`, `plan-unavailable`, `dispatch-unavailable`), relaunch it yourself (`Workflow({scriptPath:
'<copy>/coordinator.js', args})` — the scratchpad copy you launched, since the Workflow tool refuses
the plugin-cache path (`./coordinator-workflow.md` Pre-flight step 4) — with `resumeFromRunId` and the ledger's `Launch:`
args) without asking. The ledger and `bd ready` carry the recovery; `resumeFromRunId` only replays
calls made before the first concurrent fan-out. Reuse `invocationId` only for this unsettled
resume. A new invocation after a settled return, including a blocked return, gets a fresh token
even within the same `runTag`. Other copies of this rule are pointers here.
Back off outage stops that come in a row with nothing landed between them: by default relaunch the
first at once, the second after about 5 minutes and the third after about 15; after several in a
row, stop and report the outage instead of relaunching.

**A hung Workflow is relaunched the same way.** When no task is in flight and the only running call
(a planner, a ready query) has produced nothing for a long time (30 minutes is the default; allow
longer for a planner on a large epic), stop the Workflow (`TaskStop`) and relaunch it as above,
recording `Slowness: <call> silent <minutes> min, nothing in flight → relaunched`.
The coordinator sets no deadline of its own: a slow planner on a large epic is valid work, and only
the session can see that nothing else is moving. A null or a terminal API error already returns on
its own; this covers a call that never returns.

**One coordinator Workflow per epic.** Two coordinators on one epic race for the same beads,
worktrees and merge lane, so before any relaunch (an outage stop, the budget cap, a hung or a
planned one) make sure no earlier coordinator Workflow for this epic is still running.

**Watch for slowness while it runs.** Whenever you are woken during a run (a notification, a
relaunch, a check-in), read the ledger's newest `Detector:`, `Edge audit:`, `Edge cut:` and
`Recurring blocker:` lines (and, once returned, the `slowness` list). Look for a merge-queue peak
that keeps climbing, idle slots while beads wait on deps, one file held back round after round,
a recurring blocker cause, repeated null retries, or a long tail of mechanical latency. Prefer one
cheap action per check (examples below; anything bigger becomes a friction note), and record it as a `Slowness: <signal> → <action>`
ledger line (and in the friction log):
- tune `config` (`concurrency`, `runtimeSlots`, `hotFileCap`, `efforts`, `edgeAuditCap`) for the
  next relaunch — and when no relaunch is coming, a planned relaunch costs a quiesce, so do it at a
  round boundary and for a persistent signal (one that held for two detector rounds, say), not a
  one-round blip (`./coordinator-workflow.md`'s "Quiesce before a planned relaunch");
- for a file held back across two rounds, file one `Seam contract:` bead (or assign the file to
  one bead) per super-design's §Coverage, for the next round's planner;
- fix a recurring blocker's shared cause once when it is configuration (`mergeCheck`, `sweep`,
  `testPaths`, a setup step) — at the next relaunch;
- otherwise, one friction note naming the pipeline defect.

A watcher must end when the Workflow ends: the Monitor tool or a bounded loop are the defaults; a
backgrounded `tail -f` outlives the run. When the run ends (and at Finish, when this skill owns it), stop every watcher you
started that references the run's paths: the ledger, the integration worktree, a run directory.

By default let the run continue: slowness alone is no reason to re-plan, edit a running task or
stop. Note a signal you cannot act on cheaply and go on. A hung Workflow (above) is the usual
exception; stop or re-plan otherwise only when continuing would waste the run, and say why on a
`Slowness:` line.

**Workflow keepalive (Claude Code only).** While a coordinator or roast Workflow runs, keep one `run_in_background` `sleep 2700` armed. When it fires before the Workflow's notification, take one cheap progress look (the newest ledger lines), refresh the run marker with the same `run-marker register` command the run registered with, and re-arm. Do not re-arm once the Workflow has returned. No idle trigger is known on Codex: there, block on `wait_agent` in 5–10 minute stretches and never poll `list_agents`.

Arm it when you launch or relaunch a coordinator Workflow; it complements the Monitor or bounded-loop watcher and replaces neither; between runs idle compaction behaves as today. Under super-auto the refresh is super-auto's own register command (super-auto §Ending turns in an autonomous run).

**Read rule.** Read only what you need to route work: the ledger through `ledger-digest`; run state through `run-digest` or `run.md`'s fields; child and roast reports through `report-verdict <file>` (verdict, blocking items, path). Plans, specs, source, diffs and full child reports are read by children, never by you to route. Stated in full in `./coordinator-card.md`, which a compaction re-injects.

## Boundary

super-code owns the epic-level machinery and its per-task prompts; it uses
`subagent-driven-development`'s helper scripts but not its Task Loop.

| super-code owns | Uses from `subagent-driven-development` |
|---|---|
| The Workflow coordinator (`./coordinator.js`) or the ordinary-subagent loop (`./coordinator-subagents.md`) | The helper scripts `scripts/task-brief` and `scripts/sdd-workspace`, invoked as `bash <abs path>/scripts/<name>` (a plugin-cache copy may lose its exec bit, and the cwd varies) |
| The per-task pipeline: implementer (workspace setup and `task-brief`, then implementation) → `review-package` → one task review → at most one fix pass → merge — four agents for a clean task | The plan-scoped workspace and ledger header format |
| Its implementer and task-reviewer prompts (`./implementer-prompt.md`, `./task-reviewer-prompt.md`), adapted from SDD's | |
| `./scripts/review-package`: SDD's review package with run records, evidence and vendored trees out of review scope | |
| The epic-scoped `bd ready` loop, refilled to a fixpoint | |
| Sliding-window parallel dispatch (concurrency cap + hot-file cap), mid-round readiness computed from the dependency graph, and early unblock (dependents start at their blocker's implementation) | |
| Per-task worktrees off the epic integration branch + single-flight merge-back | |
| Blocker beads (the escalation currency: notify + quarantine + continue) | |
| Model tiering across the coordinator's roles (below) | |

**Review and test policy.** Each task gets one deliberately light review; detailed code review is
`super-roast`'s job (PR mode), not this skill's. Critical and Important findings get one fix pass,
then the task merges with no re-review; Minor findings go to the ledger. Tests run once per task, in
the implementer step, and only the task-relevant ones; the reviewer checks the reported evidence and
does not re-run them. No tests run per merge; each merge runs only a build-only compile/typecheck on the merged tree (`config.mergeCheck`), which catches cross-branch compile seams no task's own tests can see. Finish runs the full suite once (the sweep), unless the caller owns it (`deferSweep`).

## Trigger rule

Any beads-backed execution. `subagent-driven-development` handles plan-file execution. The moment there is a `bd` epic, super-code runs it — autonomous or interactive, same coordinator.

Select by the calling session's loaded tools, not ToolSearch (which sees only deferred tools).
When `Workflow` is present, run `./coordinator.js` using `./coordinator-workflow.md`. Otherwise,
when ordinary subagent spawn/wait/result tools are present, drive the loop in the calling session
per `./coordinator-subagents.md`, under the same contract and writing the same plan, ledger,
`Merge:`, detector, `Metrics:`, sweep, and final-review artifacts. Record the mechanism at launch
and preserve it on resume. If neither capability exists, report the missing tools to the caller.

## Invocation

A caller supplies these — none are inferable from the repo:

| Input | Meaning |
|---|---|
| `epicId` | the root epic to drain, and **the epic whose closure means this run is done**. It is the root the design used — **never a child narrowed to at execution time**: draining a sub-epic closes the sub-epic and leaves the real root open, so the run can never report completion however much work landed (`super-design`'s §The run's root epic). Its tree is the scope — see `./coordinator-workflow.md`'s Ready phase for how membership is resolved when the `sp:` label is absent |
| `integrationBranch` | conventionally `epic-<epicId>-integration`. A parent caller such as `super-auto` creates the branch and worktree; on a standalone invocation, the calling session creates them during pre-flight. The coordinator never creates a second integration worktree |
| integration worktree | the checkout of `integrationBranch` this skill works in — passed as `integrationWorktree` in the coordinator contract (optional, additive). A caller that created the worktree itself (`super-auto`'s run worktree, any native-tool worktree) **must pass its path**: when omitted, the coordinator derives `.worktrees/<integrationBranch>` with any `/` in the branch name collapsed to `-`, which only matches worktrees created by this skill's own pre-flight convention — a slashed branch like `super-auto/<slug>` makes the derived path wrong by construction for any externally-created worktree (`./coordinator-workflow.md`'s "Coordinator contract") |
| mode | autonomous or interactive — Workflow uses the script; ordinary subagents run the loop by hand (`coordinator-subagents.md`). Mode changes who answers a blocked task, never what gets reviewed |
| who owns the finish | **state it explicitly if the caller owns it.** There is no config flag. Left unsaid, this skill runs its own Finish: it merges the integration branch and deletes the worktree — taking the ledger and the per-task reports with it, which is where a caller's report gets its sources |
| `config.models`, `config.efforts`, `config.concurrency`, `config.runtimeSlots`, `config.hotFileCap`, `config.topUpQueryCap`, `config.edgeAuditCap`, `config.earlyUnblock`, `config.edgeCuts` | optional; see Model tiering and Parallelism below for what they default to and why an explicit map is preferred. Pre-flight resolves `config.runtimeSlots` (the runtime's `min(16, cores-2)` agent slots) |
| `runTag` | optional: the run's tag. `super-auto` passes its own; a standalone pre-flight mints it (`./coordinator-workflow.md`'s "Coordinator contract") |
| `invocationId` | filesystem-safe token owning one review bundle, persisted in `Launch:` before any review output. Mint `inv-$(uuidgen)` at each new invocation; copy the recorded token only for explicit resume of an unsettled invocation. The Workflow script mints when omitted; ordinary dispatch requires the persisted launch field. Keep `runTag` for the enclosing run. |
| `config.contextWindows` | optional: from `context-preflight --json` at pre-flight; the final review reads `finalReview` |
| `config.sweep` | optional: the exact full-suite command Finish runs once against the integration tip, envelope included (`nice`, thread caps — whatever `AGENTS.md` requires of every command). Undeclared, pre-flight resolves the project's full test command into it, so the `Launch:` line records it. The sweep always runs when work landed (`./coordinator-workflow.md`'s "Finish"). There is no per-merge gate; a `config.gate` is ignored with a log line |
| `config.mergeCheck` | optional: the exact BUILD-ONLY command (compile/typecheck, envelope included — `cargo check --all-targets`, `tsc --noEmit`, `go build ./...`) the merge agent runs on the merged tree at every serial merge. **Never a test command.** Undeclared, pre-flight resolves the project's build/typecheck step into it, or `'none'` when the project has none (then no check runs); the `Launch:` line records which. It covers every build configuration the CI matrix compiles (Cargo: at least default features and `--all-features`), since one configuration alone misses breaks in the others. A failing check gets one merge-check fix (the task's one seam fix) and a scoped review of it, then re-runs; still failing → the blocker path |
| `processRoots` | optional: absolute paths the caller owns for this run (e.g. `super-auto`'s run directory), added to the Finish process sweep's roots. Never a shared location: every process referencing a root is stopped |
| `deferSweep` | optional: `true` when the caller runs the full-suite sweep itself (`super-auto` does, after its fix loop). Finish skips the sweep, the final review is told it was deferred, and `sweep` returns `SWEEP DEFERRED (caller-owned)` |
| `config.testPaths` | optional, additive: an array of git pathspecs that **replaces** the default test-file pathspec list wholesale for the `Test changes` check the task review and the seam review run. An empty array is rejected at pre-flight (defaults retained, a warning logged) rather than silently disabling the check Pre-flight warns when the pathspecs match no tracked file (inline tests, e.g. Rust `#[cfg(test)]`): declare it for such projects |
| `config.sweepBaseline` | optional: `true` runs the sweep once at the starting tip too, and the Finish sweep names what fails now but did not at the start. Off by default; ignored under `deferSweep` |
| standing authorisation | the operation classes every dispatched agent will run — worktree add/remove, rebase, `merge --no-ff`, `branch -D`, `bd create`/`close`/`comment` (plus `bd dep`/`update` under `config.edgeCuts: 'apply-safe'`), the project's setup step, build/typecheck (`mergeCheck`) and test commands — must be allowed before launch. Pre-flight step 5 probes each one side-effect-free. A refusal mid-run is not recoverable by any agent: the task is quarantined for the run with a `BLOCKED-AUTH` ledger line and reported as untested scope |

It returns six buckets — `completed`, `escalated`, `pendingRetry`, `parked`, `stalled`, `review` —
covering **the epic's whole tree as of return, not only the tasks this invocation dispatched** (a
resumed epic's previously-closed tasks appear in `completed`) — **plus the ledger path** inside the
integration worktree, because a caller's report cites ledger completion lines and no other channel
names where they live.
Every task lands in exactly one of the first four; `parked` is a modifier on `completed` (merged
with a Critical/Important review finding the fix pass declined, reason on the ledger), not a fifth
outcome. A caller that records run state records
these verbatim. The return also carries **`stopReason`** — `root-closed` (the one true
completion), `ready-drained` (empty ready set, root still open: quarantined blockers remain),
`stalled` (no-progress guard), `integration-blocked` (a merge found the integration worktree dirty
or off its branch: the merge lane was held for the rest of the run, no blocker beads filed, the
held tasks left for a relaunch), or `closure-unconfirmed` (confirmed merged code whose task, review or resolved blocker closure
could not be confirmed; preserve the integration worktree and report the unresolved IDs), or
`ready-unavailable` / `plan-unavailable` / `dispatch-unavailable` (infrastructure outage:
the `bd ready` or planner dispatch, or most of a no-progress round's work dispatches, kept dying on terminal API errors; a clean round-boundary stop). These degraded stops are **never**
completion — never treat a stop as "done" without checking `stopReason`
(`./coordinator-workflow.md`'s "Null dispatch policy"). Additive fields: **`closureUnconfirmed`** — reported landing IDs with unresolved tracker closure, kept out of
`completed`; verified merged code still receives the Finish sweep/review — **`authRefused`** —
tasks quarantined because the harness permission layer refused their commands (also in
`escalated`); a caller's report lists them as untested scope — **`sweep`**, the full-suite
sweep's one-line result, starting with the tip SHA it measured, whenever work landed
(`MEASUREMENT INVALID: …`, `SWEEP UNAVAILABLE …` or `SWEEP DEFERRED (caller-owned)` mean the branch
is unmeasured here, not green) —
**`reviewPath`** — the absolute path of the full final-review file `<workspace>/final-review-<invocationId>.md`,
non-null only when that file was written (null when no work landed or the final review returned null);
`review` is that review's one verdict line (`ready`, `not ready (…)`, `no work landed`, or
`FINAL REVIEW UNAVAILABLE …`), not its body; route from the file through `scripts/report-verdict` (§Read rule) —
**`worktreesKept`**, worktrees and temporary roots the Finish sweep retained for uncommitted
or unmerged work, or because surviving, unknown or deliberately kept processes still need them —
**`processSweep`**, `{ stopped, survived, unknown, kept }`: verified termination, verified survivors,
unavailable or unverified inspection/termination, and deliberate preservation (including interactive
terminal hosts). Ownership covers processes whose cwd, executable or HOME/TMPDIR is under a task
worktree, the run temp root or the caller's `processRoots`, or an orphan with an argument there.
A caller's report carries each outcome and every retained resource; empty survivor arrays alone
cannot establish verified cleanup — **`humanActions`**, what a human should do: cleanup a task could not do because the permission layer refused it (the task still landed), and each precondition the run could not repair — a failed workspace setup or a review that did not happen twice — whose task is quarantined this run (also in `escalated`) and retried by the next run once it is done — **`slowness`**, the slowness signals the coordinator noticed and what it did about each (hot-file
cap raises, a graph-bound audit, edge cuts applied or left for an operator, a merge backlog, a
recurring blocker); and **`metrics`**, an array of exactly four `Metrics:` ledger-line strings (merge/rebase/seam/
check-failure counts; completion kinds, with early dispatches and cancellations; fix-pass outcomes; and a ledger-check cross-checking the merge count
against `completed.size`), written unconditionally at Finish, before the final review
(`./coordinator-workflow.md`'s "Finish").

Review bundle output requires confirmed launch persistence (`appended: true`); a failed identity
write leaves an explicit review gap and `reviewPath: null`. Retain settled final, cluster, `.diff`
and assembled artifacts under their original invocation identity.

## Worktree topology

Per-task worktrees branch from the epic integration branch (not from `main`, not from a plan-file branch); on pass, each is merged back into the integration branch through the **single-flight merge queue** — exactly one merge in flight, in completion order except that a task its stacked or bounced dependents wait on goes first, enqueued the instant a task's own chain ends (a `bd ready` batch is mutually independent, so within-round order carries no dependency meaning). New ready tasks branch from the updated integration branch, so dependents inherit prior work. Before reporting, an unstacked implementer rebases its committed work onto the current integration tip and re-runs its tests if the tip moved, so its review, its merge's seam check and any task stacked on it start from current code. The merge rebases first; when the rebase lands the task on sibling commits that touched the **same files**, one scoped **seam review** of the rebased branch runs before the merge (and at most one fix) — the task review approved the task against a base the branch has since left. The merge agent runs no suite; resolving a rebase conflict, it may run the tests the conflicted files touch. The integration worktree must be clean before merging, the merge must exit 0 and leave a `MERGE_HEAD`, and only then does the merge agent run the build-only `config.mergeCheck` on the merged tree before committing the merge. A failing check — usually another task's code still using a signature this task changed, in a file this task never touched — gets one scoped merge-check fix and a review of it, then the check re-runs; this counts as the task's one seam fix. Every merge attempt — success or the blocker-bead failure path — gets one `Merge: <id> — rebase <clean | conflict: N files> · seam-review <none | cleared | fixed> · check <pass | fail→fixed | fail | none>` ledger line (trailing ` → blocker` on the failure path, ` → auth-refused` when the permission layer refused the merge agent's commands); on success the merge agent writes it, with the completion line, as its dispatch's last step, so the queue never waits on a ledger dispatch; see `./coordinator-workflow.md`'s "Serial merge-back". A task's temp state lives in a short per-task root, `/tmp/sp-<hash of the integration worktree>/<task id>` (`TMPDIR`, temp homes, sockets) — never in a nested worktree, whose path alone can exceed macOS's 104-byte socket-path limit — and is removed with the worktree; and its implementer and fixer check for leaked processes after every test run and stop their own background processes before returning. A finished task's processes are stopped before its bead closes, and its worktree goes in the same merge dispatch, right after the merge and bead close: `./scripts/remove-task-worktree` stops the processes belonging to it (`./scripts/stop-run-processes`: cwd, executable, arguments or HOME/TMPDIR under the worktree, plus their children), then runs `git worktree remove` and `git branch -d` — never forced, and it keeps anything uncommitted or unmerged. A split task keeps its branch until the Finish sweep, which removes whatever the per-task cleanup missed and returns what it kept as `worktreesKept`, then stops every remaining run process under the task worktrees, the run temp root (`.superpowers/sdd/<epic>-plan/tmp/`) and the caller's `processRoots`, and returns them as `processSweep`. Only merge work rides the queue: blocked, permission-refused and already-merged tasks are handled where their chain ends, and a failed merge releases the queue before its triage. **Early unblock** (`config.earlyUnblock`, default on): a task with open in-tree dependents is split when its implementer reports a commit — `scripts/review-bead split` creates a `review: <id>` bead (label `sp:review`, blocked by the task) and closes the task bead, so the review, fix and merge continue under the review bead, which the merge closes. Its dependents start right then, each cut from the integration branch with the task's branch merged in (a `stack: <id>` commit, its base), and each enqueues its merge only after that task merged, rebasing only its own commits (`--onto`). A stack parent that does not merge cancels the tasks stacked on it: their worktrees are discarded and they start again once it is implemented again; a terminal failure also reopens its task bead so bd blocks them again. A fresh task worktree is not "isolated" until its tests import its own code: the implementer's workspace setup runs the project's setup there before it implements, and returns `SETUP_FAILED` when an editable install or workspace link still resolves to another checkout (a system toolchain is fine). Full three-layer topology (user's worktree / integration worktree / per-task worktrees) and the Workflow-coordinated procedure: `./coordinator-workflow.md`.

## Model tiering

Every role below has a tier; a caller may override any of them via `config.models` — least powerful model that can handle the judgment the role requires. The table is the source of truth for the count; do not restate it as a number in prose:

| Role | Model | Why |
|---|---|---|
| `planner` | opus | Materializes `<epicId>-plan.md` from the beads tree once per epic (judgment: dependency ordering, `filesTouched` extraction, ordinal assignment) |
| `triage` | opus | RESOLVE vs ESCALATE on a blocker bead, and the dependency-edge audit's change judgment |
| `finalReview` | opus | Whole-epic review against the integration branch before hand-off |
| `implementer` | sonnet | Per-task workspace setup and implementation (one dispatch), the fix pass, and the seam fix |
| `reviewer` | sonnet | The per-task review, the seam review, and the merge agent |
| `mechanical` | sonnet | Deterministic, no-improvisation dispatches that carry no judgment: `bd ready` queries, notifications, recording a clarification, ledger reads/appends, the sweep, filing a blocker bead once BLOCKED has already been decided, the epic-closure fixpoint (`./scripts/close-in-tree-epics`), the early-unblock bookkeeping (`./scripts/review-bead` split and reopen, discarding a cancelled task's worktree), and applying an edge audit's safe cuts after re-checking them |

`mechanical` and `triage` are deliberately separate: `triage` names the opus judgment calls; `mechanical` is everything with a fully-specified procedure. A `config.models.fixEscalation` key from older callers is ignored (there are no escalation rounds).

Reasoning effort follows the same split, passed beside the model on every dispatch: `mechanical` runs at `low`; `planner`, `triage` and `finalReview` at `high`; `implementer` and `reviewer` inherit the session's effort. `config.efforts` overrides any role (e.g. `{ mechanical: 'medium' }`).

## Parallelism

**`subagent-driven-development`'s "Never dispatch multiple implementation subagents in parallel
(conflicts)" does not apply here.** That rule is correct for SDD, where every task shares one
working tree. Here each task gets its own worktree off the integration branch, so concurrent
implementers cannot collide on disk, and merges stay serial.

In Workflow mode, **dispatch is not gated on file overlap, and rounds do not gate refill.**
Every ready task dispatches as soon as a slot frees, bounded by `min(config.concurrency, config.runtimeSlots - 2)` (concurrency defaults to 16;
pre-flight resolves `runtimeSlots`, the Workflow runtime's `min(16, cores-2)` agent slots, which
queue every call over them in one shared queue — the two kept free stop merges and top-ups from
queueing behind implementers, so every admitted chain is a running agent) as a **sliding window** — never as batches with
barriers between them — and each task's integration joins a **single-flight merge queue the
instant its own chain ends**, draining in completion order while siblings still run, except that
a task whose stacked or bounced dependents wait on its landing merges first. Exactly one merge
touches the integration branch at any moment, guaranteed by a single queue worker, not batching.
The ordinary-subagent loop follows the same window, merge and early-unblock rules
(`./coordinator-subagents.md`).

`filesTouched` (from the planner's per-task mapping) survives as one scheduling constraint: at
most `config.hotFileCap` (default 3) in-flight tasks may declare the same file, which bounds
worst-case rebase churn on a shared barrel/index/registry without collapsing the frontier. A task
with no declared files dispatches normally — isolation makes dispatch-time collision impossible.
**Mid-round readiness is computed from the graph.** The planner copies each open bead's in-tree
leaf blockers (`deps`) and an `opaque` flag (an epic-level or out-of-tree blocker, a hand claim)
from `./scripts/tree-deps` onto its mapping row; each landing runs `readyFromGraph()` in JS and
dispatches every bead whose blockers have all landed into the same round's window — no agent spent,
so dependents overlap the merge drain instead of waiting for the next round. Only where JS cannot
see readiness (no `deps` rows, or a waiting opaque row) does a landing fire the `bd ready` top-up
(an epic-close pass, then a ready re-query). **Early unblock** goes one step further: a task with
open dependents counts as landed for them at its implementation, not its merge (see Worktree
topology) — the depth of a dependency chain, not the cap, is the usual ceiling, and this takes the
review, fix and merge wait off every link.
The round head is overlapped too: Close and Ready dispatch concurrently (with one post-closure
re-check when Close closed in-tree epics), the opus planner is skipped on rounds whose ready ids
are all already mapped, an invocation's first round plans only its ready ids before dispatching
them (a second planner maps the rest of the tree beside them), and a RESOLVE-triaged blocker
retries within the round it was triaged in.
A `Seam contract:` bead (super-design's §Coverage) legitimately declares files on **both** sides
of its boundary — that is its job, not over-declaration; it merges before its dependents by
construction, so its span never contends with them.

**Serialization is a cost, and it has a detector.** Every round the coordinator logs
effective parallelism against the cap (`parallelism: N ready · cap C · peak in-flight P`) with
hot-file deferrals named per file, and points at the cause when it degrades: over-declared
`filesTouched` (`./planner-prompt.md`), dependency edges encoding narrative order rather than
genuine blocking (`super-design`'s §Decomposition), or one shared file — a barrel, an index, a
registry — that every task touches and that should be split or assigned to a single task.
A ready set that stays small against many open beads has one more cause the leaf graph cannot
show: an **epic-level edge** — `bd ready` honors epic→epic blocking, so a leaf whose own deps
are all closed can still be refused for days (measured: 11.4 days on one leaf). When ready looks
starved, check the open leaves' ancestor epics for blocking deps (`bd show <epic> --json`); a
whole-epic gate whose dependents really need specific leaves is a design defect — narrow it to
leaf-level edges (super-design's fifth edge rule) rather than waiting it out.
The detector line is persisted to the ledger every round (`Detector: round N — …`), so a run's
parallelism is recoverable after the fact — and a round with no line is *unmeasured*, not clean.
The line also carries the merge queue's peak, idle slots, and rows still waiting on deps.
**In Workflow mode, the coordinator acts on cheap fixes itself** and returns each signal and action as `slowness`:
a file that holds back two tasks while a slot is free gets its hot-file cap raised by one for the
round; a merge-queue peak of 3 or more, and a recurring blocker cause, are flagged.
**Depth, not width, is the usual ceiling** — measured: 1.00 agents per bead in flight over two
hours, and raising a cap 4 → 14 bought 1.5×, not 3.5×. So the coordinator starts an **edge
audit** in the background (`config.edgeAuditCap`, default 3 per invocation) as soon as the graph
is known to be graph-bound (achievable width under half the cap), or after two rounds with the
frontier under the cap. It measures with super-design's `graph-shape` (`./scripts/tree-shape`)
and judges candidate edges by super-design's `graph-pass-prompt.md`. With `config.edgeCuts:
'apply-safe'` (autonomous runs pass it) the safe-class changes are re-checked and applied mid-run,
each on an `Edge cut:` ledger line; everything else, and every change in an interactive run, is
left for an operator. Three audits on one run took the critical path 16 → 11 → 9 → 8 rounds.
The ordinary-subagent loop does not run this optional background edge audit;
`config.edgeCuts` and `config.edgeAuditCap` have no effect there.
Rationale, measured evidence, and counter-evidence for the Workflow dispatch model:
`./coordinator-workflow.md`'s Implement-phase relaxation comment.

## Red Flags

**Never:**
- Edit `skills/subagent-driven-development/` — it must stay byte-identical to upstream. Adapt this skill's own `./implementer-prompt.md` / `./task-reviewer-prompt.md` instead.
- Query `bd ready` and trust its output as scoped to this epic without either the `--label
  sp:<epicId>` fast path or, when that comes up empty, the structural parent-child fallback filter
  (`./scripts/ready-in-tree`, which filters through `./scripts/epic-tree`) — bare `bd ready` is
  repo-global and epic-inclusive, and an empty labelled result does not by itself mean the tree has
  no ready work (the label only exists on trees `super-design` created).
- Treat an empty ready set as run completion — completion is the root epic (`epicId`) closed; an empty set with the root still open means the remaining work is quarantined blockers, not done.
- Silently drop a blocked task — file a blocker bead (notify + quarantine + continue; the run never hard-stops on one stuck task).
- Give a task a second substantive review or a second fix pass — one valid task review, at most one task fix pass (Critical/Important only), then merge. An INVALID review did not complete the review and gets only the bounded evidence retry in the coordinator contract.
- Merge a task whose review verdict is anything but `CLEAN` without its fix pass — an unrecognized verdict gets the fix pass, never a silent merge.
- Run tests at merge time — no per-merge tests; the merge runs only the build-only `mergeCheck`. The implementer's reported run is the task's evidence, and Finish's sweep is the branch's, so by default a reviewer or merge agent trusts that evidence rather than re-running it; a re-run is for evidence that conflicts.
- Merge into a dirty or detached integration worktree (the lane is held run-wide, never triaged per task), or accept `merged`/`check pass` from a merge agent that reports no `mergeExit` 0 and `MERGE_HEAD` — a refused or no-op merge is a failure, never a pass on an unchanged tree. The merge agent may remove only byte-identical untracked copies of files the merge brings in, and lists them on the ledger.
- Give a write-capable task agent a write path outside its own task worktree (other than the named plan-workspace files) — integration-worktree paths appear in task dispatches only as read-only references. A stray file there blocks every later merge.
- Declare a test command as `config.mergeCheck`, or let the merge agent edit code or tests to make a failing check pass — a failing check gets exactly one scoped merge-check fix plus its review; still failing is a blocker bead.
- Leave a task's background process running after the task ends (a test daemon, a private server, a `tail -f`), or stop any process that references none of the run's roots — `./scripts/stop-run-processes` matches only processes under a task worktree, the run temp root or a caller's `processRoots`, never by name.
- Leave a merged task's worktree behind, or remove one with `--force` / `git branch -D` outside a cancelled task's discard — run `./scripts/remove-task-worktree`, which stops the worktree's processes first and keeps uncommitted or unmerged work.
- Run two merges into the integration branch concurrently, or let anything bypass the single-flight merge queue — exactly one merge in flight, ever, is the invariant that makes concurrent implementers safe.
- Enqueue a stacked task's merge before every task it was stacked on has merged, or rebase it without `--onto` its stacked base — its branch carries those tasks' pre-review commits, which must never be replayed.
- Treat a closed task bead as merged when its `review: <id>` bead is still open, or plan or dispatch a review bead as work — it is bookkeeping for a task already implemented, and its open state is what says the merge has not landed.
- Put anything but merge work on that queue — blocker triage, notifications, already-merged closes and ledger appends run beside it; the one serial lane is the critical path, and each extra agent on it delays every later merge.
- Hold completed tasks' merges behind a batch or round barrier — each task's integration is enqueued the instant its own chain ends; a straggler must never block its finished siblings from merging.
- Exceed `config.hotFileCap` concurrently-dispatched tasks declaring the same file, beyond the coordinator's one-step raise for a file holding back two tasks while a slot is free — overlap is allowed, unbounded hot-file pile-ups are not.
- Apply a discretionary edge cut mid-run outside super-design's safe class, or in a run without `config.edgeCuts: 'apply-safe'` — unsafe and interactive-run cuts are an operator's call. Planner-discovered missing dependency edges are required scheduling facts and use their separate add-and-hold route.
- Review a task whose implementer reported no `base`, or one whose workspace setup returned `SETUP_FAILED` — `base` is what `review-package` diffs from, and a failed setup is a precondition hold (a human action, not triage).
- Hold an invocation's first implementers until the whole tree is planned, by default — the ready ids are planned first and start at once (throughput); the rest is mapped beside them.
- Patch `scripts/task-brief` to accept bead ids directly, or collapse the ordinal ↔ bead-id mapping — SDD's `task-brief` only matches integer `## Task <N>` headings, not bead ids.
- Treat a null `agent()` result as a result — the Workflow runtime returns null when a subagent dies on a terminal API error after retries, and every dispatch class has its own explicit null semantic (`./coordinator-workflow.md`'s "Null dispatch policy"); most defaults fabricate success (a null merge is not a failed merge, a null ready query is not an empty ready set, a null close-epics never closed the root).
- File a blocker bead with anything besides the bare `blocker` label — an `sp:` label or a `--parent` makes the escalation record reachable as work and starts a self-sustaining blocker-filing loop (one new bead per round, reproduced live).
- Dispatch a reviewer without [BRIEF_FILE]/[REPORT_FILE]/[DIFF_FILE]/[REVIEW_FILE] filled with absolute, integration-workspace paths — a reviewer without the implementer's report reviews blind, and a fixer without the review file fixes blind.

## Friction log & upstream feedback

When a Workflow run returns with a `stopReason`, record its run profile (`./scripts/run-profile`, per `./coordinator-workflow.md`'s Finish; in ordinary-subagent mode, per `./coordinator-subagents.md`'s) on the ledger before any upstream-feedback analysis, which reads those `Profile:` lines.

Throughout a run, append friction events (defects hit, workarounds, guidance that read wrong, visible stalls) to the enclosing run's friction log — `<workspace>/friction.md` beside the ledger when this skill is the outermost invocation — per `superpowers:upstream-feedback`'s format, the moment they happen. When this skill is the outermost invocation and owns its own Finish, invoke `superpowers:upstream-feedback` after the final review; when a caller owns the finish, only append — the caller's own hook runs the analysis. **When nested under a caller** (e.g. `super-auto`'s phase 3), append to the friction-log path the caller passed — `super-auto` passes a git-ignored pending file in this skill's workspace, since an uncommitted append to a tracked file in the integration worktree holds every merge (`integration-blocked`). **When no path was passed**, put the friction in your report instead of appending: a nested invocation has no committed directory of its own, and an invented location in the integration worktree would hold every merge.

## Reference

- `./coordinator-workflow.md` — full Workflow-coordinated autonomous procedure: coordinator contract, the coordinator loop, plan materialization, per-task pipeline, serial merge-back, the blocker-bead path, finish. Its "Known limitations" section lists real, shipped gaps — read it before assuming any of them already work. Validation is dryRun/replay-based (`tests/super-code/test-coordinator-replay.sh` — replays the recorded scenarios plus null-injection and prompt-text checks no dryRun can express); anything beyond what that harness asserts is live-run territory. Its "Finish" section documents a caller-owned-finish mode: a caller may keep the merge-and-cleanup hand-off for itself, in which case the coordinator stops after its final review and leaves the integration worktree and ledger intact.
- `./coordinator-subagents.md` — the ordinary-subagent loop, used when Workflow is absent: the calling session drives the epic by hand under `coordinator-workflow.md`'s contract, keeping the `Launch:` line, ledger outcomes and dispatch names that resume and `run-profile` read.
- `./coordinator.js` — the canonical Workflow script, launched by `scriptPath` from a scratchpad copy (the Workflow tool refuses plugin-cache paths); the procedure and its dryRun baselines are in `./coordinator-workflow.md`.
- `./planner-prompt.md` — dispatch the per-epic planner (opus) that materializes `<epicId>-plan.md` from the beads tree.
- `./implementer-prompt.md` — the implementer's brief (sonnet): workspace setup, implementation, and the fix pass.
- `./task-reviewer-prompt.md` — the per-task reviewer's brief (sonnet).
- `./triage-prompt.md` — dispatch the blocker triage agent (opus): RESOLVE vs ESCALATE.
- `./scripts/stop-run-processes` — `bash` helper that finds (`--check`) or stops this user's processes belonging to given roots: cwd, executable, or exactly `HOME=`/`TMPDIR=` under a root, or (orphans reparented to PID 1 only) an argument path under a root. It never expands to a match's children or parents, never stops a process holding or hosting an interactive terminal (reported `kept:`), and refuses a root that holds a worktree with worktrees nested under it (an epic/integration or main checkout) or contains the caller's working directory. Never PID 1, its own process tree, or anything that references no root.
- `./scripts/remove-task-worktree` — `bash` helper that stops a finished task's processes and removes its worktree and branch, keeping uncommitted or unmerged work (`--keep-branch`, `--discard` for a cancelled task, `--sweep` for the Finish backstop; `--tmp` also removes the task's or run's short temp root once its worktree is gone).
- `./scripts/already-merged` — `bash` helper that answers whether a task already landed on the integration branch (by its branch, its tip, its landing merge, or a deleted branch's merge subject); `--landed` lists the task merges git holds, for Resume.
- `./scripts/ledger-digest` — reduces the ledger to its `Merge:`, `Human action:` and `Edge add:` lines and `Task` state tokens; the Resume and Metrics ledger reads echo it instead of the whole file.
- `./scripts/run-profile` — after a run, the per-bead timing profile from the harness's session files (a Workflow run's journal and agent transcripts; in ordinary-subagent mode, the Codex rollouts or Claude Code subagent transcripts, with outcomes from the ledger and the graph from `bd`): graph shape, the realized critical path and its bottleneck bead, wait causes, merge-lane load and conflict files, and modelled what-ifs, as ledger-ready `Profile:` lines plus `--out` Markdown and JSON; `--summarize` aggregates saved profiles into `Baseline:` lines. Its context pass adds, before `Profile: unmeasured`, a `Profile: context` run summary (agents measured, peak≥80%, compactions by cause — cap, early, idle, manual — and the coordinator's peak) and up to ten `Profile: context agent` lines (each agent that compacted or peaked at 50% or more of its window: peak, window, peak %, first request, compactions by cause); `--context-only` with `--session <session.jsonl>`, `--workflow`, `--subagents` or `--codex` prints only those lines for any session, with no epic, ledger or `bd`, and `--context-window <N>` sets the window for every Claude agent. Needs `node`.
- `./scripts/epic-tree`, `./scripts/ready-in-tree`, `./scripts/close-in-tree-epics`, `./scripts/tree-shape`, `./scripts/tree-deps`, `./scripts/review-bead` — `bash` helpers for structural tree membership, the epic-scoped ready query (work and ready review beads, apart), the in-tree epic-closure fixpoint, the edge audit's graph numbers (super-design's `graph-shape` over the open tree), each open bead's leaf blockers for graph readiness, and the early-unblock split and its undo. They parse `bd` JSON with `jq` when it is installed; without it they print a `JQ_UNAVAILABLE:` line telling the agent how to compute the same result by hand.
- `./trigger-micro-test.md` — the frontmatter description's probe set; re-run it before changing the description. Maintenance-only, deliberately outside this file.
- `./MAINTENANCE.md` — history and long-form rationale behind the coordinator's design choices. Maintenance-only; not read at run time.
