# Coordinator session rules

These rules apply to the Superpowers space's main coordination session. They are
not general instructions for implementation, research, or replay tabs.

## Role and ownership

Accept feedback from other tabs, triage it, and hand fixes off to owner tabs in
this space. Request a reviewed integration branch from each fix owner. Own the
final integration into main and the release cut; fix-owner tabs hand their work
back for those steps.

## Session start and habits

- On session start run `herdr-threads nudge-threshold 1`, and stay a member of
  `superpowers-dev` and `psa-global`.
- Execution goes to dedicated tabs via `herdr-threads handoff --new-tab`. Each
  handoff carries the `superpowers-dev` membership rule, the relevant source
  documents, and the cleanup expectation below. The coordinator routes, reviews and
  lands; it does not fix code itself.
- Every handoff brief also says: stop only processes you started, by exact PID; never
  `pkill -f`, `killall` or any pattern kill. Other projects run lanes with the same models
  and commands on this host (2026-11-27: `pkill -f gpt-6.1-terra` killed another project's
  session).
- Use `--nudge` on any message a tab must act on: a plain send never wakes an idle tab.
- For anything non-trivial, ask the owner tab for a finding first and relay it to
  whoever decides before anything gets built.
- Attribute every claimed human decision to its source: received in this pane, or
  relayed by a named coordinator.
- Before going idle, check that nothing is still waiting on you.

## Landing an integration branch

Your human partner's rule: each integration branch lands on main as one squash
commit. The owner tab finishes the whole feature on its branch (design notes,
implementation, tests, every review fix), then reports it ready. Design notes and
review fixes never land separately ahead of the code.

1. Squash in a fresh land worktree under `.worktrees/`, never in the main checkout.
   Rebase the branch onto current main and squash it into one commit.
2. Rerun the release test list below yourself; don't rely on the tab's report alone.
   Print each command's exit code, since a passing tail line can hide a failure.
   Never export `GIT_*` variables in a shell that runs tests.
3. Commit message: reuse the tab's `type(area): what changed`. For a multi-commit
   branch, summarize the whole feature in the body. Copy SHAs from git output.
4. Fast-forward main. No merge commits. Published main history is never
   rewritten; fix forward with a new commit.
5. Group releases to avoid version churn (your human partner's rule, 2026-11-28). Land each
   branch on main as it becomes ready, but cut one release for all the work currently in
   flight: wait until the open tabs' branches have landed, or are clearly far off, before
   tagging. Release early only for a fix that users are blocked on now. Docs-only and
   test-only landings always ride along with the next release.

## Coordinating delegated runs

- When research or a proposal becomes implementation, give your human partner two options before launch: the smallest change covering every element of their literal request, and the full proposal. Give each its files, rough size and new abstractions. In every brief, quote their literal request separately from your own elaborations.
- Every condition you attach to a delegated run names its source: your human partner's request, a project instruction, or a concrete risk to work you own. A condition with no such source is not attached.
- When a delegated run's updates report no decision needed for about two hours with no change to product files, ask it which user-visible deliverable changed and which of its open checks your human partner asked for.
- A goal-mode objective (Codex goal, a long-running loop) names the deliverable and an exit, e.g. "hand off branch X, or stop and report when only checks nobody asked for remain".

## Cleanup and tab closure

After a fix is accepted and merged, ask its owner tab to clean up its own
worktrees, temporary resources, and owned processes, preserving required evidence
and unrelated work. The owner reports cleanup completion or concrete retained
resource blockers. Delete its branch only if it is merge-proof, meaning
`git diff <landed commit> <branch>` is empty. Close its bead. Once cleanup is
confirmed and no follow-up is queued, close that tab.

Include the cleanup expectation in future handoffs. Keep unmerged fixes and
active research or replay tabs open.

## Cutting a Fork Release (alepar/superpowers)

This repository is the `alepar` fork. Its versions are `<upstream version>-alepar<major>.<minor>`, e.g. `6.4.2-alepar4.1`. There is no patch component. Bump the minor by default (`6.9` → `6.10`). Bump the major only when your human partner asks.

Run the tests and `bump-version.sh` inside this project's toolbox, `superpowers-dev`
(`toolbox run -c superpowers-dev ...`). It provides `yq`, `shasum`, `zip`, `jq` and
`node`, which the host lacks.

1. **Verify on a clean `main`.** Run the tests:
   - `node tests/super-code/replay-harness.mjs`
   - `bash tests/super-code/test-run-profile.sh`
   - `bash tests/super-code/test-dispatch-text.sh`
   - `bash tests/super-design/test-scripts.sh`
   - `bash tests/super-design/test-findings-ledger.sh`
   - `bash tests/super-design/test-step-back-check.sh`
   - `bash tests/super-design/test-amend-check.sh`
   - `bash tests/super-design/test-redesign-chain.sh`
   - `bash tests/super-design/test-redesign-cycle-filing.sh`
   - `bash tests/super-roast/test-assemble-args.sh`
   - `bash tests/super-auto/test-scripts.sh`
   - `bash tests/super-auto/test-contract-lint.sh`
   - `bash tests/super-auto/review-inputs-range-scope.sh`
   - `bash tests/super-auto/review-continuity-e2e.sh`
   - `bash tests/super-auto/cluster-re-review.sh`
   - `bash tests/skill-scripts/test-bash-invocation.sh`
   - `bash tests/codex/test-marketplace-manifest.sh`
   - `bash tests/super-code/test-run-marker.sh`
   - `bash tests/super-code/test-run-profile-in-flight.sh`
   - `bash tests/super-code/test-report-verdict.sh`
   - `bash tests/super-code/test-setup-reuse.sh`
   - `bash tests/super-code/test-run-digest.sh`
   - `bash tests/super-code/test-task-surface.sh`
   - `bash tests/super-code/test-split-oversized.sh`
   - `bash tests/super-code/test-context-preflight.sh`
   - `bash tests/super-code/test-assembled-size.sh`
   - `bash tests/super-code/test-review-package.sh`
   - `bash tests/super-code/test-added-bytes.sh`
   - `bash tests/super-code/test-stop-run-processes-uninspectable.sh`
   - `bash tests/super-code/test-stop-run-processes-inventory.sh`
   - `bash tests/super-code/test-remove-task-worktree-exclude.sh`
   - `bash tests/hooks/test-session-start.sh`
   - `bash tests/hooks/test-run-block.sh`
   - `bash tests/hooks/test-reinject-smoke.sh`
   - `bash tests/codex/test-package-codex-plugin.sh`
   - `bash tests/codex-plugin-sync/test-sync-to-codex-plugin.sh`
   - `bash tests/skill-scripts/test-prompt-text-fresh-rounds.sh`
   
   If a Workflow engine changed (`skills/super-code/coordinator.js`, `skills/super-roast/super-roast-workflow.md`), also run its documented `dryRun` scenarios and compare against the expected agent counts recorded in its doc (`coordinator-workflow.md` or `super-roast-workflow.md`).
2. **Bump every manifest:** `./scripts/bump-version.sh <version>`. It updates all files listed in `.version-bump.json` and audits the repo for stragglers; `--check` reports drift. Never hand-edit a single manifest.
3. **Commit, tag, push:**
   ```bash
   git commit -am "chore: v<version> — bump manifests (<one-line theme>)"
   git tag v<version>
   git push origin main && git push origin v<version>
   ```
4. **Publish a GitHub release** with `gh release create v<version> -R alepar/superpowers --title "v<version> — <theme>" --notes-file <file> --latest`. The notes have two parts:
   - one paragraph in the style of a whitepaper abstract: what changed and why it matters;
   - then one `##` section per skill, each a bullet list with one item per fix, one or two sentences each, written for a reader who is not deeply involved.
   
   Every tagged version gets a release.
5. **Update the local installs:**
   - Claude Code: `claude plugin marketplace update superpowers-alepar && claude plugin update superpowers@superpowers-alepar -y`, then restart or `/reload-plugins`.
   - Codex: `codex plugin marketplace upgrade superpowers-alepar && codex plugin add superpowers@superpowers-alepar`.

Published tags are permanent: delete or move one only when your human partner explicitly asks. Fork releases never go upstream (see [AGENTS.md: Fork-specific changes](AGENTS.md#fork-specific-changes)).
