#!/usr/bin/env bash
# Tests for skills/super-design/scripts/amend-check. Each case builds a throwaway git repo: the base
# spec is committed, the case's edited spec is left in the working tree, and amend-check runs inside it.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
S="$REPO_ROOT/skills/super-design/scripts"
F="$SCRIPT_DIR/fixtures/amend-check"
FAILURES=0
TMPROOT="$(mktemp -d)"
trap 'rm -rf "$TMPROOT"' EXIT

pass() { echo "  [PASS] $1"; }
fail() { echo "  [FAIL] $1"; FAILURES=$((FAILURES + 1)); }

assert_eq() {
  if [ "$1" = "$2" ]; then pass "$3"; else
    fail "$3"
    echo "    expected:"; printf '%s\n' "$2" | sed 's/^/      /'
    echo "    got:";      printf '%s\n' "$1" | sed 's/^/      /'
  fi
}

assert_has() {
  if printf '%s\n' "$1" | grep -qF -- "$2"; then pass "$3"; else
    fail "$3"
    echo "    expected a line containing: $2"
    echo "    got:"; printf '%s\n' "$1" | sed 's/^/      /'
  fi
}

# case NAME LOOP RECORD SPEC-EDIT [extra amend-check args...]: sets $out (stdout+stderr) and $code.
# Optional env: BASE_SPEC (fixture committed as docs/spec.md, default spec-base.md), SPECS (the --specs
# paths, default docs/spec.md), EXTRA_BASE / EXTRA_WT ("dest=fixture ..." pairs committed in the base
# commit / copied into the working tree afterwards, left untracked).
case_run() {
  local name=$1 loop=$2 record=$3 spec=$4; shift 4
  local d="$TMPROOT/$name"
  mkdir -p "$d/docs"
  git -C "$d" init -q
  git -C "$d" config user.email t@example.com
  git -C "$d" config user.name t
  cp "$F/${BASE_SPEC:-spec-base.md}" "$d/docs/spec.md"
  local pair
  for pair in ${EXTRA_BASE:-}; do cp "$F/${pair#*=}" "$d/${pair%%=*}"; done
  git -C "$d" add -A
  git -C "$d" commit -q -m base
  cp "$F/$spec" "$d/docs/spec.md"
  for pair in ${EXTRA_WT:-}; do cp "$F/${pair#*=}" "$d/${pair%%=*}"; done
  set +e
  out=$(cd "$d" && bash "$S/amend-check" --loop "$loop" --amend "$F/$record" --ledger "$F/${LEDGER:-ledger.md}" --specs ${SPECS:-docs/spec.md} "$@" 2>&1)
  code=$?
  set -e
}

echo "amend-check: ok and parsing"
case_run ok code ok-code.md spec-edit-ok.md
assert_eq "$out" "ok" "ok record under --loop code"
assert_eq "$code" 0 "exit 0"

case_run okd design ok-code.md spec-edit-ok.md
assert_eq "$out" "ok" "the same record under --loop design"

case_run sn code supersedes-none-item.md spec-edit-ok.md
assert_eq "$out" "ok" "supersedes: with a '- none' item lists nothing under --loop code"
assert_eq "$code" 0 "supersedes '- none' exit 0"
case_run snd design supersedes-none-item.md spec-edit-ok.md
assert_eq "$out" "ok" "supersedes: with a '- none' item lists nothing under --loop design"

case_run cp code comma-pipe-keys.md spec-edit-ok.md
assert_eq "$out" "ok" "covers: key containing ', ' and key containing ' | ' parsed whole, rN prefix stripped"
assert_eq "$code" 0 "comma/pipe record exit 0"

echo "amend-check: outside owners"
case_run out code outside-ok.md spec-edit-ok.md
assert_eq "$out" "$(printf 'outside: [Blocking] src/a.sh:10: "Goal: retries stay per call"\nok')" "an outside: owner needs no work: line, and ok is preceded by its outside: line"
case_run oute code outside-empty.md spec-edit-ok.md
assert_eq "$code" 3 "an outside: owner with no clause: exit 3"
assert_has "$out" "reject: outside: no clause named:" "the empty outside: clause is named"

echo "amend-check: --emit and --rules"
set +e
emitw=$(bash "$S/amend-check" --emit work --amend "$F/emit-design.md"); cw=$?
emits=$(bash "$S/amend-check" --emit supersedes --amend "$F/emit-design.md"); cs=$?
rules=$(bash "$S/amend-check" --rules); cr=$?
bash "$S/amend-check" --emit work --amend "$F/emit-design.md" --loop code >/dev/null 2>&1; cb=$?
set -e
assert_eq "$cw:$cs:$cr" "0:0:0" "--emit work, --emit supersedes and --rules exit 0"
assert_eq "$emitw" "$(printf 'New retry wrapper\towns: retry wrapper; consumes: none | scripts/retry.sh | covers: [Blocking] src/a.sh:10\nBare title only\t')" "--emit work prints title<TAB>rest, the title cut as the check cuts it"
assert_eq "$emits" "$(printf 'bd-7\tNew retry wrapper\nbd-8\tBare title only')" "--emit supersedes prints id<TAB>title for either arrow"
assert_eq "$cb" 2 "--emit with check flags is a bad invocation"
assert_has "$rules" "owners:    - <key> -> owner:" "--rules prints the record grammar"
assert_has "$rules" "outside   an \`outside:\` owner" "--rules prints the rule list"
if printf '%s\n' "$rules" | grep -q '^Does not:'; then fail "--rules stops before the Does not: notes"; else pass "--rules stops before the Does not: notes"; fi

echo "amend-check: requirement baseline"
BASE_SPEC=spec-baseline-base.md case_run bq code req-ok.md spec-baseline-ok.md
assert_eq "$out" "ok" "a record accounting for the affected row passes"
BASE_SPEC=spec-baseline-base.md case_run bn code req-none.md spec-baseline-ok.md
assert_eq "$out" "ok" "requirements: none affected passes"
BASE_SPEC=spec-baseline-base.md case_run bm code ok-code.md spec-baseline-ok.md
assert_eq "$code" 3 "a baseline with no requirements: field: exit 3"
assert_has "$out" "reject: requirements: the root spec has a requirement baseline and the record has no requirements: field" "missing accounting named"
BASE_SPEC=spec-baseline-base.md case_run bb code req-bad.md spec-baseline-ok.md
assert_has "$out" "reject: requirements: no baseline row B9" "unknown row named"
assert_has "$out" "reject: requirements: not <id>: preserved|changed|unmet — <reason>: S1: changed" "missing reason named"
assert_has "$out" "reject: requirements: not <id>: preserved|changed|unmet — <reason>: B1 kept" "malformed row named"
BASE_SPEC=spec-baseline-base.md case_run be code req-ok.md spec-baseline-edited.md
assert_eq "$code" 3 "an edited baseline: exit 3"
assert_has "$out" "reject: baseline: ## Requirement baseline changed in docs/spec.md" "an edited baseline row rejects"
BASE_SPEC=spec-baseline-base.md case_run bx code req-ok.md spec-baseline-removed.md
assert_eq "$code" 3 "a removed baseline: exit 3"
assert_has "$out" "reject: baseline: ## Requirement baseline changed in docs/spec.md" "a removed baseline rejects"
case_run bi code req-ok.md spec-baseline-ok.md
assert_eq "$code" 3 "a baseline the amendment inserts: exit 3"
assert_has "$out" "reject: baseline: ## Requirement baseline added to docs/spec.md; only the root brainstorm writes it" "an inserted baseline rejects"
BASE_SPEC=spec-baseline-base.md case_run bs code req-none-space.md spec-baseline-ok.md
assert_eq "$out" "ok" "requirements: none affected with a trailing space passes"
BASE_SPEC=spec-baseline-base.md case_run bmx code req-none-mixed.md spec-baseline-ok.md
assert_has "$out" "reject: requirements: none affected beside listed rows" "none affected beside rows rejects"
BASE_SPEC=spec-baseline-base.md case_run ba code req-ascii.md spec-baseline-ok.md
assert_eq "$out" "ok" "an ASCII dash before the reason passes"
case_run bl code ok-code.md spec-edit-ok.md
assert_eq "$out" "ok" "a spec with no baseline needs no requirements: field"

echo "amend-check: owners both ways"
case_run mo code missing-open.md spec-edit-ok.md
assert_eq "$code" 3 "missing open key: exit 3"
assert_has "$out" "reject: owners: open item missing from owners: [Nit] a | b" "missing open key named"

case_run mr code missing-returned.md spec-edit-ok.md
assert_eq "$code" 3 "missing 'open (returned rN)' key: exit 3"
assert_has "$out" "owners: open item missing from owners: [Should-fix] src/d.sh:3" "returned key named"

LEDGER=ledger-unlanded.md case_run ul code unlanded-owned.md spec-edit-ok.md
assert_eq "$out" "ok" "'open (fix not landed)' key owned and covered: ok"
assert_eq "$code" 0 "unlanded key owned: exit 0"
LEDGER=ledger-unlanded.md case_run um code ok-code.md spec-edit-ok.md
assert_eq "$code" 3 "missing 'open (fix not landed)' key: exit 3"
assert_has "$out" "owners: open item missing from owners: [Blocking] src/u.sh:4" "unlanded key named"

case_run mf code missing-final-review.md spec-edit-ok.md
assert_eq "$code" 3 "missing final-review row: exit 3"
assert_has "$out" "owners: open item missing from owners: [Must-fix] reviewer item, with comma" "final-review key named"

case_run no code owners-not-open.md spec-edit-ok.md
assert_eq "$code" 3 "owners: key that is not open: exit 3"
assert_has "$out" "reject: owners: not an open ledger key: [Blocking] src/e.sh:1" "disputed-in-ledger key is not open"

echo "amend-check: work lines and the reverse rule"
case_run wn code work-no-covers.md spec-edit-ok.md
assert_eq "$code" 3 "work: line without covers: exit 3"
assert_has "$out" "reject: work: no covers: Orphan item" "orphan work line named"

case_run rl code reverse-local.md spec-edit-ok.md
assert_eq "$code" 3 "open local key with no work: covers: exit 3"
assert_has "$out" "reject: reverse: open item not covered by a work: line: [Should-fix] src/d.sh:3" "local key named"

case_run rr design reverse-rule.md spec-edit-ok.md
assert_eq "$code" 3 "owner key whose section is not in amended:, no work: covers: exit 3 (design)"
assert_has "$out" "reject: reverse: open item not covered by a work: line: [Blocking] src/a.sh:10" "owner key named"

case_run oc code owner-section-only.md spec-edit-ok.md
assert_eq "$code" 3 "--loop code: key covered only by an amended owner section: exit 3"
assert_has "$out" "reverse: open item not covered by a work: line: [Blocking] src/a.sh:10" "code loop needs a work: line"
case_run od design owner-section-only.md spec-edit-ok.md
assert_eq "$out" "ok" "the same record passes under --loop design"
case_run odd design owner-section-dot-slash.md spec-edit-ok.md
assert_eq "$out" "ok" "--loop design: owner ./docs/spec.md matches amended: docs/spec.md for the reverse rule"

echo "amend-check: spec diff"
case_run au code amended-untouched.md spec-edit-ok.md
assert_eq "$code" 3 "amended: section the diff does not touch: exit 3"
assert_has "$out" "reject: amended: no changed line in section: docs/spec.md §Unchanged behavior" "untouched section named"

case_run gd code ok-code.md spec-edit-goal.md
assert_eq "$code" 3 "## Goal diff: exit 3"
assert_has "$out" "reject: goal: ## Goal changed in docs/spec.md" "goal change named"

case_run nu code ok-code.md spec-no-unchanged.md
assert_eq "$code" 3 "missing ## Unchanged behavior: exit 3"
assert_has "$out" "reject: unchanged: root spec docs/spec.md has no ## Unchanged behavior section" "missing section named"

echo "amend-check: normalised content"
case_run gi code ok-code.md spec-goal-heading-inserted.md
assert_eq "$code" 3 "heading inserted right after ## Goal: exit 3"
assert_has "$out" "reject: goal: ## Goal changed in docs/spec.md" "moved Goal body named"

BASE_SPEC=spec-base-fenced-goal.md case_run fg code ok-code.md spec-edit-fenced-goal.md
assert_eq "$out" "ok" "edit inside a fenced '## Goal' example is not a Goal change"

case_run od2 code owners-duplicate.md spec-edit-ok.md
assert_eq "$code" 3 "duplicate owners: key: exit 3"
assert_has "$out" "reject: owners: duplicate key: [Should-fix] src/d.sh:3" "duplicate key named"

case_run ds code ok-dot-slash.md spec-edit-ok.md
assert_eq "$out" "ok" "./docs/spec.md in amended: matches --specs docs/spec.md"
SPECS=./docs/spec.md case_run sd code ok-code.md spec-edit-ok.md
assert_eq "$out" "ok" "docs/spec.md in amended: matches --specs ./docs/spec.md"

case_run dl design design-local-no-work.md spec-edit-ok.md
assert_eq "$code" 3 "design loop: local key with no work: line: exit 3"
assert_has "$out" "reject: reverse: open item not covered by a work: line: [Should-fix] src/d.sh:3" "uncovered local key named"

SPECS="docs/spec.md docs/nested.md" EXTRA_WT="docs/nested.md=spec-nested-new.md" case_run un code amend-nested-new.md spec-edit-ok.md
assert_eq "$out" "ok" "untracked new nested spec: its amended section counts as changed"

SPECS="docs/nested.md docs/spec.md" EXTRA_BASE="docs/nested.md=spec-nested-base.md" case_run mu code ok-code.md spec-edit-ok.md
assert_eq "$code" 3 "multi --specs: first spec is the root"
assert_has "$out" "reject: unchanged: root spec docs/nested.md has no ## Unchanged behavior section" "root choice follows --specs order"

SPECS="docs/spec.md docs/nested.md" EXTRA_BASE="docs/nested.md=spec-nested-base.md" EXTRA_WT="docs/nested.md=spec-nested-goal-edit.md" case_run mg code ok-code.md spec-edit-ok.md
assert_eq "$code" 3 "## Goal change in the second spec: exit 3"
assert_has "$out" "reject: goal: ## Goal changed in docs/nested.md" "nested Goal change named"

echo "amend-check: review-state keys route to recovery, never to a bead"
LEDGER=ledger-review-state.md case_run rg code recovery-gate-bead.md spec-edit-ok.md
assert_eq "$code" 3 "a gate bead covering only review-state keys: exit 3"
assert_has "$out" "reject: recovery: review-state key covered by work: Unbounded whole-epic review with complete provenance: [Must-fix] untested: whole-epic review incomplete (bounded hunks only)" "the whole-epic review key is named"
assert_has "$out" "reject: recovery: review-state key covered by work: Unbounded whole-epic review with complete provenance: [Must-fix] untested: review-inputs provenance gap" "the provenance key is named"
LEDGER=ledger-review-state.md case_run ro code recovery-ok.md spec-edit-ok.md
assert_eq "$out" "ok" "review-state keys routed recovery: need no work: line; a path naming review-inputs is an ordinary code key"
LEDGER=ledger-review-state.md case_run rm code recovery-misused.md spec-edit-ok.md
assert_eq "$code" 3 "recovery: on a code finding: exit 3"
assert_has "$out" "reject: recovery: not a review-state key: [Blocking] src/a.sh:10" "the misrouted code key is named"
if printf '%s\n' "$out" | grep -q 'reject: reverse:'; then fail "a recovery: key is exempt from the reverse rule"; else pass "a recovery: key is exempt from the reverse rule"; fi

echo "amend-check: bad input and git failure"
case_run gf code ok-code.md spec-edit-ok.md --base no-such-rev
assert_eq "$code" 2 "unknown --base: exit 2, never a reject"
case_run nf code ok-code.md spec-edit-ok.md
set +e
(cd "$TMPROOT/nf" && bash "$S/amend-check" --loop code --amend "$F/nope.md" --ledger "$F/ledger.md" --specs docs/spec.md >/dev/null 2>&1)
code=$?
(cd "$TMPROOT/nf" && bash "$S/amend-check" --loop sideways --amend "$F/ok-code.md" --ledger "$F/ledger.md" --specs docs/spec.md >/dev/null 2>&1)
code2=$?
(cd "$TMPROOT" && bash "$S/amend-check" --loop code --amend "$F/ok-code.md" --ledger "$F/ledger.md" --specs "$TMPROOT/nf/docs/spec.md" >/dev/null 2>&1)
code3=$?
set -e
assert_eq "$code" 2 "missing amend file: exit 2"
assert_eq "$code2" 2 "bad --loop: exit 2"
assert_eq "$code3" 2 "not in a git repository: exit 2"

echo
if [ "$FAILURES" -eq 0 ]; then echo "All amend-check tests passed"; else echo "$FAILURES amend-check test(s) failed"; exit 1; fi
