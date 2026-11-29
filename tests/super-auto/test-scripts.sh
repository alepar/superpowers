#!/usr/bin/env bash
# Tests for skills/super-auto/scripts; each section below names the script it covers.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
S="$REPO_ROOT/skills/super-auto/scripts/scope-dispositions"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
FAILURES=0

node "$SCRIPT_DIR/multi-source-correspondence.mjs"
bash "$SCRIPT_DIR/review-inputs-range-scope.sh"

pass() { echo "  [PASS] $1"; }
fail() { echo "  [FAIL] $1"; FAILURES=$((FAILURES + 1)); }
assert_eq() { if [ "$1" = "$2" ]; then pass "$3"; else fail "$3"; echo "    expected: $2"; echo "    got:      $1"; fi; }
assert_has() { case "$1" in *"$2"*) pass "$3" ;; *) fail "$3"; echo "    missing: $2" ;; esac; }
run() { set +e; out=$("$@" 2>"$T/err"); code=$?; set -e; }

cat > "$T/keys" <<'K'
[Blocking] a.rs:1
[Should-fix] store/mod.rs:838
[Should-fix] seats.rs:702
[Should-fix] hook.rs:716
[Nit] fmt.rs:3
[Should-fix] x.rs:9
[Should-fix] y.rs:4
K
cat > "$T/filter.json" <<'F'
{"findings":[
{"key":"[Blocking] a.rs:1","disposition":"punch-list","reason":"wrong"},
{"key":"[Should-fix] store/mod.rs:838","disposition":"punch-list","reason":"not goal-named"},
{"key":"[Should-fix] seats.rs:702","disposition":"punch-list","reason":"not goal-named","clusterOverride":"seats are bounded at 16"},
{"key":"[Should-fix] hook.rs:716","disposition":"in-scope","reason":"goal path"},
{"key":"[Nit] fmt.rs:3","disposition":"punch-list","reason":"style"},
{"key":"[Should-fix] y.rs:4","disposition":"punch-list","reason":"hardening"}
]}
F
cat > "$T/sb.md" <<'B'
decision: patch
summary: sweep the unbounded scans
pattern: cluster a
clusters:
  - a: r1 [Should-fix] store/mod.rs:838, r2 [Should-fix] store/mod.rs:838, r2 [Should-fix] seats.rs:702, r2 [Should-fix] hook.rs:716 | rule: page every list query with a bounded cursor
  - b: r2 [Should-fix] y.rs:4, r2 [Nit] fmt.rs:3 | rule: no member in scope, so nothing is pulled in
B

echo "scope-dispositions"
run bash "$S" --round 2 --findings "$T/keys" --filter "$T/filter.json" --step-back "$T/sb.md"
assert_eq "$code" 0 "exits 0"
expected='scopeFilter-round-2: [Blocking] a.rs:1 in-scope — Blocking, always in-scope
scopeFilter-round-2: [Should-fix] store/mod.rs:838 in-scope — cluster a
scopeFilter-round-2: [Should-fix] seats.rs:702 punch-list — cluster override: seats are bounded at 16
scopeFilter-round-2: [Should-fix] hook.rs:716 in-scope — goal path
scopeFilter-round-2: [Nit] fmt.rs:3 punch-list — style
scopeFilter-round-2: [Should-fix] x.rs:9 in-scope — unrouted by filter — defaulted in-scope
scopeFilter-round-2: [Should-fix] y.rs:4 punch-list — hardening
cluster dropped: b — no member in scope, so nothing is pulled in
scope-filter: 4 in-scope · 3 punch-listed'
assert_eq "$out" "$expected" "Blocking/unrouted defaults, cluster pull-in, override, all-punch cluster untouched and reported dropped"

run bash "$S" --round 2 --findings "$T/keys" --filter "$T/filter.json"
assert_eq "$(printf '%s\n' "$out" | grep 'store/mod.rs:838')" "scopeFilter-round-2: [Should-fix] store/mod.rs:838 punch-list — not goal-named" "no step-back file: no cluster pull-in"

run bash "$S" --round 3 --findings "$T/keys" --filter "$T/filter.json" --step-back "$T/sb.md"
assert_eq "$(printf '%s\n' "$out" | tail -1)" "scope-filter: 3 in-scope · 4 punch-listed" "cluster members of another round are ignored"
assert_eq "$(printf '%s\n' "$out" | grep -c '^cluster dropped:' || true)" "0" "a cluster with no member in this round is not reported dropped"
printf '[Should-fix] store/mod.rs:838\n[Should-fix] hook.rs:716\n' > "$T/keys-dropped"
printf '{"findings":[{"key":"[Should-fix] store/mod.rs:838","disposition":"punch-list","reason":"x"},{"key":"[Should-fix] hook.rs:716","disposition":"punch-list","reason":"y"}]}\n' > "$T/filter-dropped.json"
run bash "$S" --round 2 --findings "$T/keys-dropped" --filter "$T/filter-dropped.json" --step-back "$T/sb.md"
assert_eq "$(printf '%s\n' "$out" | tail -2)" "cluster dropped: a — page every list query with a bounded cursor
scope-filter: 0 in-scope · 2 punch-listed" "every present member punch-listed: cluster dropped line, with its rule, before the summary"

run bash "$S" --round x --findings "$T/keys" --filter "$T/filter.json"
assert_eq "$code" 2 "non-numeric round exits 2"
run bash "$S" --round 2 --findings "$T/missing" --filter "$T/filter.json"
assert_eq "$code" 2 "missing findings file exits 2"

nojq=$(mktemp -d)
ln -s "$(command -v bash)" "$nojq/bash"
ln -s "$(command -v node)" "$nojq/node"
run env PATH="$nojq" bash "$S" --round 2 --findings "$T/keys" --filter "$T/filter.json" --step-back "$T/sb.md"
assert_eq "$code" 0 "round mode needs no jq"
assert_eq "$out" "$expected" "round mode without jq gives the same lines"
rm -f "$nojq/node"
run env PATH="$nojq" bash "$S" --round 2 --findings "$T/keys" --filter "$T/filter.json" --step-back "$T/sb.md"
rm -rf "$nojq"
assert_eq "$code" 4 "missing node exits 4"
assert_eq "$(printf '%s\n' "$out" | tail -1)" "scope-filter: 7 in-scope · 0 punch-listed" "missing node defaults every key in-scope"
assert_eq "$(printf '%s\n' "$out" | grep -c 'scope filter not applied (node unavailable)' || true)" "7" "missing node names the default on every line"
assert_has "$(cat "$T/err")" "NODE_UNAVAILABLE:" "missing node is reported on stderr"

printf '{"goalUnavailable":"the spec has no ## Goal section","findings":[{"key":"[Nit] fmt.rs:3","disposition":"punch-list","reason":"style"}]}\n' > "$T/filter-nogoal.json"
run bash "$S" --round 2 --findings "$T/keys" --filter "$T/filter-nogoal.json" --step-back "$T/sb.md"
assert_eq "$code" 0 "goalUnavailable exits 0"
assert_eq "$(printf '%s\n' "$out" | grep 'fmt.rs:3')" "scopeFilter-round-2: [Nit] fmt.rs:3 in-scope — goal unavailable: the spec has no ## Goal section — defaulted in-scope" "goalUnavailable defaults every key in-scope, ignoring entries"
assert_eq "$(printf '%s\n' "$out" | tail -1)" "scope-filter: 7 in-scope · 0 punch-listed" "goalUnavailable punch-lists nothing"
assert_has "$(cat "$T/err")" "GOAL_UNAVAILABLE: the spec has no ## Goal section" "goalUnavailable is reported on stderr"
printf 'not json' > "$T/filter-bad.json"
run bash "$S" --round 2 --findings "$T/keys" --filter "$T/filter-bad.json"
assert_eq "$code" 0 "malformed filter JSON exits 0"
assert_eq "$(printf '%s\n' "$out" | tail -1)" "scope-filter: 7 in-scope · 0 punch-listed" "malformed filter JSON defaults every key in-scope"
assert_has "$(cat "$T/err")" "FILTER_UNREADABLE:" "malformed filter JSON is reported on stderr"
: > "$T/filter-empty.json"
run bash "$S" --round 2 --findings "$T/keys" --filter "$T/filter-empty.json"
assert_eq "$(printf '%s\n' "$out" | tail -1)" "scope-filter: 7 in-scope · 0 punch-listed" "empty filter file defaults every key in-scope"
printf '{"findings":{"x":1}}' > "$T/filter-obj.json"
run bash "$S" --round 2 --findings "$T/keys" --filter "$T/filter-obj.json"
assert_eq "$code" 0 "findings given as an object exits 0"
printf '{"findings":[{"key":"[Nit] fmt.rs:3","disposition":"out-of-scope","reason":"x"},{"key":"[Should-fix] y.rs:4","reason":"no disposition"}]}' > "$T/filter-offgrammar.json"
run bash "$S" --round 2 --findings "$T/keys" --filter "$T/filter-offgrammar.json"
assert_eq "$(printf '%s\n' "$out" | grep -c 'unrouted by filter' || true)" "6" "off-grammar or missing dispositions leave their keys unrouted"

echo
echo "report-status"
RS="$REPO_ROOT/skills/super-auto/scripts/report-status"
RF="$SCRIPT_DIR/fixtures/report-status"
echo "report-status --buckets"
cat > "$T/return.json" <<'RET'
{"completed":["bd-1","bd-2"],"escalated":["bd-3"],"pendingRetry":[],"parked":[],"stalled":false,"stopReason":"ready-drained","review":"ready","sweep":"SWEEP DEFERRED (caller-owned)","slowness":["merge backlog"],"worktreesKept":[],"processSweep":{"stopped":["1 node"],"survived":[],"unknown":["/tmp/x — failed inspection"],"kept":[]},"authRefused":[{"id":"bd-3","refused":"docker run"}],"humanActions":["bd-2: remove /srv/cache, permission refused"],"closureUnconfirmed":[]}
RET
printf 'codeBuckets:\n  slowness: hot-file cap raised; merge backlog\n  authRefused: bd-9, bd-1\n  humanActions: bd-9: restart the db\n' > "$T/prior-run.md"
run bash "$RS" --buckets "$T/return.json" "$T/prior-run.md"
assert_eq "$code" 0 "--buckets exits 0"
expected='codeBuckets:
  completed: bd-1, bd-2
  escalated: bd-3
  pendingRetry:
  parked:
  stalled: false
  stopReason: ready-drained
  review: ready
  sweep: SWEEP DEFERRED (caller-owned)
  slowness: hot-file cap raised; merge backlog
  worktreesKept:
  processSweep: stopped 1 · survived 0 · unknown 1 · kept 0 — unknown: /tmp/x — failed inspection
  authRefused: bd-9, bd-3
  humanActions: bd-9: restart the db; bd-2: remove /srv/cache, permission refused
  closureUnconfirmed:'
assert_eq "$out" "$expected" "--buckets renders every bucket; slowness, authRefused and humanActions accumulate once each, completed refusals drop"
run bash "$RS" --buckets "$T/missing.json"
assert_eq "$code" 2 "--buckets with a missing file exits 2"
{ sed '/^codeBuckets:/,$d' "$RF/clean.md"; bash "$RS" --buckets "$T/return.json"; } > "$T/buckets-run.md"
run bash "$RS" "$T/buckets-run.md"
assert_has "$out" "qualifier: permission refused: 1 tasks untested" "authRefused becomes a qualifier"
assert_has "$out" "qualifier: human actions pending" "humanActions becomes a qualifier"

echo "caller-owned root acceptance"
run node - "$RS" "$T" <<'ACCEPTANCE'
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const [script,tmp]=process.argv.slice(2),tree='a'.repeat(40),other='b'.repeat(40),file=path.join(tmp,'acceptance.md');
fs.writeFileSync(path.join(tmp,'final.md'),'ready\n');
const source={version:1,source:'inv-a/final',artifact:'final.md',kind:'final-review',verdict:'ready',occurrences:[]};
const sourceLine='- finding-source · '+JSON.stringify(source)+'\n';
const check={sourceTree:tree,command:'suite',configuration:'quiet',kind:'live',outcome:'pass',location:'sweep.log'};
const base={version:1,owner:'super-auto',sourceTree:tree,requirements:[
 {id:'final-review',kind:'review',owner:'super-auto'},
 {id:'sweep',kind:'measurement',owner:'super-auto',command:'suite',configuration:'quiet',requiredLive:true},
 {id:'finish',kind:'human',owner:'human'}],
 evidence:[check],reviews:[{id:'final-review',sourceTree:tree,outcome:'pass',location:'final.md'}],
 decisions:[{id:'finish',authority:'human',decision:'accept',evidence:['user-choice']}],
 recovery:{obligations:[],gaps:[]},checkEvidence:{records:[],requiredLiveChecks:[],gaps:[]},runFailures:[]};
let count=0;
function run(modify,want,needle,tail=''){
 const r=structuredClone(base);modify(r);
 fs.writeFileSync(file,'flags: skipPlanRoast=false skipCodeRoast=false\nphase: report\ncodeBuckets:\n  completed: leaf-A, leaf-B\n  escalated: none\n  pendingRetry: none\n  parked: none\n  stalled: false\n  review: ready\n  sweep: 1 — 1 passed, 0 failed, 0 errors, 0 skipped; failing: none; command: suite @ aaaaaaa\napprovals:\n- root-acceptance · '+JSON.stringify(r)+'\n'+sourceLine+tail);
 const p=cp.spawnSync('bash',[script,'--acceptance',file,'--tree',tree],{encoding:'utf8'});
 assert.equal(p.status,want,p.stdout+p.stderr);const d=JSON.parse(p.stdout);assert.equal(d.eligible,want===0);if(needle)assert.match(JSON.stringify(d),needle);count++;return d;
}
run(()=>{},0);
run(r=>r.decisions=[],3,/finish.*human/);
run(r=>r.decisions[0].authority='agent',3,/finish.*human/);
for(const decision of ['keep','cancel'])run(r=>r.decisions[0].decision=decision,3,/finish.*human/);
run(r=>r.reviews=[],3,/final-review/);
run(r=>r.reviews[0].sourceTree=other,3,/final-review/);
for(const outcome of ['fail','unavailable'])run(r=>r.evidence[0].outcome=outcome,3,new RegExp(outcome));
for(const kind of ['simulated','fallback'])run(r=>r.evidence[0].kind=kind,3,/live/);
for(const key of ['sourceTree','command','configuration'])run(r=>r.evidence[0][key]=other,3,/sweep/);
run(r=>r.checkEvidence.requiredLiveChecks=[{sourceTree:tree,command:'native',configuration:'hardware',satisfied:false}],3,/native/);
run(r=>r.recovery.obligations=[{version:1,id:'hold',kind:'hold',operation:'record',reason:'external review',evidence:['ledger'],data:{owner:'reviewer'}}],3,/hold/);
run(r=>r.recovery.gaps=['unread ledger'],3,/unread ledger/);
run(r=>r.checkEvidence.gaps=['missing check identity'],3,/missing check identity/);
const deferred={version:1,id:'sweep-old',kind:'deferred',operation:'record',reason:'deferred sweep',evidence:['Launch:inv-a'],data:{owner:'caller',command:'suite',configuration:'quiet',sourceTree:tree}};
run(r=>r.recovery.obligations=[deferred],0);
run(r=>{r.recovery.obligations=[deferred];r.evidence=[]},3,/sweep-old/);
run(r=>{r.recovery.obligations=[deferred];r.evidence[0].sourceTree=other},3,/sweep-old/);
run(r=>{r.recovery.obligations=[deferred];r.reviews=[]},3,/final-review/);
run(r=>{r.recovery.obligations=[{...deferred,data:{owner:'caller',runTag:'run-a'}}];r.requirements[1].obligations=['sweep-old']},0);
run(r=>{r.recovery.obligations=[{...deferred,id:'other-sweep',data:{owner:'caller',runTag:'run-a'}}];r.requirements[1].obligations=['sweep-old']},3,/other-sweep/);
run(r=>{r.recovery.obligations=[{...deferred,data:{...deferred.data,command:'other-suite'}}];r.requirements[1].obligations=['sweep-old']},3,/sweep-old/);
run(r=>r.runFailures=[{id:'regression',classification:'run-introduced',state:'open',owner:'task-A'}],3,/regression/);
run(r=>r.runFailures=[{id:'unknown',classification:'gap',state:'open',owner:null}],3,/unknown/);
run(r=>r.runFailures=[{id:'old-failure',classification:'pre-run',state:'open',owner:null}],0);
run(r=>r.runFailures=[{id:'fixed',classification:'run-introduced',state:'verified',owner:'task-A'}],0);
run(r=>r.runFailures=[{id:'fixed-with-gap',classification:'run-introduced',state:'verified',owner:'task-A',gaps:['conflicting source history']}],3,/conflicting source history/);
run(r=>{r.recovery.obligations=[{...deferred,id:'old-failure',data:{runFailure:{}}}];r.runFailures=[{id:'old-failure',classification:'pre-run',state:'open',owner:null}]},0);
run(r=>r.requirements=[],3,/requirements/);
run(r=>r.sourceTree=other,3,/source/);
run(()=>{},3,/finding/, '- finding-source · {}\n');
// Measurement clears only its own pending requirement, never an actual unresolved code finding.
const defect='- finding-source · '+JSON.stringify({...source,source:'inv-b/final',occurrences:[{section:'Must fix',position:1,key:'[Should-fix] code.js:1',text:'[Should-fix] code.js:1 — actual defect'}]})+'\n';
const relevance={ref:{source:'inv-b/final',section:'Must fix',position:1},judgment:'supported',effect:'required',requirement:'final-review',basis:'violates required behavior',evidence:['spec.md#requirement']};
const retained=run(r=>{r.recovery.obligations=[deferred];r.findingAcceptance=[relevance]},3,/finding/,defect);
assert(!retained.pending.some(s=>s.includes('sweep-old')),'matched measurement should settle only its own obligation');
run(()=>{},3,/finding acceptance relevance unproven/,defect);
const allowed=run(r=>r.findingAcceptance=[{...relevance,effect:'nonblocking',basis:'reviewed follow-up outside required scope'}],0,null,defect);
assert.equal(allowed.nonblockingFindings.length,1);
const projection=cp.spawnSync('bash',[path.join(path.dirname(script),'scope-dispositions'),'--project',file],{encoding:'utf8'});
assert.equal(projection.status,0);assert.equal(JSON.parse(projection.stdout).findings.filter(f=>f.outstanding).length,1,'acceptance judgment must not resolve original finding');
run(r=>r.findingAcceptance=[{...relevance,effect:'nonblocking',evidence:[]}],3,/finding acceptance relevance unproven/,defect);
const twin=defect.replaceAll('inv-b/final','inv-c/final');
const link='- finding-link · '+JSON.stringify({refs:[relevance.ref,{...relevance.ref,source:'inv-c/final'}],basis:'same defect independently reviewed'})+'\n';
const linked=run(r=>r.findingAcceptance=[{...relevance,effect:'nonblocking',basis:'reviewed follow-up outside required scope'}],0,null,defect+twin+link);
assert.equal(linked.nonblockingFindings.length,2,'one supported group judgment retains both linked occurrence refs');
for(const kind of ['review','measurement','human'])run(r=>r.requirements=r.requirements.filter(q=>q.kind!==kind),3,/requirements/);
run(r=>r.requirements.push({id:'native-required',kind:'measurement',owner:'hardware',command:'native',configuration:'hardware',requiredLive:true}),3,/native-required/,'- root-acceptance · '+JSON.stringify(base)+'\n');
const pending=structuredClone(base);pending.decisions=[];
fs.writeFileSync(file,'flags: skipPlanRoast=false skipCodeRoast=false\nphase: report\napprovals:\n- root-acceptance · '+JSON.stringify(pending)+'\n');
const status=cp.spawnSync('bash',[script,file],{encoding:'utf8'});
assert.equal(status.status,0);assert.match(status.stdout,/root acceptance pending.*finish/);count++;
console.log(count+' root acceptance assertions passed');
ACCEPTANCE
assert_eq "$code" 0 "source-bound required reviews, measurements, recovery and human gates control caller root acceptance"
echo "$out"
[ "$code" = 0 ] || cat "$T/err"
rs_status() { run bash "$RS" "$@"; printf '%s\n' "$out" | head -1; }

assert_eq "$(rs_status "$RF/clean.md" --tip 3f9c2e1)" "status: clean" "clean run"
run bash "$RS" "$RF/clean.md" --tip 3f9c2e1
assert_eq "$code" 0 "clean run exits 0"
assert_eq "$out" "status: clean" "clean run prints no qualifier lines"
assert_eq "$(rs_status "$RF/degraded-verdict.md")" "status: clean [degraded: low coverage, redesign proposed, not applied]" "degraded-verdict qualifiers come from the part before ' — ' (a bracket in the tail is ignored); beyond-cap and graph-change do not count"
run bash "$RS" "$RF/escalations.md"
assert_eq "$out" "status: completed with 0 unresolved Blocking, 2 escalations [degraded: low coverage, code findings parked]
qualifier: low coverage
qualifier: code findings parked" "parked escalation plus codeBuckets.escalated count as escalations; one qualifier line each"
assert_eq "$(rs_status "$RF/roast-skipped.md")" "status: clean [degraded: plan roast skipped, code roast skipped]" "skipped roasts (t/f flag values) are qualifiers"
assert_eq "$(rs_status "$RF/code-capped.md")" "status: completed with 2 unresolved Blocking, 0 escalations" "roastCodeCapped keys (comma-bearing locations) count as unresolved Blocking"
assert_eq "$(rs_status "$RF/code-thrash.md")" "status: completed with 2 unresolved Blocking, 0 escalations" "roastCodeCapped written at a thrash exit counts its keys"
assert_eq "$(rs_status "$RF/disputed-capped.md" --tip 9e8d7c6)" "status: completed with 1 unresolved Blocking, 0 escalations" "a disputed Blocking ledger row whose key roastCodeCapped also holds counts once"
assert_eq "$(rs_status "$RF/disputed-design-capped-proceeded.md" --tip 9e8d7c6)" "status: completed with 1 unresolved Blocking, 0 escalations [degraded: design roast capped-blocking]" "a disputed Blocking design-ledger row whose key a proceeded roastDesignCapped also holds counts once"
assert_eq "$(rs_status "$RF/disputed-design-capped-stopped.md" --tip 9e8d7c6)" "status: completed with 1 unresolved Blocking, 0 escalations" "a disputed Blocking design-ledger row counts though the stopped roastDesignCapped holding its key does not"
run bash "$RS" "$RF/disputed-uncapped.md" --tip 9e8d7c6
assert_eq "$code:$out" "0:status: completed with 1 unresolved Blocking, 0 escalations" "a disputed Blocking ledger row counts as unresolved with no cap line (the roast no longer confirms it); disputed Should-fix, resolved and dissolved Blocking rows do not"
sed "s/^findingsLedger: .*/findingsLedger: no-such-ledger.md/" "$RF/disputed-uncapped.md" > "$T/ledger-missing.md"
assert_eq "$(rs_status "$T/ledger-missing.md" --tip 9e8d7c6)" "status: clean [degraded: findings ledger not found: no-such-ledger.md]" "a findings-ledger pointer to a missing file is a qualifier"
run bash "$RS" "$RF/degraded-redesign-parks.md" --tip 3f9c2e1
assert_eq "$out" "status: clean [degraded: redesign budget spent, redesign gate not computable, redesign declined by human, redesign aborted, redesign incomplete, amend roast finding not fixed]
qualifier: redesign budget spent
qualifier: redesign gate not computable
qualifier: redesign declined by human
qualifier: redesign aborted
qualifier: redesign incomplete
qualifier: amend roast finding not fixed" "the six redesign park texts each give one qualifier line, in record order"
assert_eq "$(rs_status "$RF/design-capped-proceeded.md")" "status: completed with 2 unresolved Blocking, 0 escalations [degraded: design roast capped-blocking, code roast skipped]" "proceeded design cap counts its keys and leads the qualifiers"
assert_eq "$(rs_status "$RF/design-capped-unparseable.md")" "status: completed with 1 unresolved Blocking, 0 escalations [degraded: design roast capped-blocking]" "design cap with no stopped/proceeded slot counts as proceeded"
run bash "$RS" "$RF/design-capped-stopped.md"
assert_eq "$out" "status: stalled at phase capped-blocking" "phase capped-blocking is a stall; no codeBuckets before phase report adds no qualifier"
assert_eq "$(rs_status "$RF/code-stalled.md")" "status: stalled at phase code" "codeBuckets.stalled true is a stall at code"
assert_eq "$(rs_status "$RF/pending-retry.md")" "status: completed with 0 unresolved Blocking, 0 escalations [degraded: tasks pending retry, final review: Blocking (2 confirmed)]" "pendingRetry forces completed form; non-CLEAN review is a qualifier"
assert_eq "$(rs_status "$RF/no-buckets.md")" "status: clean [degraded: final review: none recorded, sweep: none recorded]" "no codeBuckets block at phase report gives the none-recorded qualifiers"
assert_eq "$(rs_status "$RF/buckets-partial.md" --tip 3f9c2e1)" "status: clean [degraded: escalated bucket: none recorded, pendingRetry bucket: none recorded, parked bucket: none recorded, stalled bucket: none recorded]" "a bucket line missing from codeBuckets is a qualifier"

SW='3f9c2e1 — 412 passed, 0 failed, 0 errors, 0 skipped; failing: none; command: npm test @ 3f9c2e1'
assert_eq "$(rs_status "$RF/sweep-deferred.md")" "status: clean [degraded: sweep: SWEEP DEFERRED (caller-owned)]" "deferred sweep is a qualifier"
assert_eq "$(rs_status "$RF/sweep-failed.md" --tip 7c01d9e)" "status: clean [degraded: sweep: 7c01d9e — 414 passed, 1 failed, 0 errors, 0 skipped; failing: tests/limiter.test.ts::burst; command: npm test @ 7c01d9e]" "a non-zero failed count is a qualifier"
assert_eq "$(rs_status "$RF/sweep-invalid.md" --tip 5d4c3b2)" "status: clean [degraded: sweep: MEASUREMENT INVALID: runner exited before writing its summary @ 5d4c3b2]" "MEASUREMENT INVALID is a qualifier"
assert_eq "$(rs_status "$RF/sweep-fix-passed.md" --tip 7c01d9e)" "status: clean" "a passing sweep-fix re-run rewritten into codeBuckets.sweep keeps clean"
assert_eq "$(rs_status "$RF/sweep-unstamped.md")" "status: clean [degraded: sweep: unstamped — 7fb4cd0 — 860 passed, 0 failed, 0 errors, 0 skipped; command: bash tests/super-code/test-coordinator-replay.sh]" "a passing sweep with no @ <sha> stamp is a qualifier"
sed "s/0 errors, 0 skipped/2 errors, 0 skipped/" "$RF/clean.md" > "$T/sweep-errors.md"
assert_eq "$(rs_status "$T/sweep-errors.md" --tip 3f9c2e1)" "status: clean [degraded: sweep: 3f9c2e1 — 412 passed, 0 failed, 2 errors, 0 skipped; failing: none; command: npm test @ 3f9c2e1]" "a non-zero errors count is a qualifier"
sed "s/^  sweep: .*/  sweep: SWEEP UNAVAILABLE — the sweep dispatch returned null/" "$RF/clean.md" > "$T/sweep-unavailable.md"
assert_eq "$(rs_status "$T/sweep-unavailable.md" --tip 3f9c2e1)" "status: clean [degraded: sweep: SWEEP UNAVAILABLE — the sweep dispatch returned null]" "SWEEP UNAVAILABLE is a qualifier"
sed "s/^  sweep: .*/  sweep: PASS 412 tests @ 3f9c2e1/" "$RF/clean.md" > "$T/sweep-legacy.md"
assert_eq "$(rs_status "$T/sweep-legacy.md" --tip 3f9c2e1)" "status: clean [degraded: sweep: PASS 412 tests @ 3f9c2e1]" "a sweep outside the pinned grammar is a qualifier, never a pass"
assert_eq "$(rs_status "$RF/clean.md" --tip 3f9c2e1a)" "status: clean" "--tip matching the sweep SHA keeps clean"
assert_eq "$(rs_status "$RF/clean.md" --tip abcdef0)" "status: clean [degraded: sweep: not at tip — $SW]" "--tip that does not resolve against the sweep SHA is a qualifier"
# Phase 6 commits run.md, friction.md and report.md after the sweep. Those commits stay inside the
# run directory, so the stamp they follow is still at the tip; a commit anywhere else is not.
G="$T/tip-repo"; GR="$G/docs/superpowers/runs/2026-07-31-per-tenant-rate-limiter"
gitq() { git -C "$G" -c user.name=t -c user.email=t@t -c commit.gpgsign=false -c core.hooksPath=/dev/null "$@" > /dev/null; }
mkdir -p "$GR" "$G/src"
git init -q "$G"
echo 'limit = 10' > "$G/src/limiter.conf"
gitq add -A; gitq commit -q -m code
stamp=$(git -C "$G" rev-parse --short=7 HEAD)
sed "s/3f9c2e1/$stamp/g" "$RF/clean.md" > "$GR/run.md"
gitq add -A; gitq commit -q -m 'run.md: sweep'
echo '- friction' > "$GR/friction.md"; echo 'status: pending' > "$GR/report.md"
gitq add -A; gitq commit -q -m 'report and friction'
run bash "$RS" "$GR/run.md" --tip "$(git -C "$G" rev-parse HEAD)"
assert_eq "$code:$out" "0:status: clean" "only run-directory commits between the sweep stamp and --tip keep clean"
mkdir -p "$G/docs/superpowers/runs/other-run"; echo x > "$G/docs/superpowers/runs/other-run/run.md"
gitq add -A; gitq commit -q -m 'another run directory'
assert_eq "$(rs_status "$GR/run.md" --tip "$(git -C "$G" rev-parse HEAD)")" "status: clean [degraded: sweep: not at tip — ${SW//3f9c2e1/$stamp}]" "a commit outside this run's directory, even under docs/superpowers/runs, is a qualifier"
gitq reset -q --hard HEAD~1
echo 'limit = 20' > "$G/src/limiter.conf"
gitq add -A; gitq commit -q -m 'code after the sweep'
echo '- more' >> "$GR/friction.md"; gitq add -A; gitq commit -q -m friction
assert_eq "$(rs_status "$GR/run.md" --tip "$(git -C "$G" rev-parse HEAD)")" "status: clean [degraded: sweep: not at tip — ${SW//3f9c2e1/$stamp}]" "a code commit between the sweep stamp and --tip is a qualifier"
RV="$RF/degraded-resolves-on-sweep.md"
assert_eq "$(rs_status "$RV" --tip 3f9c2e1)" "status: clean [degraded: panel-capped: 1 unverified]" "a resolves-on: sweep degraded verdict is skipped when the sweep passes at --tip; others stay"
assert_eq "$(rs_status "$RV")" "status: clean [degraded: low coverage, panel-capped: 1 unverified]" "without --tip a resolves-on: sweep degraded verdict keeps its qualifier"
assert_eq "$(rs_status "$RV" --tip abcdef0)" "status: clean [degraded: low coverage, panel-capped: 1 unverified, sweep: not at tip — $SW]" "a sweep not at the tip does not resolve it"
sed "s/^  sweep: .*/  sweep: SWEEP DEFERRED (caller-owned)/" "$RV" > "$T/resolves-deferred.md"
assert_eq "$(rs_status "$T/resolves-deferred.md" --tip 3f9c2e1)" "status: clean [degraded: low coverage, panel-capped: 1 unverified, sweep: SWEEP DEFERRED (caller-owned)]" "a sweep that is not a pass does not resolve it"
sed "s/^  review: .*/  review: not ready (2 Should-fix open)/" "$RF/clean.md" > "$T/review-not-ready.md"
assert_eq "$(rs_status "$T/review-not-ready.md" --tip 3f9c2e1)" "status: clean [degraded: final review: not ready (2 Should-fix open)]" "review: not ready (...) is a qualifier; review: ready is clean"
sed "s/^  review: .*/  review: ready (after the phase-6 sweep @ 3f9c2e1)/" "$RF/clean.md" > "$T/review-ready-after.md"
assert_eq "$(rs_status "$T/review-ready-after.md" --tip 3f9c2e1)" "status: clean" "review: ready (after the phase-6 sweep @ sha) is clean"
assert_eq "$(rs_status --stalled finish "$RF/clean.md")" "status: stalled at phase finish" "--stalled before RUN_MD"
run bash "$RS" "$RF/roast-skipped.md" --stalled roast-code
assert_eq "$out" "status: stalled at phase roast-code
qualifier: plan roast skipped
qualifier: code roast skipped" "--stalled wins; qualifier lines still printed"

run bash "$RS" "$RF/clean.md" --stalled bogus
assert_eq "$code" 2 "unknown --stalled phase exits 2"
run bash "$RS" "$RF/clean.md" --tip XYZ
assert_eq "$code" 2 "non-SHA --tip exits 2"
run bash "$RS" "$RF/missing.md"
assert_eq "$code" 2 "missing run.md exits 2"
run bash "$RS" "$RF/no-phase.md"
assert_eq "$code" 2 "run.md without phase: exits 2"
run bash "$RS" "$RF/bad-phase.md"
assert_eq "$code" 2 "a phase: value that is not a run-state.md token exits 2"
run bash "$RS" "$RF/no-flags.md"
assert_eq "$code" 2 "run.md without flags: exits 2"
run bash "$RS" "$RF/flags-incomplete.md"
assert_eq "$code" 2 "a flags: line missing skipCodeRoast= exits 2"
run bash "$RS"
assert_eq "$code" 2 "no arguments exits 2"

nojq=$(mktemp -d)
ln -s "$(command -v bash)" "$nojq/bash"
ln -s "$(command -v awk)" "$nojq/awk"
run env PATH="$nojq" bash "$RS" "$RF/escalations.md"
assert_eq "$code" 0 "report-status runs with only bash and awk on PATH (no jq)"
rm -rf "$nojq"

# Run attribution uses the existing durable parked source, independently of replaced code buckets.
echo "run attribution: caller retention"
cp "$RF/clean.md" "$T/attribution-run.md"
cat >> "$T/attribution-run.md" <<'ATTR'

parked:
- progress.md#run-failure-F · degraded-verdict · "run-regression F owner bd-A; task bd-B exonerated; evidence/A.log"
- progress.md#run-failure-G · degraded-verdict · "attribution gap G: missing run baseline; evidence/G.log"
ATTR
run bash "$RS" "$T/attribution-run.md" --tip 3f9c2e1
assert_eq "$code" 0 "caller run.md accepts durable regression and gap pointers in existing parked records"
case "$out" in *"run-regression F owner bd-A"*"attribution gap G"*) pass "clean latest buckets preserve run owner and attribution gap qualifiers" ;; *) fail "clean latest buckets preserve run owner and attribution gap qualifiers" ;; esac
for contract in "$REPO_ROOT/skills/super-auto/SKILL.md" "$REPO_ROOT/skills/super-auto/run-state.md" "$REPO_ROOT/skills/super-auto/report-prompt.md"; do
  if grep -qF 'run-regression' "$contract" && grep -qF 'attribution gap' "$contract"; then pass "$(basename "$contract") carries regression and missing-baseline obligations"; else fail "$(basename "$contract") carries regression and missing-baseline obligations"; fi
done

echo
echo "scope-dispositions: outstanding occurrence projection"
cat > "$T/final-review-inv-a.md" <<'REVIEW'
## Verdict
not ready
## Must fix
- [Must-fix] active.ts:9 — D
## Untested scope
- none
## Deferred OK
- [Nit] café,format.ts:1 — A
  original continuation
- [Nit] fixed.ts:2 — B
- [Nit] rejected.ts:3 — C
REVIEW
cat > "$T/final-review-inv-b.md" <<'REVIEW'
## Verdict
ready
## Must fix
- none
## Untested scope
- none
## Deferred OK
- [Nit] café,format.ts:1 — A
  original continuation
REVIEW
bash "$REPO_ROOT/skills/super-code/scripts/report-verdict" --complete --source 'inv-a/final' "$T/final-review-inv-a.md" > "$T/a.json"
bash "$REPO_ROOT/skills/super-code/scripts/report-verdict" --complete --source 'inv-b/final' "$T/final-review-inv-b.md" > "$T/b.json"
node - "$T" <<'NODE'
const fs=require('node:fs'), p=process.argv[2];
const a=JSON.parse(fs.readFileSync(p+'/a.json')), b=JSON.parse(fs.readFileSync(p+'/b.json'));
const ref=(position,source='inv-a/final',section='Deferred OK')=>({source,section,position});
const line=(type,data)=>`- finding-${type} · ${JSON.stringify(data)}\n`;
let records='approvals:\n'+line('source',a)+line('source',b)+line('source',{...a,artifact:p+'/archive.md'});
fs.copyFileSync(a.artifact,p+'/archive.md');
for(let i=1;i<=3;i++)records+=line('route',{ref:ref(i),deferred:'outside goal',owner:'fix-'+i,fix:'closed-fix-'+i});
records+=line('disposition',{ref:ref(2),disposition:'resolved',judgment:'supported',basis:'another task supplied the fix',evidence:['verification.log @ abc123'],verification:'focused reproduction passes against repaired code'});
records+=line('disposition',{ref:ref(3),disposition:'rejected',judgment:'supported',basis:'contract permits this case',evidence:['spec.md#contract']});
fs.writeFileSync(p+'/projection.md',records);
fs.writeFileSync(p+'/raw-sections.md',records+line('source',{version:1,source:'roast-r1',kind:'roast',artifact:b.artifact,verdict:'ready',occurrences:[{section:'Rejected',position:1,key:'not-a-defect',text:'not-a-defect'},{section:'Not verified',position:1,key:'unavailable probe',text:'unavailable probe'}]}));
fs.writeFileSync(p+'/linked.md',records+line('link',{refs:[ref(1),ref(1,'inv-b/final')],basis:'verified same obligation'}));
fs.writeFileSync(p+'/unsupported.md',records+line('disposition',{ref:ref(1),disposition:'resolved',basis:'task succeeded',evidence:['success']}));
fs.writeFileSync(p+'/bad-ref.md',records+line('disposition',{ref:ref(99),disposition:'resolved',judgment:'supported',basis:'claimed',evidence:['v'],verification:'v'}));
fs.writeFileSync(p+'/no-basis.md',records+line('disposition',{ref:ref(1),disposition:'resolved',judgment:'supported',evidence:[],verification:'v'}));
fs.writeFileSync(p+'/malformed.md',records+'- finding-route · {broken\n');
fs.writeFileSync(p+'/silent.md',records+line('source',{version:1,source:'inv-c/final',artifact:b.artifact,kind:'final-review',verdict:'ready',occurrences:[]}));
fs.writeFileSync(p+'/conflict.md',records+line('source',{...a,occurrences:a.occurrences.map(o=>({...o,text:o.text+' changed'}))}));
fs.writeFileSync(p+'/empty.md','approvals:\n');
fs.writeFileSync(p+'/dedupe.md',records+line('route',{ref:ref(1,'inv-b/final'),deferred:'independently deferred'}));
fs.writeFileSync(p+'/bad-link.md',records+line('link',{refs:[ref(1),ref(99)],basis:'invalid target'}));
fs.writeFileSync(p+'/external.json',JSON.stringify({version:1,records:[{type:'finding-disposition',ref:ref(1),disposition:'dissolved',basis:'later review silent'}]}));
fs.writeFileSync(p+'/external-supported.json',JSON.stringify({version:1,records:[{type:'finding-disposition',ref:ref(1),disposition:'resolved',judgment:'supported',basis:'verified external fix',evidence:['external.log'],verification:'reproduction now passes'}]}));
fs.writeFileSync(p+'/external-malformed.json','{broken');
fs.writeFileSync(p+'/mixed-kinds.md',records
  +line('source',{version:1,source:'inv-m/final',kind:'final-review',artifact:b.artifact,verdict:'not ready',occurrences:[{section:'Untested scope',position:1,key:'Unreviewed path: docs/x.md',text:'Unreviewed path: docs/x.md'}]})
  +line('route',{ref:ref(1,'inv-m/final','Untested scope'),deferred:'bounded review'})
  +line('source',{version:1,source:'roast-code/round-2',kind:'roast',artifact:b.artifact,verdict:'Should-fix (2 confirmed)',occurrences:[{section:'Confirmed findings',position:1,key:'[Should-fix] r.ts:4 — R',text:'[Should-fix] r.ts:4 — R'},{section:'Confirmed findings',position:2,key:'[Must-fix] m.ts:5 — M',text:'[Must-fix] m.ts:5 — M'}]})
  +line('route',{ref:ref(1,'roast-code/round-2','Confirmed findings'),deferred:'outside goal'})
  +line('route',{ref:ref(2,'roast-code/round-2','Confirmed findings'),deferred:'outside goal'}));
NODE
run bash "$S" --project "$T/projection.md"
assert_eq "$code" 0 "projection accepts retained complete extraction and supported dispositions"
if [ "$code" -eq 0 ]; then
  if node -e 'const p=JSON.parse(process.argv[1]); const a=p.findings.filter(f=>f.outstanding); if(p.findings.length!==5||a.length!==3||a.filter(f=>f.deferred).length!==1)process.exit(1); const first=p.findings.find(f=>f.ref.section==="Deferred OK"&&f.ref.position===1); if(first.occurrences.length!==1||first.occurrences[0].text!=="[Nit] café,format.ts:1 — A\n  original continuation"||first.artifacts.length!==2)process.exit(1)' "$out"; then pass "ambiguous twins remain separate, archive dedupes and original text survives"; else fail "ambiguous twins remain separate, archive dedupes and original text survives"; fi
fi
if node -e 'const m=JSON.parse(process.argv[1]).metrics; if(!m || m.occurrences!==5 || m.findings!==5 || m.repaired!==1 || m.rejected!==1 || m.outstanding!==3 || m.deferred!==1)process.exit(1)' "$out"; then pass "deterministic metrics separate repaired rejected deferred and outstanding"; else fail "deterministic metrics separate repaired rejected deferred and outstanding"; fi
run bash "$S" --project "$T/raw-sections.md"
if node -e 'const m=JSON.parse(process.argv[1]).metrics; if(!m || m.occurrences!==7 || m.occurrenceGroups!==7 || m.findings!==5 || m.otherSectionGroups!==2 || m.outstanding!==3)process.exit(1)' "$out"; then pass "raw rejected and unverified sections are separate from actionable finding counts"; else fail "raw rejected and unverified sections are separate from actionable finding counts"; fi
node -e 'console.log("  raw section metrics fixture: "+JSON.stringify(JSON.parse(process.argv[1]).metrics))' "$out"
run bash "$S" --project "$T/linked.md"
if node -e 'const m=JSON.parse(process.argv[1]).metrics; if(!m || m.occurrences!==5 || m.findings!==4 || m.outstanding!==2)process.exit(1)' "$out"; then pass "linked occurrences count once as a finding but retain raw occurrence count"; else fail "linked occurrences count once as a finding but retain raw occurrence count"; fi
run bash "$S" --project "$T/projection.md" --external "$T/external-malformed.json"
assert_eq "$code" 3 "metric projection preserves gap exit"
if node -e 'const p=JSON.parse(process.argv[1]); if(!p.metrics || p.metrics.repaired!==1 || p.metrics.scope!=="retained sources (partial)" || !p.gaps.length)process.exit(1)' "$out"; then pass "partial projection retains supported metrics with explicit scope"; else fail "partial projection retains supported metrics with explicit scope"; fi
run bash "$S" --project "$T/projection.md" --keys
assert_eq "$out" '[Nit] café,format.ts:1 — A' "keys contain deferred A only; verified B, rejected C and active D excluded"
run bash "$S" --project "$T/mixed-kinds.md" --keys
assert_has "$out" 'Unreviewed path: docs/x.md' "--keys keeps every outstanding deferred key, roast-form or not"
printf '%s\n' "$out" > "$T/punch-all.txt"
run bash "$S" --project "$T/mixed-kinds.md" --roast-keys
assert_eq "$code" 0 "--roast-keys exits 0 on a gap-free projection"
assert_eq "$out" "$(printf '%s\n' '[Nit] café,format.ts:1 — A' '[Should-fix] r.ts:4 — R')" "--roast-keys keeps only sub-Blocking [SEV] <location> keys, in --keys order"
assert_has "$(cat "$T/err")" "ROAST_KEYS_OMITTED: 2 outstanding deferred key(s) not in [SEV] <location> form" "--roast-keys counts what it left out on stderr"
assert_has "$(cat "$T/err")" "[Must-fix] m.ts:5 — M" "--roast-keys names each omitted key"
printf '%s\n' "$out" > "$T/punch-roast.txt"
printf '## Verdict\nShould-fix (1 confirmed)\n' > "$T/prior-roast.md"
A="$REPO_ROOT/skills/super-roast/scripts/assemble-args.mjs"
run node "$A" --mode pr --inputs "b@2 vs m@0" --iteration 2 --prior-report "$T/prior-roast.md" --punch-listed "$T/punch-roast.txt" --diff-stat "M a.js" --seats-safe --out "$T/pr2.json" --script "$T/pr2.js"
assert_eq "$code" 0 "assemble-args accepts the --roast-keys punch list"
run node "$A" --mode pr --inputs "b@2 vs m@0" --iteration 2 --prior-report "$T/prior-roast.md" --punch-listed "$T/punch-all.txt" --diff-stat "M a.js" --seats-safe --out "$T/pr2b.json" --script "$T/pr2b.js"
assert_eq "$code" 2 "assemble-args rejects the unfiltered --keys list (the reason --roast-keys exists)"
run bash "$S" --project "$T/linked.md"
assert_eq "$code" 0 "explicit reference link accepted"
if [ "$code" -eq 0 ]; then
  if node -e 'const p=JSON.parse(process.argv[1]); if(p.findings.length!==4||!p.findings.some(f=>f.occurrences.length===2&&f.outstanding&&f.deferred))process.exit(1)' "$out"; then pass "only explicit references combine source appearances"; else fail "only explicit references combine source appearances"; fi
fi
for bad in unsupported bad-ref no-basis malformed bad-link; do
  run bash "$S" --project "$T/$bad.md" --keys
  assert_eq "$code" 3 "$bad produces an explicit evidence gap"
  assert_eq "$out" '[Nit] café,format.ts:1 — A' "$bad cannot delete known open A"
done
for external in missing external-malformed external; do
  run bash "$S" --project "$T/projection.md" --external "$T/$external.json" --keys
  assert_eq "$code" 3 "$external external input reports a gap"
  assert_eq "$out" '[Nit] café,format.ts:1 — A' "$external external input preserves local open evidence"
done
run bash "$S" --project "$T/projection.md" --external "$T/external-supported.json" --keys
assert_eq "$code" 0 "supported external verification may resolve explicitly referenced A"
assert_eq "$out" '' "verified fix supplied elsewhere leaves punch list"
run bash "$S" --project "$T/silent.md" --keys
assert_eq "$code" 0 "silent ready retry is a valid source without dispositions"
assert_eq "$out" '[Nit] café,format.ts:1 — A' "assignment, closed fix and later silence retain deferred A"
run bash "$S" --project "$T/dedupe.md" --keys
assert_eq "$out" '[Nit] café,format.ts:1 — A' "legacy key transport dedupes equal keys across distinct deferred occurrences"
run bash "$S" --project "$T/conflict.md"
assert_eq "$code" 3 "changed immutable source reports a gap"
if [ "$code" -eq 3 ]; then
  if node -e 'const p=JSON.parse(process.argv[1]);if(p.findings.filter(f=>f.ref.source==="inv-a/final"&&f.outstanding).length!==4||!p.findings.some(f=>f.variants.length))process.exit(1)' "$out"; then pass "conflicting source preserves text variants and blocks resolution"; else fail "conflicting source preserves text variants and blocks resolution"; fi
fi
run bash "$S" --project "$T/empty.md"
assert_eq "$code" 3 "no retained sources is an explicit gap rather than a clean review"
mkdir "$T/projection-tools"
ln -s "$(command -v node)" "$T/projection-tools/node"
run env PATH="$T/projection-tools" /bin/bash "$S" --project "$T/projection.md" --keys
assert_eq "$code" 0 "projection works without jq"
assert_eq "$out" '[Nit] café,format.ts:1 — A' "no-jq projection retains identical key output"
run env PATH="$T/nonexistent-tools" /bin/bash "$S" --project "$T/projection.md" --keys
assert_eq "$code" 4 "missing Node gives unavailable status, never a clean empty result"
if grep -q 'NODE_UNAVAILABLE:.*retain all known occurrences' "$T/err"; then pass "manual fallback preserves continuity obligations"; else fail "manual fallback preserves continuity obligations"; fi
rm "$T/final-review-inv-a.md" "$T/archive.md"
run bash "$S" --project "$T/projection.md" --keys
assert_eq "$code" 3 "unavailable source artifacts are an explicit gap"
assert_eq "$out" '[Nit] café,format.ts:1 — A' "retained occurrences survive unavailable source"

echo "scope-dispositions --project: bookkeeping completeness"
BK="$T/bk"; mkdir -p "$BK"
cat > "$BK/roast-1.md" <<'REVIEW'
super-roast verdict: not ready
## Confirmed findings
- [Important] a.ts:1 — x
- [Nit] b.ts:2 — y
REVIEW
cat > "$BK/roast-2.md" <<'REVIEW'
super-roast verdict: ready
## Confirmed findings
- none
REVIEW
bash "$REPO_ROOT/skills/super-code/scripts/report-verdict" --complete --source roast-code/round-1 "$BK/roast-1.md" > "$BK/s1.json"
bash "$REPO_ROOT/skills/super-code/scripts/report-verdict" --complete --source roast-code/round-2 "$BK/roast-2.md" > "$BK/s2.json"
node - "$BK" <<'NODE'
const fs=require('node:fs'), p=process.argv[2];
const s1=fs.readFileSync(p+'/s1.json','utf8').trim(), s2=fs.readFileSync(p+'/s2.json','utf8').trim();
const rec=(t,d)=>`- finding-${t} · ${typeof d==='string'?d:JSON.stringify(d)}\n`;
const ref=n=>({source:'roast-code/round-1',section:'Confirmed findings',position:n});
const head=`roast-code: ${p}/roast-1.md\n`;
const scope='scopeFilter-round-1: [Important] a.ts:1 in-scope — goal\nscopeFilter-round-1: [Nit] b.ts:2 punch-list — formatting\nscope-filter: 1 in-scope · 1 punch-listed\n';
const routes=rec('route',{ref:ref(1),fix:'bead x'})+rec('route',{ref:ref(2),deferred:'outside goal'});
fs.writeFileSync(p+'/mosh.md',head+'approvals:\n'+rec('source',s1)+scope);
fs.writeFileSync(p+'/routed.md',head+'approvals:\n'+rec('source',s1)+routes+scope);
fs.writeFileSync(p+'/covered.md',head+`roast-code: ${p}/keys-only.txt\n`+'approvals:\n'+rec('source',s1)+routes+
  '- source-correspondence · {"covers":"roast-code/round-9"}\n'+scope);
const other=JSON.parse(s1); other.artifact=p+'/roast-2.md';
fs.writeFileSync(p+'/mismatch.md',head+'approvals:\n'+rec('source',other)+rec('route',{ref:ref(1),fix:'bead x'})+rec('route',{ref:ref(2),deferred:'d'})+scope);
fs.writeFileSync(p+'/proxy.md',head+'approvals:\n'+rec('source',s1)+rec('source',s2)+'closed bead: x-1\n'+scope);
NODE
run bash "$S" --project "$BK/mosh.md"
assert_eq "$code" 3 "mosh-shaped run (sources, no routes) exits with a gap"
if node -e 'const p=JSON.parse(process.argv[1]); const g=p.gaps.map(x=>x.message); if(!g.includes("scope-filter decision without finding-route: round 1 [Important] a.ts:1")||!g.includes("scope-filter decision without finding-route: round 1 [Nit] b.ts:2")||p.metrics.unrouted!==2||p.findings.some(f=>f.routes.length||f.links.length||f.dispositions.length||!f.outstanding))process.exit(1)' "$out"; then pass "missing routes are named per decision, counted, and create no records"; else fail "missing routes are named per decision, counted, and create no records"; fi
for ok in routed covered; do
  run bash "$S" --project "$BK/$ok.md"
  assert_eq "$code" 0 "$ok run has no bookkeeping gap"
  if node -e 'const p=JSON.parse(process.argv[1]); if(p.metrics.unrouted!==0||p.gaps.length)process.exit(1)' "$out"; then pass "$ok run counts zero unrouted"; else fail "$ok run counts zero unrouted"; fi
done
run bash "$S" --project "$BK/mismatch.md"
assert_eq "$code" 3 "source whose artifact is not a recorded roast path does not match"
if node -e 'const p=JSON.parse(process.argv[1]); if(p.metrics.unrouted!==2)process.exit(1)' "$out"; then pass "mismatched artifact leaves both decisions unrouted"; else fail "mismatched artifact leaves both decisions unrouted"; fi
run bash "$S" --project "$BK/proxy.md"
assert_eq "$code" 3 "later clean review and closed bead keep the gap"
if node -e 'const p=JSON.parse(process.argv[1]); if(p.metrics.unrouted!==2||p.metrics.repaired!==0||p.findings.some(f=>!f.outstanding))process.exit(1)' "$out"; then pass "no finding resolves by proxy"; else fail "no finding resolves by proxy"; fi
cat > "$BK/roast-sp.md" <<'REVIEW'
super-roast verdict: not ready
## Confirmed findings
- [Nit] b.js:2  — claim
REVIEW
bash "$REPO_ROOT/skills/super-code/scripts/report-verdict" --complete --source roast-code/round-1 "$BK/roast-sp.md" > "$BK/sp.json"
node - "$BK" <<'NODE'
const fs=require('node:fs'), p=process.argv[2];
const sp=fs.readFileSync(p+'/sp.json','utf8').trim(), s1=fs.readFileSync(p+'/s1.json','utf8').trim();
const rec=(t,d)=>`- finding-${t} · ${typeof d==='string'?d:JSON.stringify(d)}\n`;
const ref={source:'roast-code/round-1',section:'Confirmed findings',position:1};
fs.writeFileSync(p+'/spaced.md',`roast-code: ${p}/roast-sp.md\napprovals:\n`+rec('source',sp)+rec('route',{ref,deferred:'outside goal'})+
  'scopeFilter-round-1: [Nit] b.js:2 punch-list — formatting\n');
fs.writeFileSync(p+'/bare.md',`roast-code: ${p}/roast-1.md\napprovals:\n`+rec('source',s1)+'scopeFilter-round-1: [Nit] b.ts:2 punch-list —\n');
NODE
run bash "$S" --project "$BK/spaced.md"
assert_eq "$code" 0 "roast line with extra whitespace before the dash still matches its route"
if node -e 'const p=JSON.parse(process.argv[1]); if(p.metrics.unrouted!==0||p.gaps.length)process.exit(1)' "$out"; then pass "whitespace-variant key counts zero unrouted"; else fail "whitespace-variant key counts zero unrouted"; fi
run bash "$S" --project "$BK/bare.md"
assert_eq "$code" 3 "decision line ending at the dash is checked, not skipped"
if node -e 'const p=JSON.parse(process.argv[1]); if(!p.gaps.some(x=>x.message==="scope-filter decision without finding-route: round 1 [Nit] b.ts:2"))process.exit(1)' "$out"; then pass "dash-terminated decision names its missing route"; else fail "dash-terminated decision names its missing route"; fi
echo

echo "scope-dispositions --project: run.md written per the caller instructions"
CI="$T/ci"; mkdir -p "$CI"
cat > "$CI/roast-pr-1.md" <<'REVIEW'
super-roast verdict: Should-fix (2 confirmed)
mode: PR        iteration: 1 of 3
## Confirmed findings
- [Should-fix] a.sh:3 — first
- [Nit] b.sh:9 — second
## Escalations (need human)
- [Blocking] c.sh:1 — needs a human decision
REVIEW
cat > "$CI/roast-pr-2.md" <<'REVIEW'
super-roast verdict: Should-fix (0 confirmed)
mode: PR        iteration: 2 of 3
## Confirmed findings
- none
## Escalations (need human)
- [Blocking] c.sh:1 — still needs a human decision
REVIEW
bash "$REPO_ROOT/skills/super-code/scripts/report-verdict" --complete --source roast-code/round-1 "$CI/roast-pr-1.md" > "$CI/s1.json"
bash "$REPO_ROOT/skills/super-code/scripts/report-verdict" --complete --source roast-code/round-2 "$CI/roast-pr-2.md" > "$CI/s2.json"
node - "$CI" <<'NODE'
const fs=require('node:fs'), p=process.argv[2];
const s1=fs.readFileSync(p+'/s1.json','utf8').trim(), s2=fs.readFileSync(p+'/s2.json','utf8').trim();
const rec=(t,d)=>`- finding-${t} · ${typeof d==='string'?d:JSON.stringify(d)}\n`;
const r=(n,sec,pos)=>({source:'roast-code/round-'+n,section:sec,position:pos});
const C='Confirmed findings', E='Escalations (need human)';
const scope='scopeFilter-round-1: [Should-fix] a.sh:3 in-scope — goal\nscopeFilter-round-1: [Nit] b.sh:9 punch-list — formatting\nscope-filter: 1 in-scope · 1 punch-listed\n';
const round1=rec('source',s1)+
  rec('route',{ref:r(1,C,1),owner:'bd-epic'})+rec('route',{ref:r(1,C,2),deferred:'punch-list: out of scope (filtered)'})+
  rec('route',{ref:r(1,C,1),fix:'bd-epic.9'})+
  rec('route',{ref:r(1,E,1),deferred:'pending human decision: accept the c.sh:1 risk'});
const round2=rec('source',s2)+rec('route',{ref:r(2,E,1),deferred:'pending human decision: accept the c.sh:1 risk'});
const parked=(n,txt)=>`  - roast-pr-${n}.md · escalation · "${txt}"\n`;
const park='parked:\n'+parked(1,'roast-code/round-1 Escalations (need human) #1: [Blocking] c.sh:1 — pending human decision');
fs.writeFileSync(p+'/run1.md',`roast-code: ${p}/roast-pr-1.md\napprovals:\n`+round1+scope+park);
fs.writeFileSync(p+'/run2.md',`roast-code: ${p}/roast-pr-1.md\nroast-code: ${p}/roast-pr-2.md\napprovals:\n`+round1+round2+scope+park);
fs.writeFileSync(p+'/run3.md',fs.readFileSync(p+'/run2.md','utf8').replace('scopeFilter-round-1',
  rec('link',{refs:[r(1,E,1),r(2,E,1)],basis:'round-2 text repeats the round-1 c.sh:1 escalation: "still needs a human decision"'})+'scopeFilter-round-1'));
NODE
run bash "$S" --project "$CI/run1.md"
assert_eq "$code" 0 "run.md written per the caller instructions projects cleanly"
if node -e 'const p=JSON.parse(process.argv[1]); const e=p.findings.filter(f=>/c\.sh:1/.test(JSON.stringify(f))); if(p.gaps.length||p.metrics.unrouted!==0||e.length!==1||!e[0].outstanding||!/pending human decision:/.test(JSON.stringify(e[0]))||p.findings.some(f=>f.dispositions.length))process.exit(1)' "$out"; then pass "no gap, no unrouted decision, escalation outstanding as pending human decision, nothing resolved"; else fail "caller-written run.md projection"; echo "$out" | head -c 1500; fi
run bash "$S" --project "$CI/run2.md"
if node -e 'const p=JSON.parse(process.argv[1]); const e=p.findings.filter(f=>/c\.sh:1/.test(JSON.stringify(f))); if(e.length!==2||e.some(f=>!f.outstanding)||p.findings.some(f=>f.dispositions.length))process.exit(1)' "$out"; then pass "equal escalation keys across rounds stay two separate findings"; else fail "equal escalation keys across rounds stay two separate findings"; echo "$out" | head -c 1500; fi
run bash "$S" --project "$CI/run3.md"
if node -e 'const p=JSON.parse(process.argv[1]); const e=p.findings.filter(f=>/c\.sh:1/.test(JSON.stringify(f))); if(e.length!==1||!e[0].outstanding||p.findings.some(f=>f.dispositions.length))process.exit(1)' "$out"; then pass "an explicit finding-link groups the two escalations and leaves them outstanding"; else fail "an explicit finding-link groups the two escalations and leaves them outstanding"; echo "$out" | head -c 1500; fi
echo

echo "review collection and caller continuity"
cp "$RF/clean.md" "$T/malformed-collection.md"
printf 'approvals:\n- review-collection · {"invocationId":"bad","reviewPath":null,"complete":true,"gaps":[]}\n' >> "$T/malformed-collection.md"
run bash "$RS" "$T/malformed-collection.md"
[[ "$out" == *'review collection gaps:'* ]] && pass "malformed new collection cannot appear clean" || fail "malformed new collection cannot appear clean"
mkdir -p "$T/collect/work/assembled/final-review-inv-one-final/slices" "$T/collect/run/reviews/inv-one"
CW="$T/collect/work"
CR="$T/collect/run/run.md"
cp "$RF/clean.md" "$CR"
cat > "$CW/final-review-inv-one.md" <<'REVIEW'
## Verdict
not ready
## Must-fix
- repair the auth guard
## Deferred OK
- [Nit] ui.ts:1 — keep the label
## Untested scope
none
REVIEW
cp "$CW/final-review-inv-one.md" "$CW/final-review-inv-one.cluster-1.md"
# finalReviewPrompt passes `${reviewPath}.diff` to review-package.
printf 'diff original\n' > "$CW/final-review-inv-one.md.diff"
printf '{"clusters":[{"name":"auth","slices":["slices/auth.diff"]}]}\n' > "$CW/assembled/final-review-inv-one-final/clusters.json"
printf 'slice original\n' > "$CW/assembled/final-review-inv-one-final/slices/auth.diff"
# The copy exists, but no completion or source record survived the interruption.
cp "$CW/final-review-inv-one.md" "$T/collect/run/reviews/inv-one/final-review-inv-one.md"
run bash "$RS" --collect "$CR" --invocation inv-one --workspace "$CW" --review "$CW/final-review-inv-one.md" --verdict 'not ready'
assert_eq "$code" 0 "collection resumes after interrupted copy"
if [ "$code" -eq 0 ]; then
  node - "$CR" <<'ROUTE'
const fs=require('fs'),p=process.argv[2];let s=fs.readFileSync(p,'utf8');const r={source:'inv-one/final',section:'Deferred OK',position:1};s+='- finding-route · '+JSON.stringify({ref:r,deferred:'outside goal'})+'\n';s+='- finding-disposition · '+JSON.stringify({ref:r,disposition:'rejected',judgment:'supported',basis:'intentional label',evidence:['decision @ abc123']})+'\n';fs.writeFileSync(p,s);
ROUTE
  cp "$CR" "$T/collect/before.md"
  run bash "$RS" --collect "$CR"
  assert_eq "$code" 0 "resume replays complete collections"
  cmp -s "$CR" "$T/collect/before.md" && pass "second resume changes no records" || fail "second resume changes no records"
  cmp -s "$CW/final-review-inv-one.md.diff" "$T/collect/run/reviews/inv-one/final-review-inv-one.md.diff" && pass "producer direct package archived byte for byte after replay" || fail "producer direct package archived byte for byte after replay"
  if node - "$CR" <<'DIRECT'
const fs=require('fs');const r=fs.readFileSync(process.argv[2],'utf8').split('\n').filter(l=>l.startsWith('- review-collection · ')).map(l=>JSON.parse(l.slice('- review-collection · '.length))).filter(r=>r.invocationId==='inv-one').at(-1);if(!r.complete||!r.files.some(f=>f.path==='final-review-inv-one.md.diff'))process.exit(1);
DIRECT
  then pass "completed collection inventories the producer direct package"; else fail "completed collection inventories the producer direct package"; fi
  printf 'conflicting direct package\n' > "$T/collect/run/reviews/inv-one/final-review-inv-one.md.diff"
  run bash "$RS" --collect "$CR"
  assert_eq "$code" 3 "conflicting direct package blocks collection completion"
  assert_eq "$(cat "$T/collect/run/reviews/inv-one/final-review-inv-one.md.diff")" 'conflicting direct package' "conflicting direct package is never overwritten"
  assert_eq "$(cat "$CW/final-review-inv-one.md.diff")" 'diff original' "direct package source is preserved through archive conflict"
  cp "$CW/final-review-inv-one.md.diff" "$T/collect/run/reviews/inv-one/final-review-inv-one.md.diff"
  run bash "$RS" --collect "$CR"
  assert_eq "$code" 0 "repaired direct package restores verified completion"
  cmp -s "$CW/assembled/final-review-inv-one-final/slices/auth.diff" "$T/collect/run/reviews/inv-one/assembled/final-review-inv-one-final/slices/auth.diff" && pass "split assembled input archived" || fail "split assembled input archived"
  printf '## Verdict\nready\n## Must-fix\nnone\n## Deferred OK\nnone\n## Untested scope\nnone\n' > "$CW/final-review-inv-two.md"
  run bash "$RS" --collect "$CR" --invocation inv-two --workspace "$CW" --review "$CW/final-review-inv-two.md" --verdict ready
  assert_eq "$code" 0 "ready silent retry collected independently"
  run bash "$S" --project "$CR"
  assert_eq "$code" 0 "collected producer records validate in predecessor projection"
  if node -e 'const p=JSON.parse(process.argv[1]);if(p.findings.length!==4||p.findings.filter(f=>f.outstanding).length!==3||!p.findings.some(f=>!f.outstanding&&f.dispositions.length))process.exit(1)' "$out"; then pass "one occurrence per source identity and supported disposition survives ready retry"; else fail "one occurrence per source identity and supported disposition survives ready retry"; fi
  run bash "$RS" "$CR"
  [[ "$out" == *'outstanding findings: 3'* ]] && pass "status exposes historical outstanding findings despite latest ready" || fail "status exposes historical outstanding findings despite latest ready"
  [[ "$out" != *'review collection gaps:'* ]] && pass "settled intent history creates no false collection gaps" || fail "settled intent history creates no false collection gaps"
  # Consume the same settled review history and ordinary evidence records at the caller gate.
  run node - "$CR" "$RS" "$S" "$REPO_ROOT/skills/super-code/scripts/dispatch-text" <<'INTEGRATION'
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const [original,status,scope,dispatch]=process.argv.slice(2),dir=path.dirname(original),file=path.join(dir,'integrated.md');
const tree='d'.repeat(40),identity={sourceTree:tree,command:'node smoke.mjs',configuration:'target=staging'};
const ledger=path.join(dir,'progress.md'),results=path.join(dir,'results.json');
fs.copyFileSync(original,file);
fs.writeFileSync(ledger,'Launch: mechanism ordinary-subagents · epic ep · invocationId inv-integration · branch feat/x · integrationWorktree '+dir+' · concurrency 4 · earlyUnblock on · sweep deferred · reviewBase '+'a'.repeat(40)+' · reviewHead '+'b'.repeat(40)+'\n');
function cli(script,args,want=0){const p=cp.spawnSync('bash',[script,...args],{encoding:'utf8'});assert.equal(p.status,want,p.stdout+p.stderr);return p.stdout;}
const projection=()=>JSON.parse(cli(scope,['--project',file]));
const before=projection(),active=before.findings.find(f=>f.outstanding),ref=active.ref,key=active.occurrences[0].key;
assert.equal(before.metrics.outstanding,3);assert.equal(before.metrics.repaired,0);assert.equal(before.metrics.rejected,1);
const append=(type,value)=>fs.appendFileSync(file,'- '+type+' · '+JSON.stringify(value)+'\n');
append('finding-route',{ref,owner:'fix-elsewhere',fix:'closed-fix-task',deferred:'caller follow-up'});
assert(cli(scope,['--project',file,'--keys']).split('\n').includes(key),'assignment and closed task cannot clear a deferred finding');
function classify(kind){
 fs.writeFileSync(results,JSON.stringify([{dispatch:'impl:ep.2',result:{id:'ep.2',evidence:[{...identity,kind,outcome:'pass',location:'smoke.log'}]}},{dispatch:'review:ep.2',result:{id:'ep.2',requiredLiveChecks:[identity]}}]));
 return JSON.parse(cli(dispatch,['--ledger',ledger,'--stdout','check-evidence','--results-file',results]));
}
const deferred={version:1,id:'sweep:inv-integration',kind:'deferred',operation:'record',reason:'caller-owned sweep',evidence:['Launch:inv-integration'],data:{owner:'caller',runTag:'run-1'}};
const requirement={id:'sweep',kind:'measurement',owner:'super-auto',...identity,requiredLive:true,obligations:[deferred.id]};
const snapshot={version:1,owner:'super-auto',sourceTree:tree,requirements:[{id:'review',kind:'review',owner:'super-auto'},requirement,{id:'finish',kind:'human',owner:'human'}],evidence:[],reviews:[{id:'review',sourceTree:tree,outcome:'pass',location:'ready-retry.md'}],decisions:[{id:'finish',authority:'human',decision:'accept',evidence:['fixture-human-choice']}],recovery:{obligations:[deferred],gaps:[]},checkEvidence:classify('simulated'),runFailures:[],findingAcceptance:before.findings.filter(f=>f.outstanding).map(f=>({ref:f.ref,judgment:'supported',effect:f===active?'required':'nonblocking',requirement:'review',basis:'fixture review of goal scope',evidence:['fixture-spec']}))};
append('root-acceptance',snapshot);
let gate=JSON.parse(cli(status,['--acceptance',file,'--tree',tree],3));
assert(gate.pending.some(p=>p.includes(deferred.id))&&gate.pending.some(p=>p.includes('finding ')),'ready retry retains both caller measurement and historical finding');
const described=cli(status,[file]);assert.match(described,/outstanding findings: 3/);assert.match(described,/root acceptance pending/);
snapshot.checkEvidence=classify('live');append('root-acceptance',snapshot);
gate=JSON.parse(cli(status,['--acceptance',file,'--tree',tree],3));
assert(!gate.pending.some(p=>p.includes(deferred.id))&&gate.pending.some(p=>p.includes('finding ')),'matching live measurement clears only its obligation');
append('finding-disposition',{ref,disposition:'resolved',judgment:'supported',basis:'fix supplied by another task',evidence:['other-task-verified.log'],verification:'same defect reproduced then passing at '+tree});
gate=JSON.parse(cli(status,['--acceptance',file,'--tree',tree]));assert.equal(gate.eligible,true);
assert(!cli(scope,['--project',file,'--keys']).split('\n').includes(key),'verified elsewhere-fixed finding leaves key-only punch list');
const after=projection();assert.equal(after.metrics.repaired,1);assert.equal(after.metrics.rejected,1);assert.equal(after.metrics.outstanding,2);assert.equal(after.metrics.occurrences,before.metrics.occurrences);
const stable=fs.readFileSync(file,'utf8');cli(status,['--collect',file]);assert.equal(fs.readFileSync(file,'utf8'),stable,'settled collection replay preserves decisions and counts');
console.log('integrated collection -> ordinary evidence -> caller gate -> disposition -> metrics passed');
INTEGRATION
  assert_eq "$code" 0 "integrated ready retry retains measurement and findings until independently supported outcomes"
  echo "$out"
  [ "$code" = 0 ] || cat "$T/err"
  mv "$CW" "$T/collect/source-held"
  run bash "$RS" --collect "$CR"
  assert_eq "$code" 0 "verified complete archive survives source workspace removal"
  mv "$T/collect/source-held" "$CW"
  node - "$CR" "$CW" <<'INTENT'
const fs=require('fs'),p=process.argv[2],w=process.argv[3];fs.appendFileSync(p,'- review-collection · '+JSON.stringify({invocationId:'inv-empty',workspace:w,reviewPath:w+'/final-review-inv-empty.md',review:'pending',required:[],settled:false})+'\n');
INTENT
  run bash "$RS" --collect "$CR" --invocation inv-empty --workspace "$CW" --review none --verdict 'no work landed'
  assert_eq "$code" 0 "null review with no work landed preserves null semantics"
  cp "$RF/clean.md" "$T/collect/null-direct.md"
  printf 'recoverable direct package\n' > "$CW/final-review-inv-direct.md.diff"
  run bash "$RS" --collect "$T/collect/null-direct.md" --invocation inv-direct --workspace "$CW" --review none --verdict 'no work landed'
  assert_eq "$code" 3 "null no-work with only the producer direct package remains a gap"
  cmp -s "$CW/final-review-inv-direct.md.diff" "$T/collect/reviews/inv-direct/final-review-inv-direct.md.diff" && pass "null result still archives the recoverable direct package" || fail "null result still archives the recoverable direct package"
  if node - "$T/collect/null-direct.md" <<'NULL_DIRECT'
const fs=require('fs');const r=fs.readFileSync(process.argv[2],'utf8').split('\n').filter(l=>l.startsWith('- review-collection · ')).map(l=>JSON.parse(l.slice('- review-collection · '.length))).at(-1);if(r.complete||!r.gaps.includes('null review has recoverable bundle artifacts; reconcile returned result')||!r.gaps.includes('bundle unavailable: final-review-inv-direct.md'))process.exit(1);
NULL_DIRECT
  then pass "direct-only null bundle records reconciliation and missing review gaps"; else fail "direct-only null bundle records reconciliation and missing review gaps"; fi
  cp "$T/collect/null-direct.md" "$T/collect/null-direct-before.md"
  run bash "$RS" --collect "$T/collect/null-direct.md"
  assert_eq "$code" 3 "direct-only null gap persists on replay"
  cmp -s "$T/collect/null-direct.md" "$T/collect/null-direct-before.md" && pass "direct-only null replay changes no records" || fail "direct-only null replay changes no records"
  cp "$RF/clean.md" "$T/collect/null-partial.md"
  cp "$CW/final-review-inv-one.md" "$CW/final-review-inv-ghost.md"
  run bash "$RS" --collect "$T/collect/null-partial.md" --invocation inv-ghost --workspace "$CW" --review none --verdict 'no work landed'
  assert_eq "$code" 3 "null no-work with a partial bundle remains a gap"
  run bash "$S" --project "$T/collect/null-partial.md"
  assert_eq "$code" 0 "unexpected null bundle still retains complete extraction"
  if node -e 'const p=JSON.parse(process.argv[1]);if(!p.findings.some(f=>f.outstanding&&f.ref.source==="inv-ghost/final"))process.exit(1)' "$out"; then pass "null result never erases discoverable findings"; else fail "null result never erases discoverable findings"; fi
  run bash "$RS" --collect "$CR" --invocation inv-partial --workspace "$CW" --review "$CW/final-review-inv-partial.md" --verdict 'not ready' --required absent-input.diff
  assert_eq "$code" 3 "missing declared direct input blocks collection completion"
  run bash "$RS" --collect "$CR" --invocation inv-null --workspace "$CW" --review none --verdict 'not ready'
  assert_eq "$code" 3 "null required review is a durable evidence gap"
  run bash "$RS" "$CR"
  [[ "$out" == *'review collection gaps:'* ]] && pass "status exposes collection gaps" || fail "status exposes collection gaps"
  run bash "$RS" --collect "$CR" --invocation inv-missing --workspace "$CW" --review "$CW/final-review-inv-missing.md" --verdict 'not ready'
  assert_eq "$code" 3 "missing required bundle remains pending"
  printf 'changed destination\n' > "$T/collect/run/reviews/inv-one/final-review-inv-one.md"
  run bash "$RS" --collect "$CR"
  assert_eq "$code" 3 "conflicting archive is not overwritten on replay"
  assert_eq "$(cat "$T/collect/run/reviews/inv-one/final-review-inv-one.md")" 'changed destination' "conflicting archive bytes retained for recovery"
  run bash "$S" --project "$CR" --keys
  assert_eq "$code" 0 "known inline sources remain valid through collection gap"
  assert_eq "$out" '' "supported rejected item stays off punch list while active defects stay open"
  cp "$CW/final-review-inv-one.md" "$T/collect/run/reviews/inv-one/final-review-inv-one.md"
  run bash "$RS" --collect "$CR"
  assert_eq "$code" 3 "unrelated missing collections remain gaps after local archive repair"
  if node - "$CR" <<'REPAIRED'
const fs=require('fs');const r=fs.readFileSync(process.argv[2],'utf8').split('\n').filter(l=>l.startsWith('- review-collection · ')).map(l=>JSON.parse(l.slice('- review-collection · '.length))).filter(r=>r.invocationId==='inv-one').at(-1);if(!r.complete||r.gaps.length)process.exit(1);
REPAIRED
  then pass "repaired collection appends completion after an earlier identical completion"; else fail "repaired collection appends completion after an earlier identical completion"; fi
else
  fail "collection-dependent archive/projection/status assertions unmeasured"
fi

echo "report-status --placement / --append"
mkdir -p "$T/place"
cat > "$T/place/clean.md" <<'R'
# super-auto run — x

idea: three outputs
- win rate
- draw rate
phase: code

approvals:
- run-mode · user · "go"
- top-split · human · x.1 LEAF

roastDesignRound: 2
roast-design:
- x-roast-design-1.md
graph-pass: depth 6→6 · applied 0
R
run bash "$RS" --placement "$T/place/clean.md"
assert_eq "$code" 0 "placement accepts records in their blocks and bullets in the verbatim idea"
assert_eq "$out" 'placement: ok' "placement prints ok"

# The 2026-11-26 run's shape: records appended by hand after the graph-pass scalar.
cp "$T/place/clean.md" "$T/place/scalar.md"
printf '%s\n' '- design-review · approved' '- review-collection · {"invocationId":"inv-a"}' >> "$T/place/scalar.md"
run bash "$RS" --placement "$T/place/scalar.md"
assert_eq "$code" 2 "placement fails a record after a later scalar key"
assert_has "$(cat "$T/err")" 'scalar.md:16: `- design-review` falls under `graph-pass:` (line 15), not approvals:' "placement names the record line and the key it falls under"
assert_has "$(cat "$T/err")" 'scalar.md:17: `- review-collection`' "placement reports every misplaced record"

cp "$T/place/clean.md" "$T/place/list.md"
sed -i 's/^graph-pass:.*$//' "$T/place/list.md"
printf '%s\n' '- finding-route · {"ref":"r","owner":"x"}' >> "$T/place/list.md"
run bash "$RS" --placement "$T/place/list.md"
assert_eq "$code" 2 "placement fails an approvals record under another list block"
assert_has "$(cat "$T/err")" '`- finding-route` falls under `roast-design:` (line 13)' "placement names the block that holds it"

printf '%s\n' 'idea: two parts' 'Requirements: fast' '- one' 'phase: code' 'approvals:' '- run-mode · user · "go"' > "$T/place/idea.md"
run bash "$RS" --placement "$T/place/idea.md"
assert_eq "$code" 0 "placement ignores non-record bullets, even after a Key: line in the verbatim idea"

printf '%s\n' 'phase: code' 'approvals:  ' '- top-split · human · x.1 LEAF' > "$T/place/ws.md"
run bash "$RS" --placement "$T/place/ws.md"
assert_eq "$code" 2 "placement fails a record whose block line is not exactly approvals:, as the readers do"

cp "$T/place/clean.md" "$T/place/append.md"
run bash "$RS" --append "$T/place/append.md" '- design-review · approved'
assert_eq "$code" 0 "append writes a record into a clean run.md"
assert_eq "$(sed -n 10,12p "$T/place/append.md")" '- top-split · human · x.1 LEAF
- design-review · approved' "append inserts after the block's last record"
assert_eq "$(sed -n 12p "$T/place/append.md")" '' "append keeps the blank line before later keys"
assert_eq "$(sed 11d "$T/place/append.md")" "$(cat "$T/place/clean.md")" "append changes nothing else"
run bash "$RS" --placement "$T/place/append.md"
assert_eq "$code" 0 "appended run.md passes placement"

cp "$T/place/scalar.md" "$T/place/refused.md"
run bash "$RS" --append "$T/place/refused.md" '- decision · orchestrator · x'
assert_eq "$code" 2 "append refuses a run.md that already has misplaced records"
assert_has "$(cat "$T/err")" 'APPEND_REFUSED' "append names the refusal"
assert_eq "$(cat "$T/place/refused.md")" "$(cat "$T/place/scalar.md")" "refused append leaves run.md unchanged"

printf 'phase: design\nspec: s.md\n' > "$T/place/noblock.md"
run bash "$RS" --append "$T/place/noblock.md" '- run-mode · user · "go"'
assert_eq "$code" 0 "append adds a missing approvals block"
assert_eq "$(cat "$T/place/noblock.md")" 'phase: design
spec: s.md
approvals:
- run-mode · user · "go"' "missing block is added at the end with the record"

printf 'phase: design\napprovals:\nspec: s.md' > "$T/place/empty.md"
run bash "$RS" --append "$T/place/empty.md" '- run-mode · user · "go"'
assert_eq "$(cat "$T/place/empty.md")" 'phase: design
approvals:
- run-mode · user · "go"
spec: s.md' "append fills an empty block in a file without a final newline"

for bad in 'design-review · approved' '- design-review approved' $'- decision · a\n- decision · b'; do
  run bash "$RS" --append "$T/place/clean.md" "$bad"
  assert_eq "$code" 2 "append rejects a malformed record: ${bad%%$'\n'*}"
done

echo "=== report-status --collect: repo-relative paths in committed records ==="
# run.md is committed: its collection records name the workspace relative to the repo
# root, never a home directory. Legacy absolute records keep their spelling and still read.
P="$T/relpaths/repo"; mkdir -p "$P/docs/runs/r" "$P/.superpowers/sdd/e-plan"
git -C "$P" init -q
PR="$P/docs/runs/r/run.md" PW="$P/.superpowers/sdd/e-plan"
review_ready() { printf '## Verdict\nready\n## Must-fix\nnone\n## Deferred OK\nnone\n## Untested scope\nnone\n' > "$PW/final-review-$1.md"; }
last_record() { node -e 'const r=require("fs").readFileSync(process.argv[1],"utf8").split("\n").filter(l=>l.startsWith("- review-collection · ")).map(l=>JSON.parse(l.slice(22))).filter(r=>r.invocationId===process.argv[2]).at(-1);console.log(r.workspace+" "+r.reviewPath+" "+r.complete)' "$PR" "$1"; }
printf 'phase: code\napprovals:\n' > "$PR"
review_ready inv-new
run bash "$RS" --collect "$PR" --invocation inv-new --workspace "$PW" --review "$PW/final-review-inv-new.md" --verdict ready
assert_eq "$code" 0 "absolute CLI paths collect inside the repo"
assert_eq "$(last_record inv-new)" ".superpowers/sdd/e-plan .superpowers/sdd/e-plan/final-review-inv-new.md true" "new record is repo-relative"
case "$(cat "$PR")" in *"$P"*|*"$HOME"*) fail "run.md carries no absolute local prefix" ;; *) pass "run.md carries no absolute local prefix" ;; esac
cp "$PR" "$T/relpaths/before.md"
run bash "$RS" --collect "$PR"
assert_eq "$code" 0 "repo-relative record replays from another cwd"
cmp -s "$PR" "$T/relpaths/before.md" && pass "replay of a repo-relative record changes nothing" || fail "replay of a repo-relative record changes nothing"
printf -- '- review-collection · {"invocationId":"inv-rel","workspace":".superpowers/sdd/e-plan","reviewPath":".superpowers/sdd/e-plan/final-review-inv-rel.md","review":"pending","required":[],"settled":false}\n' >> "$PR"
review_ready inv-rel
ln -s "$P" "$T/relpaths/link"
run bash "$RS" --collect "$PR" --invocation inv-rel --workspace "$T/relpaths/link/.superpowers/sdd/e-plan" --review "$T/relpaths/link/.superpowers/sdd/e-plan/final-review-inv-rel.md" --verdict ready
assert_eq "$code" 0 "relative pending intent settles from a symlinked absolute spelling"
assert_eq "$(last_record inv-rel)" ".superpowers/sdd/e-plan .superpowers/sdd/e-plan/final-review-inv-rel.md true" "settled intent keeps its repo-relative form"
printf -- '- review-collection · {"invocationId":"inv-legacy","workspace":"%s","reviewPath":"%s/final-review-inv-legacy.md","review":"pending","required":[],"settled":false}\n' "$PW" "$PW" >> "$PR"
review_ready inv-legacy
run bash "$RS" --collect "$PR" --invocation inv-legacy --workspace "$PW" --review "$PW/final-review-inv-legacy.md" --verdict ready
assert_eq "$code" 0 "legacy absolute intent still settles"
assert_eq "$(last_record inv-legacy)" "$PW $PW/final-review-inv-legacy.md true" "legacy invocation keeps its absolute spelling"
review_ready inv-cwd
run bash -c 'cd "$1" && bash "$2" --collect "$3" --invocation inv-cwd --workspace .superpowers/sdd/e-plan --review .superpowers/sdd/e-plan/final-review-inv-cwd.md --verdict ready' _ "$T" "$RS" "$PR"
assert_eq "$code" 0 "relative arguments from another cwd resolve against the repo root"
assert_eq "$(last_record inv-cwd)" ".superpowers/sdd/e-plan .superpowers/sdd/e-plan/final-review-inv-cwd.md true" "relative arguments record the repo-relative form"
run bash "$RS" "$PR"
[[ "$out" != *'review collection gaps:'* ]] && pass "status reads mixed relative and legacy records without gaps" || fail "status reads mixed relative and legacy records without gaps"
mkdir -p "$T/relpaths/outside"; printf '## Verdict\nready\n## Must-fix\nnone\n## Deferred OK\nnone\n## Untested scope\nnone\n' > "$T/relpaths/outside/final-review-inv-out.md"
run bash "$RS" --collect "$PR" --invocation inv-out --workspace "$T/relpaths/outside" --review "$T/relpaths/outside/final-review-inv-out.md" --verdict ready
assert_eq "$code" 0 "workspace outside the repo still collects"
assert_eq "$(last_record inv-out)" "$T/relpaths/outside $T/relpaths/outside/final-review-inv-out.md true" "workspace outside the repo stays absolute"

if [ "$FAILURES" -eq 0 ]; then echo "All super-auto script tests passed"; else echo "$FAILURES failure(s)"; exit 1; fi
