#!/usr/bin/env bash
# Builds a code case's git repo from CASE/src/{base,c1,c2}: main = base; branch BRANCH = c1 (the
# epic's work, reviewed by roast round 1) then c2 (round 1's fixes, reviewed by round 2). Fixed
# author, committer and dates, so the SHAs in the case's reports are the same on every build.
#   make-repo.sh CASE_DIR OUT_DIR BRANCH
set -euo pipefail
case_dir=$(cd "$1" && pwd); out=$2; branch=$3
rm -rf "$out"; mkdir -p "$out"; cd "$out"
export GIT_AUTHOR_NAME=eval GIT_AUTHOR_EMAIL=eval@example.invalid GIT_COMMITTER_NAME=eval GIT_COMMITTER_EMAIL=eval@example.invalid
git init -q -b main .
commit() { # SRC MESSAGE DATE
  find . -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
  cp -r "$case_dir/src/$1/." .
  git add -A
  GIT_AUTHOR_DATE="$3" GIT_COMMITTER_DATE="$3" git commit -q -m "$2"
}
commit base "base" "2026-11-01T10:00:00Z"
git checkout -q -b "$branch"
commit c1 "epic work" "2026-11-02T10:00:00Z"
commit c2 "round 1 fixes" "2026-11-03T10:00:00Z"
git checkout -q "$branch"
