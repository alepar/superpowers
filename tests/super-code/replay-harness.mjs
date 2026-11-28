#!/usr/bin/env node
// Replay harness for the canonical coordinator script, skills/super-code/coordinator.js (dryRun
// args and stub tables live in skills/super-code/coordinator-workflow.md).
//
// Why this exists: every recorded validation of that script before 2026-08 was dryRun-only, and
// dryRun stubs never return null and never reference a missing file — so the entire class of
// defects the first live run hit (null agent() results crashing or fabricating success, reviewer
// file parameters never supplied) was structurally invisible to it. This harness stubs the
// Workflow runtime's hooks (agent/log/phase/pipeline/parallel) in-process and drives full rounds:
//
// - "dryrun" mode replays the three recorded dryRun scenarios (canonical, fix-pass-blocked,
//   parked) from the doc's own ```json args blocks, answering each stub prompt with its embedded
//   JSON — same counts, no model spend.
// - "live-sim" mode runs with dryRun:false, so the REAL prompt builders execute and their text
//   can be asserted (the thing the doc says no dryRun can ever prove), with canned answers keyed
//   by dispatch label — and any label's answer can be null, or an array consumed per call whose
//   entries can be null, to model a subagent dying on a terminal API error (transiently or
//   permanently).
//
// No dependencies. Run: node tests/super-code/replay-harness.mjs

import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import os from 'node:os'
import { execFileSync, spawnSync, spawn } from 'node:child_process'

const here = path.dirname(fileURLToPath(import.meta.url))
const skillDir = path.join(here, '..', '..', 'skills', 'super-code')
const docPath = path.join(skillDir, 'coordinator-workflow.md')
const doc = readFileSync(docPath, 'utf8')
const implementerTemplate = readFileSync(path.join(skillDir, 'implementer-prompt.md'), 'utf8')
const reviewerTemplate = readFileSync(path.join(skillDir, 'task-reviewer-prompt.md'), 'utf8')

// Fixture teardown must not depend on the inspection/cleanup helper being tested.
async function withFixtureProcesses(run) {
  const owned = []
  const own = child => {
    if (!Number.isSafeInteger(child.pid) || child.pid <= 1) throw new Error('fixture did not supply an owned PID')
    owned.push(child); child.unref?.(); return child
  }
  try { return await run(own) }
  finally {
    const exits = owned.filter(c => c.once && c.exitCode === null && c.signalCode === null)
      .map(c => new Promise(resolve => { c.ref(); c.once('exit', resolve) }))
    for (const child of owned) {
      if (child.once && (child.exitCode !== null || child.signalCode !== null)) continue
      try { process.kill(child.pid, 'SIGKILL') }
      catch (e) { if (e.code !== 'ESRCH') throw e }
    }
    await Promise.all(exits)
  }
}

function fixtureProcessAlive(pid) {
  const r = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' })
  if (r.error || typeof r.stdout !== 'string' || r.stderr?.trim() || ![0, 1].includes(r.status) || (r.status === 0 && !r.stdout.trim())) {
    throw new Error(`process inspection unavailable for fixture PID ${pid}`)
  }
  const st = r.stdout.trim()
  return st !== '' && !st.startsWith('Z')
}

// ---------- extraction ----------

function extractScript() {
  return readFileSync(path.join(skillDir, 'coordinator.js'), 'utf8').replace(/^export const meta/m, 'const meta')
}

function extractJsonBlocks() {
  const out = []
  const re = /```json\n([\s\S]*?)\n```/g
  let m
  while ((m = re.exec(doc))) out.push(JSON.parse(m[1]))
  return out
}

const scriptBody = extractScript()
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const scriptFn = new AsyncFunction('args', 'agent', 'log', 'phase', 'pipeline', 'parallel', 'budget', 'workflow', 'setTimeout', 'clearTimeout', scriptBody)

// ---------- runtime stubs ----------

// canned: { [label]: value | value[] | fn } — arrays are consumed one entry per call, clamped to
// the last entry; an entry (or the whole value) of null models a dead subagent. A FUNCTION value
// is awaited with a context `{ waitFor(label), counts, trace }` — `waitFor` resolves once a
// dispatch with that label has been observed (immediately if it already was), which lets a
// scenario build stragglers and cross-task orderings without timers. In dryrun mode canned is
// ignored and each stub prompt's embedded JSON is the answer, except labels listed in
// nullLabels, which return null (dryRun stubs can't model null — that is the point of this knob).
// `maxOpen` (returned) tracks the concurrent-in-flight high-water mark per label KIND (the text
// before the first ':') — `maxOpen.merge === 1` is the single-flight merge invariant.
// `timeoutMs` converts a deadlock (e.g. a reintroduced dispatch/merge barrier that makes a
// waitFor unsatisfiable) into a test failure instead of a hang.
async function run({ args, canned = {}, nullLabels = new Set(), nullAll = false, timeoutMs = 15000, readinessTimers = { setTimeout, clearTimeout } }) {
  const trace = []
  const logs = []
  const counts = {}
  const open = {}
  const maxOpen = {}
  const seen = new Set()
  const waiters = []
  let error = null

  const waitFor = label => seen.has(label)
    ? Promise.resolve()
    : new Promise(res => waiters.push({ label, res }))

  async function agent(prompt, opts = {}) {
    // Existing scenarios address logical operations; preserve the actual producer label
    // in opts and records for journal/profile contract tests.
    const label = (opts.label ?? '<unlabelled>')
      .replace(/^(close-only:[^:]+):(verification|landed)$/, '$1')
      .replace(/^(ledger:[^:]+):verification-settlement(?=:|$)/, '$1')
    const kind = label.split(':')[0]
    trace.push({ label, phase: opts.phase, prompt, opts })
    counts[label] = (counts[label] ?? 0) + 1
    seen.add(label)
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].label === label) { waiters[i].res(); waiters.splice(i, 1) }
    }
    open[kind] = (open[kind] ?? 0) + 1
    maxOpen[kind] = Math.max(maxOpen[kind] ?? 0, open[kind])
    try {
      if (nullAll || nullLabels.has(label)) return null
      if (args.dryRun) {
        const marker = 'Return exactly this JSON as your structured output: '
        const i = prompt.lastIndexOf(marker)
        if (i === -1) throw new Error(`dryrun stub prompt without JSON payload for ${label}`)
        return JSON.parse(prompt.slice(i + marker.length))
      }
      if (!(label in canned)) {
        // Dispatches that fire in nearly every live-sim scenario whatever its point — the Finish
        // Metrics block (unconditional), the Finish reconciliation (whenever escalated/pendingRetry
        // is non-empty), the mandatory sweep (whenever work landed), and each task's batched
        // `ledger:<id>` flush — default to no-op answers here; a scenario that cares about one
        // overrides its key explicitly.
        if (label.startsWith('close-check:')) return { closed: (prompt.match(/read its status: ([^.]+)\./)?.[1] ?? '').split(', ') }
        if (label === 'read-ledger:finish' || label === 'read-ledger:finish:retry') return { text: '# ledger-digest: 0 of 1 lines', reviewBase: SHA('a'), reviewHead: SHA('b') }
        if (label === 'ledger-append:metrics' || label.startsWith('ledger-append:recovery:')) return { appended: true }
        if (label === 'reconcile-buckets') return { closed: [] }
        if (label === 'assemble:final') return { dir: FR_DIR, exit: 0, fits: 'fits: yes (12000 of 80000)', clusterFits: [], clusters: 0 }   // the final review's assembler pre-step: fits
        if (label === 'sweep') return 'abc1234 — 1 passed, 0 failed, 0 errors, 0 skipped; failing: none; command: <project test command>'
        if (label === 'ledger-append:sweep') return { appended: true }
        if (label.startsWith('ledger:')) return { appended: true }   // a task's batched ledger flush
        if (label === 'plan-rest') return { planPath: '', mapping: [] }   // round 1's second planner: nothing more to map
        if (label === 'worktree-sweep') return { lines: [] }   // the Finish worktree backstop: nothing left to sweep
        throw new Error(`no canned answer for label ${label}`)
      }
      let v = canned[label]
      if (Array.isArray(v)) v = v[Math.min(counts[label] - 1, v.length - 1)]
      v = typeof v === 'function' ? await v({ waitFor, counts, trace }) : v
      // Ledger reads echo scripts/ledger-digest, whose first line counts what it kept: fixtures written
      // as bare ledger text get that header added (a fixture that sets its own header is left alone).
      if (label.startsWith('read-ledger') && v && typeof v.text === 'string' && v.text.trim() && !v.text.startsWith('# ledger-')) {
        const n = v.text.split('\n').filter(l => l.trim()).length
        v = { ...v, text: `# ledger-digest: ${n} of ${n} lines\n${v.text}` }
      }
      return v
    } finally {
      open[kind]--
    }
  }

  async function pipeline(items, ...stages) {
    return Promise.all(items.map(async (item, i) => {
      let prev = item
      for (const stage of stages) {
        try { prev = await stage(prev, item, i) } catch { return null }
      }
      return prev
    }))
  }

  async function parallel(thunks) {
    return Promise.all(thunks.map(t => Promise.resolve().then(t).catch(() => null)))
  }

  const budget = { total: null, spent: () => 0, remaining: () => Infinity }
  const workflow = () => { throw new Error('workflow() not available in replay') }

  const records = []
  let tick = 0
  const observedAgent = async (prompt, opts) => {
    const record = { label: opts.label, phase: opts.phase, start: ++tick, prompt }
    records.push(record)
    try { return record.result = await agent(prompt, opts) }
    finally { record.end = ++tick }
  }
  let result = null
  let timer = null
  try {
    result = await Promise.race([
      scriptFn(args, observedAgent, m => logs.push(m), () => {}, pipeline, parallel, budget, workflow, readinessTimers.setTimeout, readinessTimers.clearTimeout),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`HARNESS TIMEOUT after ${timeoutMs}ms — an unsatisfied waitFor usually means a dispatch/merge barrier was reintroduced`)), timeoutMs) }),
    ])
  } catch (e) {
    error = e
  } finally {
    if (timer) clearTimeout(timer)
    for (const w of waiters) w.res()  // release stranded waiters so node can exit
  }
  return { result, trace, records, logs, counts, maxOpen, error }
}

// ---------- assertion plumbing ----------

let failures = 0
let passes = 0
let currentScenario = ''

function scenario(name) {
  currentScenario = name
  console.log(`\n## ${name}`)
}

function check(cond, description, detail) {
  if (cond) { passes++; console.log(`  [PASS] ${description}`) }
  else {
    failures++
    console.log(`  [FAIL] ${description}`)
    if (detail !== undefined) console.log(`         ${String(detail).slice(0, 400)}`)
  }
}

function promptOf(trace, label) {
  const hit = trace.find(t => t.label === label)
  return hit ? hit.prompt : null
}

function assertNoThrow(out) {
  check(!out.error, 'run completes without throwing', out.error && (out.error.stack || out.error.message))
}

function assertBucketsDisjoint(result) {
  if (!result) { check(false, 'buckets well-formed (no result returned)'); return }
  const { completed = [], escalated = [], pendingRetry = [], parked = [] } = result
  const pairs = [['completed', completed, 'escalated', escalated],
                 ['completed', completed, 'pendingRetry', pendingRetry],
                 ['escalated', escalated, 'pendingRetry', pendingRetry]]
  for (const [an, a, bn, b] of pairs) {
    const overlap = a.filter(x => b.includes(x))
    check(overlap.length === 0, `no id in both ${an} and ${bn}`, JSON.stringify(overlap))
  }
  const strayParked = parked.filter(x => !completed.includes(x))
  check(strayParked.length === 0, 'parked is a subset of completed', JSON.stringify(strayParked))
  for (const k of ['completed', 'escalated', 'pendingRetry', 'parked']) {
    check(Array.isArray(result[k]), `return carries array bucket '${k}'`)
  }
  check(typeof result.stalled === 'boolean', "return carries boolean 'stalled'")
  check(typeof result.stopReason === 'string', "return carries 'stopReason'", JSON.stringify(result.stopReason))
  // Task 6: additive — an array of exactly four strings, alongside `sweep`, never replacing it.
  check(Array.isArray(result.metrics) && result.metrics.length === 4 && result.metrics.every(l => typeof l === 'string'),
    "return carries 'metrics' as an array of exactly four strings", JSON.stringify(result.metrics))
}

// ---------- shared live-sim fixtures ----------

const EPIC = 'bd-100'
const BRANCH = 'epic-bd-100-integration'
const ROOT = '/repo'
const IW = `${ROOT}/.worktrees/${BRANCH}` // where the plan actually lands in a real run
const PLANDIR = `${IW}/.superpowers/sdd/${EPIC}-plan`
const PLANPATH = `${PLANDIR}/${EPIC}-plan.md`
// liveArgs sets no integrationWorktree, so the script derives it from the branch; the final review's
// workspace, assembled directory and handoff file hang off that path (runTag falls back to the epic).
const FR_WS = `.worktrees/${BRANCH}/.superpowers/sdd/${EPIC}-plan`
const REVIEW_PATH = `${FR_WS}/final-review-${EPIC}.md`
const FR_DIR = `${FR_WS}/assembled/final-review-${EPIC}-final`

const SHA = c => c.repeat(40)

// Mirrors the coordinator script's own `LEDGER_LINE_RE` (see coordinator-workflow.md) — kept as a
// literal copy, not extracted from the doc, because this harness already extracts and RUNS the
// script itself (extractScript) and a self-referential extraction of one more regex out of that
// same text would just move the sync risk, not remove it; a drift here is caught the same way any
// other doc/harness mismatch is, by a failing assertion.
const LEDGER_LINE_RE = /^Task\s+(\S+)\s+\(([^)]+)\):\s*(.*)$/
// Pulls the actual ledger payload out of a real ledgerAppendPrompt dispatch's prompt text — the
// text inside each `<ledger-line>` tag that prompt wraps every line in (see `ledgerAppendPrompt`
// in coordinator-workflow.md) — so assertions check the LINES, not the instruction prose.
function extractLedgerLines(promptText) {
  return [...String(promptText ?? '').matchAll(/<ledger-line>([^\n]*?)<\/ledger-line>/g)].map(m => m[1])
}
function extractLedgerLine(promptText) {
  return extractLedgerLines(promptText)[0] ?? null
}
// A task's ledger lines are batched: everything the task noted (fix pass, Merge:, completion,
// minors, blocker outcome) is written by one `ledger:<id>` flush when its chain ends — or its
// `:retry` when that flush returned null. These collect every line written for one id, in order.
function taskLedgerLines(trace, id, { retry = false, recovery = false } = {}) {
  const label = retry ? `ledger:${id}:retry` : `ledger:${id}`
  return trace.filter(t => t.label === label).flatMap(t => extractLedgerLines(t.prompt)).filter(l => recovery || !l.startsWith('Recovery:'))
}
function taskLedgerLine(trace, id, re, opts) {
  return taskLedgerLines(trace, id, opts).find(l => re.test(l)) ?? null
}
// Mirrors the coordinator script's own `defaultTestPathspecs` (spec §5) — kept here, not
// imported from the script, since the script has no module exports of its own (it's an
// AsyncFunction body extracted from the doc's fence, see `extractScript`). The prompt-text
// assertions above already prove the SAME array appears in a real dispatch; this copy is only
// for the fixture-repo scenario below, which needs the literal list to hand to a real
// subprocess `git diff` — a change to the script's list without updating this copy would show
// up there as a spurious pass/fail, not silently.
const defaultTestPathspecsForFixtureTest = [
  'tests/**', 'test/**', 'spec/**', '**/tests/**', '**/test/**', '**/spec/**',
  '*_test.*', '*.test.*', 'test_*.*', '*_spec.*', '*.spec.*',
  '**/*_test.*', '**/*.test.*', '**/test_*.*', '**/*_spec.*', '**/*.spec.*',
]

const MODELS = { planner: 'opus', implementer: 'sonnet', reviewer: 'sonnet', mechanical: 'sonnet', triage: 'opus', finalReview: 'opus' }
const cfg = (extra = {}) => ({ concurrency: 4, models: MODELS, ...extra })
const SKILLS = '/abs/superpowers/skills'

function liveArgs(overrides = {}) {
  return {
    epicId: EPIC,
    invocationId: EPIC,
    integrationBranch: BRANCH,
    skillsRoot: SKILLS,
    dryRun: false,
    config: cfg(),
    ...overrides,
  }
}

// One-task happy-path canned set: bd-101 briefs, implements, reviews CLEAN, merges. Ready drains
// on the second round. Override pieces per scenario.
function oneTaskCanned(overrides = {}) {
  return {
    'read-ledger': { text: '# ledger-status: missing' },
    'ledger-append:launch': { appended: true },
    'ledger-append:detector': { appended: true },
    'edge-audit:1': { openLeaves: 0, depth: 1, changes: [], summary: 'stub audit' },
    'edge-audit:2': { openLeaves: 0, depth: 1, changes: [], summary: 'stub audit' },
    'edge-audit:3': { openLeaves: 0, depth: 1, changes: [], summary: 'stub audit' },
    'ledger-append:edge-audit:1': { appended: true },
    'ledger-append:edge-audit:2': { appended: true },
    'ledger-append:edge-audit:3': { appended: true },
    'close-epics': { rootClosed: false, closedThisRun: [] },
    'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }],
    'bd-ready-topup': { ids: [] },
    'bd-ready-recheck': { ids: [] },
    'plan': { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: ['src/a.js'] }] },
    'impl:bd-101': { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), head: SHA('c'), files: ['src/a.js'] },
    'review:bd-101': { id: 'bd-101', status: 'CLEAN' },
    'fix:bd-101': { id: 'bd-101', status: 'FIXED', head: SHA('f') },
    'merge:bd-101': { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, head: SHA('b'), mergeBase: SHA('a'), rebaseConflictFiles: 0 },
    'read-ledger:finish': { reviewBase: SHA('a'), reviewHead: SHA('b'), text: '# ledger-digest: 0 of 1 lines' },
    'ledger-append:metrics': { appended: true },
    'assemble:final': { dir: FR_DIR, exit: 0, fits: 'fits: yes (12000 of 80000)', clusterFits: [], clusters: 0 },
    'final-review': { verdict: 'ready', path: REVIEW_PATH },
    ...overrides,
  }
}

// ---------- template-literal span scan (issue #2 defect 7) ----------
// `node --check` passes a script whose template-literal boundaries MOVED: a raw backtick in
// prose inserted into a literal terminates it early, the rest of the prompt becomes code (or
// vice versa), and the file often remains syntactically valid — node is right to accept it,
// and the Workflow runtime (or the prompt content) is silently wrong. The detector is span
// accounting: scan the script with a string/comment/template-aware state machine and compare
// the top-level template-literal count against the recorded baseline below. An unintended
// span change is the signature of the backtick-in-prose trap; update the baseline ONLY
// alongside an edit that deliberately adds or removes a template literal.
function scanTemplateSpans(src) {
  const spans = []
  let state = 'code'            // code | line | block | str1 | str2 | tpl
  const tplDepth = []           // ${} nesting: each entry is the brace depth inside one ${...}
  let start = -1
  let prevSig = ''              // last significant char in code state, for regex-vs-division
  for (let i = 0; i < src.length; i++) {
    const c = src[i], n = src[i + 1]
    if (state === 'line') { if (c === '\n') state = 'code'; continue }
    if (state === 'block') { if (c === '*' && n === '/') { state = 'code'; i++ } continue }
    if (state === 'str1') { if (c === '\\') i++; else if (c === "'") state = 'code'; continue }
    if (state === 'str2') { if (c === '\\') i++; else if (c === '"') state = 'code'; continue }
    if (state === 'tpl') {
      if (c === '\\') { i++; continue }
      if (c === '$' && n === '{') { tplDepth.push(0); state = 'code'; i++; continue }
      if (c === '`') { state = 'code'; spans.push([start, i]); prevSig = '`' }
      continue
    }
    // code state
    if (c === '/' && n === '/') { state = 'line'; i++; continue }
    if (c === '/' && n === '*') { state = 'block'; i++; continue }
    if (c === '/' && /[=(,:;!&|?{}[+\-*%~^<>]/.test(prevSig)) {
      // regex literal: skip to its unescaped closing /, honoring character classes
      let cls = false
      for (i++; i < src.length; i++) {
        const r = src[i]
        if (r === '\\') { i++; continue }
        if (r === '[') cls = true
        else if (r === ']') cls = false
        else if (r === '/' && !cls) break
      }
      prevSig = '/'
      continue
    }
    if (c === "'") { state = 'str1'; continue }
    if (c === '"') { state = 'str2'; continue }
    if (c === '`') { if (tplDepth.length === 0) start = i; state = 'tpl'; continue }
    if (tplDepth.length > 0) {
      if (c === '{') tplDepth[tplDepth.length - 1]++
      else if (c === '}') {
        if (tplDepth[tplDepth.length - 1] === 0) { tplDepth.pop(); state = 'tpl'; continue }
        tplDepth[tplDepth.length - 1]--
      }
    }
    if (!/\s/.test(c)) prevSig = c
  }
  return { spans, clean: state === 'code' && tplDepth.length === 0 }
}
// ---------- scenarios ----------

// Regression: holding a verification child's slot while awaiting its parent prevents a
// failed parent from acquiring the same slot to settle and cancel its descendants.
async function verificationParentSettlement() {
  const identity = { sourceTree: SHA('d'), command: 'node smoke.mjs', configuration: 'local' }
  const evidence = [{ ...identity, kind: 'live', outcome: 'pass', location: 'evidence/live.log' }]
  const verification = { completionKind: 'verification-only', base: SHA('a'), head: SHA('a'), sourceTree: SHA('d'), files: [], evidence, requiredLiveChecks: [identity] }
  for (const { name, ordinary = false, success = false, cap = 1 } of [
    { name: 'failed parent and verification child at cap 1' },
    { name: 'failed parent and ordinary child at cap 1', ordinary: true },
    { name: 'successful parent and verification child at cap 1', success: true },
    { name: 'failed parent and verification child at cap 2', cap: 2 },
  ]) {
    scenario('verification parent settlement: ' + name)
    let parentReturned = false
    let closedBeforeParent = false
    const canned = oneTaskCanned({
      'plan': { planPath: PLANPATH, mapping: [
        { n: 1, id: 'bd-101', files: ['parent'], deps: [] },
        { n: 2, id: 'bd-102', files: ['child'], deps: ['bd-101'] },
      ] },
      'review-bead:bd-101': { reviewBead: 'bd-101-rv', implClosed: true, created: true },
      'impl:bd-102': ordinary ? { status: 'IMPLEMENTED', base: SHA('a'), head: SHA('c'), files: [] } : { ...verification, status: 'IMPLEMENTED' },
      'review:bd-102': ordinary ? { status: 'CLEAN' } : { ...verification, status: 'CLEAN' },
      'merge:bd-101': async ctx => {
        await ctx.waitFor('review:bd-102')
        // A full event-loop turn lets the child consume its CLEAN review and reach
        // the parent wait before the parent's merge outcome becomes available.
        await new Promise(resolve => setImmediate(resolve))
        parentReturned = true
        return success
          ? { merged: true, mergeExit: 0, mergeHead: true, head: SHA('b'), mergeBase: SHA('a') }
          : { merged: false, blockerBead: 'bd-108', rebaseConflictFiles: 1 }
      },
      'reopen:bd-101': { reopened: ['bd-101'] },
      'discard:bd-102': { discarded: true, reopened: [] },
      'triage:bd-101': { decision: 'ESCALATE', detail: 'parent merge conflict' },
      'notify:bd-101': { sent: true },
      'close-only:bd-102': () => { closedBeforeParent = !parentReturned; return { status: 'CLOSED' } },
    })
    const out = await run({ args: liveArgs({ config: cfg({ concurrency: cap, runtimeSlots: 4 }) }), canned, timeoutMs: 1000 })
    assertNoThrow(out)
    check(out.counts['review:bd-102'] === 1 && parentReturned, 'child reached review before the parent merge returned', JSON.stringify(out.counts))
    if (success) {
      check(JSON.stringify(out.result?.completed) === '["bd-101","bd-102"]', 'both tasks complete after successful parent settlement', JSON.stringify(out.result?.completed))
      check(out.counts['close-only:bd-102'] === 1 && !closedBeforeParent && !out.counts['merge:bd-102'] && !out.counts['discard:bd-102'], 'verification closes only after parent success without merge or discard')
      check(out.result?.verificationCompletions?.[0]?.evidence?.[0]?.location === 'evidence/live.log', 'successful completion retains reviewed source-bound evidence')
    } else {
      check(out.counts['reopen:bd-101'] === 1 && out.counts['triage:bd-101'] === 1 && out.result?.escalated?.includes('bd-101'), 'failed parent reopens and reaches triage', JSON.stringify(out.counts))
      check(out.counts['discard:bd-102'] === 1 && !out.counts['close-only:bd-102'] && !out.counts['merge:bd-102'], 'cancelled child is discarded once without closing or merging')
      check(out.result?.completed?.length === 0 && out.result?.verificationCompletions?.length === 0, 'failed parent cannot produce a verification completion')
      check(taskLedgerLines(out.trace, 'bd-102').some(line => line.includes('cancelled (parent bd-101')), 'child cancellation remains in the task ledger')
    }
    check(!out.logs.some(line => line.includes('REJECTED')), 'settlement does not hide a rejected task chain')
  }
  for (const { held = false, external } of [
    {}, { held: true }, { external: 'open' }, { external: 'unavailable' },
    { external: 'exhausted' }, { external: 'opaque' }, { external: 'closed' },
  ]) {
    scenario('verification parent settlement: reacquisition ' + (external ? 'refreshes tracker ' + external : held ? 'observes a new merge hold' : 'respects another active task'))
    let holderRunning = false
    let trackerChanged = false
    const observations = []
    let holderFinished = false
    let closedDuringOtherWork = false
    const canned = oneTaskCanned({
      ...(external ? {
        'bd-ready': [{ ids: ['bd-101', 'bd-102'] }, { ids: [] }],
        'bd-ready-topup': () => {
          const status = trackerChanged && external !== 'closed' ? 'open' : 'closed'
          observations.push(status)
          return trackerChanged && external === 'unavailable' ? null : {
            ids: trackerChanged && external === 'opaque' ? [] : ['bd-102'],
            observations: [{ id: 'bd-199', kind: 'gate', status }],
          }
        },
      } : {}),
      'plan': { planPath: PLANPATH, mapping: [
        { n: 1, id: 'bd-101', files: ['parent'], deps: [] },
        { n: 2, id: 'bd-102', files: ['child'], deps: external && external !== 'opaque' ? ['bd-101', 'bd-199'] : ['bd-101'], opaque: external === 'opaque' },
        { n: 3, id: 'bd-103', files: ['sibling'], deps: ['bd-101'] },
        { n: 4, id: 'bd-104', files: ['holder'], deps: ['bd-101'] },
      ] },
      'review-bead:bd-101': { reviewBead: 'bd-101-rv', implClosed: true, created: true },
      'impl:bd-102': { ...verification, status: 'IMPLEMENTED' },
      'review:bd-102': { ...verification, status: 'CLEAN' },
      'merge:bd-101': async ctx => {
        await ctx.waitFor('impl:bd-103')
        return { merged: true, mergeExit: 0, mergeHead: true, head: SHA('b'), mergeBase: SHA('a') }
      },
      'impl:bd-103': async ctx => {
        await ctx.waitFor('close-check:bd-101')
        await new Promise(resolve => setImmediate(resolve))
        return { status: 'IMPLEMENTED', base: SHA('a'), head: SHA('c'), files: [] }
      },
      'review:bd-103': { status: 'CLEAN' },
      'merge:bd-103': held ? { merged: false, dirty: ['M caller-file'] }
        : { merged: true, mergeExit: 0, mergeHead: true, head: SHA('b'), mergeBase: SHA('a') },
      'impl:bd-104': async ctx => {
        holderRunning = true
        trackerChanged = true
        await ctx.waitFor('merge:bd-103')
        // Keep the slot occupied until the merge result (and any lane hold) is consumed.
        await new Promise(resolve => setImmediate(resolve))
        holderRunning = false
        holderFinished = true
        return null
      },
      'close-only:bd-102': () => {
        closedDuringOtherWork = holderRunning || !holderFinished
        return { status: 'CLOSED' }
      },
    })
    const out = await run({ args: liveArgs({ config: cfg({ concurrency: 1, runtimeSlots: 4, ...(external === 'exhausted' ? { topUpQueryCap: 1 } : {}) }) }), canned, timeoutMs: 1000 })
    assertNoThrow(out)
    check(holderFinished && out.counts['review:bd-102'] === 1 && out.counts['merge:bd-103'] === 1, 'other task uses the released slot and settles while verification waits', JSON.stringify(out.counts))
    if (external && external !== 'closed') {
      check(!out.counts['close-only:bd-102'] && !out.result?.completed?.includes('bd-102') && out.result?.verificationCompletions?.length === 0, 'changed or unavailable tracker facts withhold verification closure', JSON.stringify({ observations, completed: out.result?.completed }))
      const reason = external === 'exhausted' ? 'fresh tracker observation unavailable' : external === 'opaque' ? 'tracker does not report task ready' : external === 'unavailable' ? 'dependency observation unavailable' : 'bd-199: open'
      check(out.logs.some(line => line.includes('bd-102: admission held') && line.includes(reason)), 'fresh admission retains the specific tracker hold reason', out.logs.filter(line => line.includes('admission')).join('\n'))
      check(observations.length === (external === 'exhausted' ? 1 : 2), 'bounded lookup refreshes once or preserves exhausted-budget hold', JSON.stringify(observations))
    } else if (held) {
      check(out.result?.stopReason === 'integration-blocked' && !out.counts['close-only:bd-102'], 'new merge hold prevents verification closure after reacquisition')
      check(!out.result?.completed?.includes('bd-102') && out.result?.verificationCompletions?.length === 0, 'held verification remains recoverable without a completion claim')
      check(out.logs.some(line => line.includes('bd-102: admission held') && line.includes('merge lane held')), 'fresh admission explains the withheld closure')
    } else {
      check(out.result?.completed?.includes('bd-102') && out.counts['close-only:bd-102'] === 1 && !closedDuringOtherWork, 'verification reacquires capacity before closing without overlapping the active task')
      if (external) check(JSON.stringify(observations) === '["closed","closed"]', 'fresh closed tracker control still permits completion')
    }
    check(!out.logs.some(line => line.includes('REJECTED')), 'capacity handoff does not hide a rejected chain')
  }
}

async function main() {
  await verificationParentSettlement()
  if (process.argv.includes('--verification-parent-settlement')) {
    console.log(`\n${passes} passed, ${failures} failed`)
    process.exit(failures ? 1 : 0)
  }
  scenario('source-bound check evidence is independent of implementation and review status')
  {
    const identity = { sourceTree: SHA('d'), command: 'node smoke.mjs', configuration: 'target=staging' }
    const record = (kind, outcome, location) => ({ ...identity, kind, outcome, location })
    const evidence = [record('live', 'pass', 'evidence/live.log'), record('simulated', 'pass', 'evidence/sim.log'), record('fallback', 'pass', 'evidence/fallback.log'), record('live', 'fail', 'evidence/fail.log'), record('live', 'unavailable', 'evidence/unavailable.log')]
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({
      'impl:bd-101': { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), head: SHA('c'), files: ['src/a.js'], evidence },
      'review:bd-101': { id: 'bd-101', status: 'CLEAN', evidence: [record('simulated', 'pass', 'review/sim.log')], requiredLiveChecks: [identity] },
    }) })
    assertNoThrow(out)
    const measured = out.result?.checkEvidence
    const fields = ['sourceTree', 'command', 'configuration', 'kind', 'outcome', 'location']
    check(JSON.stringify(measured?.records?.map(r => fields.map(k => r[k]))) === JSON.stringify([...evidence, record('simulated', 'pass', 'review/sim.log')].map(r => fields.map(k => r[k]))), 'complete evidence survives both RESULT producers without changing provenance', JSON.stringify(measured))
    check(measured?.records?.[0]?.dispatch === 'impl:bd-101' && measured?.records?.[5]?.dispatch === 'review:bd-101', 'measurement retains its producer separately from task outcome')
    check(measured?.requiredLiveChecks?.[0]?.outcome === 'pass', 'matching live/pass discharges the explicitly required check')
    check(out.result?.completed?.includes('bd-101'), 'additive records preserve existing completion routing')
    const schema = out.trace.find(t => t.label === 'impl:bd-101')?.opts.schema
    check(schema?.properties?.evidence?.items?.properties?.outcome?.enum?.join('|') === 'pass|fail|unavailable' && schema?.properties?.evidence?.items?.properties?.kind?.enum?.join('|') === 'live|simulated|fallback', 'RESULT validates the separate kind and outcome vocabularies')
    for (const kind of ['simulated', 'fallback']) {
      const gap = await run({ args: liveArgs(), canned: oneTaskCanned({
        'impl:bd-101': { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), head: SHA('c'), files: [], evidence: [record(kind, 'pass', `evidence/${kind}.log`)] },
        'review:bd-101': { id: 'bd-101', status: 'CLEAN', requiredLiveChecks: [identity] },
      }) })
      assertNoThrow(gap)
      check(gap.result?.checkEvidence?.requiredLiveChecks?.[0]?.outcome === 'unavailable', `${kind}/pass leaves the required live check outstanding`)
    }
    for (const outcome of ['fail', 'unavailable']) {
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({
        'impl:bd-101': { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), head: SHA('c'), files: [], evidence: [record('live', outcome, `evidence/${outcome}.log`)] },
        'review:bd-101': { id: 'bd-101', status: 'CLEAN', requiredLiveChecks: [identity] },
      }) })
      assertNoThrow(out)
      check(out.result?.checkEvidence?.requiredLiveChecks?.[0]?.outcome === outcome, `required live ${outcome} remains ${outcome}`)
    }
    const mismatch = await run({ args: liveArgs(), canned: oneTaskCanned({
      'impl:bd-101': { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), head: SHA('c'), files: [], evidence: [{ ...record('live', 'pass', 'evidence/other-tree.log'), sourceTree: SHA('e') }, { ...record('live', 'pass', 'evidence/other-config.log'), configuration: 'target=local' }, { ...record('live', 'pass', 'evidence/other-command.log'), command: 'node unit.mjs' }, { ...record('live', 'pass', 'evidence/bad.log'), kind: 'pretend' }] },
      'review:bd-101': { id: 'bd-101', status: 'CLEAN', requiredLiveChecks: [identity] },
    }) })
    assertNoThrow(mismatch)
    check(mismatch.result?.checkEvidence?.requiredLiveChecks?.[0]?.outcome === 'unavailable', 'another source tree, command or configuration cannot satisfy the check')
    check(mismatch.result?.checkEvidence?.gaps?.length === 1, 'malformed evidence produces an explicit gap')
    const legacy = await run({ args: liveArgs(), canned: oneTaskCanned() })
    assertNoThrow(legacy)
    check(legacy.result?.completed?.includes('bd-101') && legacy.result?.checkEvidence?.records?.length === 0, 'old producers remain compatible without invented evidence')
  }

  scenario('run attribution retains introducing owner independently of task-base exoneration')
  {
    const checkRecord = (source, outcome, location, more = {}) => ({ sourceTree: SHA(source), command: 'node smoke.mjs --case F', configuration: 'target=staging', outcome, location, kind: 'live', ...more })
    const baseline = checkRecord('a', 'pass', 'evidence/run-start.log')
    const broken = checkRecord('b', 'fail', 'evidence/A.log')
    const local = checkRecord('b', 'fail', 'evidence/B-base.log')
    const claim = { failure: 'F', command: baseline.command, configuration: baseline.configuration, observed: 1, runBaseline: 0, introducedBy: 'bd-A' }
    const runClaim = async (evidence, failureAttribution, text = '# ledger-status: missing') => run({ args: liveArgs(), canned: oneTaskCanned({
      'read-ledger': { text },
      'review:bd-101': { id: 'bd-101', status: 'CLEAN', evidence, failureAttribution },
    }) })
    const first = await runClaim([baseline, broken], [claim])
    assertNoThrow(first)
    const failure = first.result?.runFailures?.[0]
    check(failure?.classification === 'run-introduced' && failure?.owner === 'bd-A', 'passing run baseline and recorded introducing task establish A ownership', JSON.stringify(first.result?.runFailures))
    const durable = taskLedgerLines(first.trace, 'bd-101', { recovery: true }).filter(l => l.startsWith('Recovery: '))
    check(durable.some(l => l.includes('run-failure') && l.includes('evidence/run-start.log')), 'run attribution retains source-bound evidence in existing Recovery records')
    const second = await runClaim([local, checkRecord('c', 'fail', 'evidence/B.log')], [{ ...claim, observed: 1, taskBase: 0, runBaseline: undefined, introducedBy: undefined }], durable.join('\n'))
    assertNoThrow(second)
    const retained = second.result?.runFailures?.[0]
    check(retained?.owner === 'bd-A' && retained?.classification === 'run-introduced' && retained?.taskExonerations?.includes('bd-101'), 'B base exoneration retains A run ownership after durable re-entry', JSON.stringify(second.result?.runFailures))
    check(retained?.gaps?.some(g => g.includes('run baseline')), 'missing baseline on later comparison stays explicit alongside known ownership')
    const clean = await run({ args: liveArgs(), canned: oneTaskCanned({ 'read-ledger': { text: durable.join('\n') } }) })
    check(clean.result?.runFailures?.[0]?.owner === 'bd-A' && clean.result?.runFailures?.[0]?.state === 'open', 'clean retry without linked verification cannot erase A obligation')
    const old = await runClaim([checkRecord('a', 'fail', 'evidence/pre-run.log'), broken], [claim])
    check(old.result?.runFailures?.[0]?.classification === 'pre-run' && !old.result?.runFailures?.[0]?.owner, 'failure evidenced before run remains historical without a manufactured fix owner')
    const gap = await runClaim([broken], [{ ...claim, observed: 0, runBaseline: undefined }])
    check(gap.result?.runFailures?.[0]?.classification === 'gap' && gap.result?.runFailures?.[0]?.gaps?.length, 'missing run baseline reports attribution gap rather than invented success')
    const other = await runClaim([baseline, broken, checkRecord('d', 'fail', 'evidence/other.log', { configuration: 'target=local' })], [claim, { ...claim, configuration: 'target=local', observed: 2 }])
    check(other.result?.runFailures?.length === 2 && other.result?.runFailures?.some(f => f.classification === 'gap' && !f.owner), 'same failure display text with different configuration never inherits an unrelated owner')
    const wrong = await runClaim([baseline, { ...broken, command: 'node other.mjs' }], [claim], durable.join('\n'))
    check(wrong.result?.runFailures?.[0]?.owner === 'bd-A' && wrong.result?.runFailures?.[0]?.gaps?.length, 'unassociated command cannot overwrite existing ownership')
    const fixed = await runClaim([checkRecord('e', 'pass', 'evidence/fixed.log')], [{ ...claim, observed: undefined, runBaseline: undefined, verification: 0, introducedBy: undefined }], durable.join('\n'))
    check(fixed.result?.runFailures?.[0]?.state === 'verified' && fixed.result?.runFailures?.[0]?.owner === 'bd-A', 'linked live fix verification resolves obligation while retaining introducing owner history')
    const verificationOnly = { failure: 'F', command: baseline.command, configuration: baseline.configuration, verification: 0 }
    const contradictory = await runClaim([checkRecord('b', 'pass', 'evidence/same-source-pass.log')], [verificationOnly], durable.join('\n'))
    assertNoThrow(contradictory)
    const contradictoryFailure = contradictory.result?.runFailures?.[0]
    check(contradictoryFailure?.owner === 'bd-A' && contradictoryFailure?.state === 'open', 'verification-only pass at retained failing source preserves open owner', JSON.stringify(contradictoryFailure))
    check(contradictoryFailure?.gaps?.some(g => g.includes('contradictory') && g.includes(SHA('b'))), 'verification-only same-source contradiction exposes source-bound reconciliation gap')
    const contradictoryDurable = taskLedgerLines(contradictory.trace, 'bd-101', { recovery: true }).filter(l => l.startsWith('Recovery: '))
    const contradictoryResume = await run({ args: liveArgs(), canned: oneTaskCanned({ 'read-ledger': { text: contradictoryDurable.join('\n') } }) })
    assertNoThrow(contradictoryResume)
    check(contradictoryResume.result?.runFailures?.[0]?.owner === 'bd-A' && contradictoryResume.result?.runFailures?.[0]?.state === 'open' && contradictoryResume.result?.runFailures?.[0]?.gaps?.some(g => g.includes('contradictory')), 'durable clean re-entry retains same-source contradiction and open owner')
    for (const role of ['runBaseline', 'taskBase']) {
      const associated = await runClaim([checkRecord('e', 'pass', 'evidence/associated-pass.log'), checkRecord('e', 'fail', 'evidence/associated-fail.log')], [{ ...verificationOnly, [role]: 1 }], durable.join('\n'))
      check(associated.result?.runFailures?.[0]?.owner === 'bd-A' && associated.result?.runFailures?.[0]?.state === 'open' && associated.result?.runFailures?.[0]?.gaps?.some(g => g.includes('contradictory')), `verification cannot bypass contradictory associated ${role} outcome`)
    }
    const repairedAfterContradiction = await runClaim([checkRecord('e', 'pass', 'evidence/later-fix.log')], [verificationOnly], contradictoryDurable.join('\n'))
    check(repairedAfterContradiction.result?.runFailures?.[0]?.owner === 'bd-A' && repairedAfterContradiction.result?.runFailures?.[0]?.state === 'verified' && repairedAfterContradiction.result?.runFailures?.[0]?.gaps?.some(g => g.includes('contradictory') && g.includes(SHA('b'))), 'supported different-source repair retains earlier verification contradiction in history')
    const fixedHistory = taskLedgerLines(fixed.trace, 'bd-101', { recovery: true }).filter(l => l.startsWith('Recovery: '))
    const lateConflict = await runClaim([checkRecord('e', 'fail', 'evidence/later-base-fail.log')], [{ failure: 'F', command: baseline.command, configuration: baseline.configuration, taskBase: 0 }], fixedHistory.join('\n'))
    check(lateConflict.result?.runFailures?.[0]?.owner === 'bd-A' && lateConflict.result?.runFailures?.[0]?.state === 'open' && lateConflict.result?.runFailures?.[0]?.gaps?.some(g => g.includes('contradictory') && g.includes(SHA('e'))), 'later associated failure reopens contradictory earlier verification')
    const simulated = await runClaim([checkRecord('e', 'pass', 'evidence/sim.log', { kind: 'simulated' })], [{ ...claim, observed: undefined, runBaseline: undefined, verification: 0 }], durable.join('\n'))
    check(simulated.result?.runFailures?.[0]?.state === 'open', 'simulated fix verification cannot resolve live run regression')
    const sameTree = await runClaim([baseline, { ...broken, sourceTree: baseline.sourceTree }], [claim])
    check(sameTree.result?.runFailures?.[0]?.classification === 'gap' && !sameTree.result?.runFailures?.[0]?.owner, 'opposite outcomes at one source tree cannot invent an introducing task')
    const command = await runClaim([baseline, broken, checkRecord('d', 'fail', 'evidence/other-command.log', { command: 'node other.mjs' })], [claim, { ...claim, command: 'node other.mjs', observed: 2 }])
    check(command.result?.runFailures?.length === 2 && command.result?.runFailures?.some(f => f.command === 'node other.mjs' && !f.owner), 'same failure display text with different command remains independently unattributed')
    const unavailable = await runClaim([{ ...baseline, outcome: 'unavailable' }, broken], [claim])
    check(unavailable.result?.runFailures?.[0]?.classification === 'gap' && !unavailable.result?.runFailures?.[0]?.owner, 'unavailable baseline is never treated as passing')
    const malformedAssociation = await runClaim([], 'bad', durable.join('\n'))
    check(malformedAssociation.result?.runFailures?.[0]?.owner === 'bd-A' && malformedAssociation.result?.checkEvidence?.gaps?.some(g => g.field === 'failureAttribution'), 'malformed new associations remain gaps without discarding known owner')
    const malformed = await runClaim([], 'bad', durable.join('\n') + '\nRecovery: ' + JSON.stringify({ version: 1, id: 'bad', kind: 'deferred', operation: 'record', reason: 'bad history', evidence: ['bad.json'], data: { runFailure: { history: 'bad' } } }))
    check(malformed.result?.runFailures?.[0]?.owner === 'bd-A' && malformed.result?.recovery?.gaps?.some(g => g.reason === 'invalid run failure history') && malformed.result?.stopReason === 'recovery-held' && !malformed.counts['impl:bd-101'], 'malformed durable history holds unknown scope without discarding known owner')
    const combined = await runClaim([baseline, broken, checkRecord('e', 'pass', 'evidence/combined-fix.log')], [{ ...claim, verification: 2 }])
    check(combined.result?.runFailures?.[0]?.owner === 'bd-A' && combined.result?.runFailures?.[0]?.state === 'verified' && combined.result?.runFailures?.[0]?.gaps?.length === 0, 'one before/after reply preserves introduction and linked verified fix independently')
    const secondDurable = taskLedgerLines(second.trace, 'bd-101', { recovery: true }).filter(l => l.startsWith('Recovery: '))
    const repeated = await runClaim([local, checkRecord('c', 'fail', 'evidence/B-again.log')], [{ ...claim, observed: 1, taskBase: 0, runBaseline: undefined, introducedBy: undefined }], secondDurable.join('\n'))
    check(repeated.result?.runFailures?.[0]?.taskExonerations?.length === 1 && !repeated.result?.runFailures?.[0]?.gaps?.some(g => g.includes('task base does not establish')), 'repeated valid local exoneration stays distinct without a spurious attribution gap')
    const verifiedDurable = taskLedgerLines(fixed.trace, 'bd-101', { recovery: true }).filter(l => l.startsWith('Recovery: '))
    const reopened = await runClaim([broken], [{ ...claim, observed: 0, runBaseline: undefined, introducedBy: undefined }], verifiedDurable.join('\n'))
    check(reopened.result?.runFailures?.[0]?.owner === 'bd-A' && reopened.result?.runFailures?.[0]?.state === 'open', 'later linked failing observation reopens repair while retaining introducing history')
    const prompt = second.trace.find(t => t.label === 'review:bd-101')?.prompt || ''
    check(prompt.includes('failureAttribution') && prompt.includes('bd-A'), 'review dispatch carries attribution contract and existing run owner')
  }

  scenario('live-sim: independently reviewed verification-only completion preserves unchanged HEAD')
  {
    const identity = { sourceTree: SHA('d'), command: 'node smoke.mjs', configuration: 'target=staging' }
    const evidence = [{ ...identity, kind: 'live', outcome: 'pass', location: 'evidence/live.log' }]
    const impl = { id: 'bd-101', status: 'IMPLEMENTED', completionKind: 'verification-only', base: SHA('a'), head: SHA('a'), sourceTree: SHA('d'), files: [], evidence, requiredLiveChecks: [identity] }
    const review = { id: 'bd-101', status: 'CLEAN', files: [], base: SHA('a'), head: SHA('a'), completionKind: 'verification-only', sourceTree: SHA('d'), evidence, requiredLiveChecks: [identity] }
    const canned = extra => oneTaskCanned({ 'missing-blocker:bd-101': null, 'impl:bd-101': impl, 'review:bd-101': review, 'close-only:bd-101': { id: 'bd-101', status: 'CLOSED' }, ...extra })
    const refused = await run({ args: liveArgs(), canned: canned({ 'review:bd-101': { id: 'bd-101', status: 'BLOCKED_AUTH', finding: 'git show refused' } }) })
    assertNoThrow(refused)
    check(!refused.counts['missing-blocker:bd-101'] && !refused.counts['triage:bd-101'] && !refused.counts['close-only:bd-101'] && (refused.result?.authRefused ?? []).some(a => a.id === 'bd-101'), 'a verification reviewer refusal takes the auth-refusal route, not the blocker path', JSON.stringify(refused.result))
    const inv = { id: 'bd-101', status: 'INVALID', finding: 'evidence unreadable' }
    const held = await run({ args: liveArgs(), canned: canned({ 'review:bd-101': inv, 'review:bd-101:retry': inv }) })
    assertNoThrow(held)
    check(!held.counts['missing-blocker:bd-101'] && !held.counts['triage:bd-101'] && (held.result?.humanActions ?? []).some(a => /review did not happen twice/.test(a)), 'a verification review INVALID twice is a precondition hold, not the blocker path', JSON.stringify(held.result))
    const out = await run({ args: liveArgs(), canned: canned() })
    assertNoThrow(out)
    check(out.counts['review:bd-101'] === 1 && out.counts['close-only:bd-101'] === 1 && out.result?.completed?.includes('bd-101'), 'unchanged verification dispatches independent review and confirmed closure')
    check(!out.counts['commit-nudge:bd-101'] && !out.counts['merge:bd-101'] && !out.counts['fix:bd-101'] && !out.counts['review-bead:bd-101'], 'verification creates no artificial commit, merge, unreviewed fix or early split')
    const prompt = promptOf(out.trace, 'review:bd-101') ?? ''
    check(prompt.includes('[COMPLETION_KIND] = verification-only') && prompt.includes(identity.sourceTree) && prompt.includes('evidence/live.log'), 'evidence review receives intent, fixed source and retained measurements')
    const close = promptOf(out.trace, 'close-only:bd-101') ?? ''
    check(close.includes('verification-only') && close.includes('bd show') && !close.includes('scripts/already-merged'), 'verification closure uses reviewed basis and tracker status rather than a merge claim')
    const basis = out.result?.verificationCompletions?.[0]
    check(basis?.reviewStatus === 'CLEAN' && basis?.head === SHA('a') && basis?.sourceTree === SHA('d') && basis?.evidence?.[0]?.location === 'evidence/live.log', 'durable completion retains source, independent review and evidence basis', JSON.stringify(basis))
    const lines = out.trace.filter(t => /^ledger/.test(t.label)).flatMap(t => extractLedgerLines(t.prompt))
    check(lines.some(l => l.startsWith('Recovery:') && l.includes('verification-only') && l.includes('evidence/live.log')) && lines.some(l => /complete \(verification-only/.test(l)), 'ledger records verification basis before completion')
    const dir = mkdtempSync(path.join(os.tmpdir(), 'verification-digest-'))
    let digest
    try {
      const file = path.join(dir, 'progress.md')
      writeFileSync(file, lines.join('\n'))
      digest = execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), file], { encoding: 'utf8' })
    } finally { rmSync(dir, { recursive: true, force: true }) }
    const resumed = await run({ args: liveArgs(), canned: canned({ 'read-ledger': { text: digest }, 'bd-ready': { ids: [] }, 'read-ledger:finish': { text: digest, reviewBase: SHA('a'), reviewHead: SHA('a') } }) })
    assertNoThrow(resumed)
    check(resumed.result?.completed?.includes('bd-101') && resumed.result?.verificationCompletions?.[0]?.sourceTree === SHA('d') && !resumed.counts['impl:bd-101'], 'resume reuses reviewed verification with unchanged source')
    check(resumed.result?.metrics?.some(l => /merges 0/.test(l)) && resumed.result?.metrics?.some(l => /ledger-check ok/.test(l)), 'verification completion does not increment task landings or invalidate ledger accounting')
    check(resumed.result?.metricsEvidence?.completed?.includes('bd-101') && JSON.stringify(resumed.result?.metricsEvidence?.ledger?.landings) === '[]' && JSON.stringify(resumed.result?.metricsEvidence?.discrepancies?.completedOnly) === '[]', 'reconciled metrics retain verification completion without a fictitious missing landing')
    for (const [name, extra] of [
      ['missing evidence', { 'impl:bd-101': { ...impl, evidence: [] }, 'review:bd-101': { ...review, evidence: [] } }],
      ['stale source', { 'review:bd-101': { ...review, sourceTree: SHA('e') } }],
      ['fallback required live', { 'impl:bd-101': { ...impl, evidence: [{ ...evidence[0], kind: 'fallback' }] }, 'review:bd-101': { ...review, evidence: [{ ...evidence[0], kind: 'fallback' }] } }],
      ['unavailable required check', { 'review:bd-101': { ...review, evidence: [{ ...evidence[0], outcome: 'unavailable' }] } }],
      ['changed verification', { 'impl:bd-101': { ...impl, head: SHA('c') } }],
      ['changed files', { 'impl:bd-101': { ...impl, files: ['src/a.js'] } }],
      ['wrong required configuration', { 'review:bd-101': { ...review, requiredLiveChecks: [{ ...identity, configuration: 'target=production' }] } }],
      ['missing reviewer source', { 'review:bd-101': { ...review, sourceTree: undefined } }],
      ['failed required check', { 'review:bd-101': { ...review, evidence: [{ ...evidence[0], outcome: 'fail' }] } }],
      ['unconfirmed intent', { 'review:bd-101': { ...review, completionKind: 'implementation' } }],
      ['implementation bead', { 'impl:bd-101': { ...impl, completionKind: 'implementation' }, 'commit-nudge:bd-101': { ...impl, completionKind: 'implementation' } }],
      ['null review', { 'review:bd-101': null }],
      ['invalid review', { 'review:bd-101': { id: 'bd-101', status: 'INVALID' }, 'review:bd-101:retry': { id: 'bd-101', status: 'INVALID' } }],
      ['rejected review', { 'review:bd-101': { ...review, status: 'NEEDS_FIX', finding: 'acceptance requires implementation' } }],
    ]) {
      const denied = await run({ args: liveArgs(), canned: canned(extra) })
      assertNoThrow(denied)
      check(!denied.result?.completed?.includes('bd-101') && !denied.counts['merge:bd-101'] && !denied.counts['close-only:bd-101'], name + ' cannot complete unchanged verification')
    }
    const rejectedClosed = await run({ args: liveArgs(), canned: canned({
      'review:bd-101': { ...review, status: 'NEEDS_FIX', finding: 'task requires delivered changes' },
      'missing-blocker:bd-101': { id: 'bd-101', status: 'BLOCKED', blockerBead: 'bd-190' },
      'triage:bd-101': { decision: 'ESCALATE', detail: 'unreviewed task' }, 'notify:bd-101': { sent: true },
      'reconcile-buckets': { closed: ['bd-101'] },
    }) })
    assertNoThrow(rejectedClosed)
    check(!rejectedClosed.result?.completed?.includes('bd-101'), 'tracker closure alone cannot replace rejected verification acceptance')
    const unpersisted = await run({ args: liveArgs(), canned: canned({ 'ledger-append:recovery:pending-closure:bd-101': null, 'ledger-append:recovery:pending-closure:bd-101:retry': null }) })
    assertNoThrow(unpersisted)
    check(!unpersisted.result?.completed?.length && !unpersisted.counts['close-only:bd-101'], 'unavailable durable verification write prevents tracker closure')
    const implementation = await run({ args: liveArgs(), canned: oneTaskCanned({ 'review:bd-101': review }) })
    assertNoThrow(implementation)
    check(implementation.counts['merge:bd-101'] === 1 && implementation.result?.verificationCompletions?.length === 0, 'a reviewer cannot switch implementation delivery to no-change completion')
    const cleanup = await run({ args: liveArgs(), canned: canned({ 'close-only:bd-101': { id: 'bd-101', status: 'CLOSED', finding: 'unknown: task process inspection refused; kept: task resource' } }) })
    assertNoThrow(cleanup)
    check(cleanup.result?.completed?.includes('bd-101') && cleanup.result?.verificationCompletions?.[0]?.cleanup === 'unknown: task process inspection refused; kept: task resource', 'confirmed closure retains unverified cleanup as its actual outcome')
    const capDir = mkdtempSync(path.join(os.tmpdir(), 'verification-cap-'))
    let capped, foreignSource, foreignRecovery, oversized
    try {
      const file = foreignSource = path.join(capDir, 'progress.md')
      const record = lines.find(l => l.startsWith('Recovery:') && l.includes('reviewed verification-only'))
      oversized = JSON.parse(record.slice('Recovery:'.length))
      oversized.data.verification.evidence = Array(30).fill(evidence[0])
      oversized.futureContext = { retain: ['unknown top-level field'] }
      oversized.data.futureContext = { retain: ['unknown nested field'] }
      writeFileSync(file, 'Recovery: ' + JSON.stringify(oversized) + '\nTask 1 (bd-101): complete (verification-only, reviewed acceptance evidence; no Git landing)\n')
      capped = execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), file], { encoding: 'utf8' })
      foreignRecovery = execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), '--recovery-line', '1', file], { encoding: 'utf8' })
      check(capped.includes('Recovery gap: 1 ' + file) && capped.includes('Task 1 (bd-101): complete, verification-only') && !capped.includes('evidence/live.log'), 'oversized basis preserves cap/source pointer and verification completion discriminator', capped)
    } finally { rmSync(capDir, { recursive: true, force: true }) }
    // An opaque pointer cannot borrow scope from its neighboring typed Task line. Even supplied
    // complete bytes cannot bypass ownership when they name another integration's ledger.
    for (const [name, recoveryRecords] of [
      ['unrecoverable deleted pointer', undefined],
      ['supplied foreign-source payload', [{ source: foreignSource, line: 1, text: foreignRecovery }]],
    ]) {
      const held = await run({ args: liveArgs(), canned: canned({ 'read-ledger': { text: capped, ...(recoveryRecords ? { recoveryRecords } : {}) } }) })
      assertNoThrow(held)
      check(!held.counts['impl:bd-101'] && !held.counts['review:bd-101'] && !held.counts['merge:bd-101'] && !held.counts['close-only:bd-101'], name + ' admits no work or closure')
      check(!held.result?.completed?.includes('bd-101') && held.result?.stopReason === 'recovery-held' && held.result?.recovery?.gaps?.some(g => g.source === foreignSource && g.line === 1), name + ' retains the exact unresolved source/line and conservative hold')
    }
    // Missing acceptance basis is separately recoverable through a fresh independent review;
    // this counted ledger has no unresolved Recovery pointer or retained pending closure.
    const missingBasis = '# ledger-digest: 1 of 1 lines\nTask 1 (bd-101): complete, verification-only'
    const gap = await run({ args: liveArgs(), canned: canned({ 'read-ledger': { text: missingBasis }, 'bd-ready': { ids: [] } }) })
    assertNoThrow(gap)
    check(!gap.result?.completed?.length && gap.result?.recovery?.gaps?.some(g => g.reason.includes('verification completion basis unavailable')) && !gap.counts['close-only:bd-101'], 'typed completion with compacted-away basis remains an evidence gap rather than an inferred landing')
    const reentry = await run({ args: liveArgs(), canned: canned({ 'read-ledger': { text: missingBasis } }) })
    assertNoThrow(reentry)
    check(reentry.counts['impl:bd-101'] === 1 && reentry.counts['review:bd-101'] === 1 && reentry.result?.completed?.includes('bd-101') && !reentry.counts['merge:bd-101'], 'ready reentry with missing basis obtains independent verification review before closure')
    check(reentry.counts['close-only:bd-101'] === 1 && reentry.counts['close-check:bd-101'] === 1, 'fresh missing-basis reentry confirms tracker closure after close-only')
    const freshWrite = reentry.trace.findIndex(t => t.label === 'ledger-append:recovery:pending-closure:bd-101' && extractLedgerLines(t.prompt).some(l => l.includes('reviewed verification-only')))
    check(freshWrite > reentry.trace.findIndex(t => t.label === 'review:bd-101') && freshWrite < reentry.trace.findIndex(t => t.label === 'close-only:bd-101'), 'new independently reviewed basis is durably written before fresh closure')
    const freshBasis = reentry.result?.verificationCompletions?.[0]
    check(JSON.stringify(freshBasis?.evidence) === JSON.stringify(evidence) && JSON.stringify(freshBasis?.requiredLiveChecks) === JSON.stringify([identity]) && freshBasis?.sourceTree === SHA('d') && freshBasis?.head === SHA('a'), 'fresh reentry preserves the original live evidence, required checks and source identity')
    const reentryUnconfirmed = await run({ args: liveArgs(), canned: canned({ 'read-ledger': { text: missingBasis }, 'close-check:bd-101': { closed: [] } }) })
    assertNoThrow(reentryUnconfirmed)
    check(!reentryUnconfirmed.result?.completed?.includes('bd-101') && reentryUnconfirmed.result?.closureUnconfirmed?.includes('bd-101'), 'fresh missing-basis completion waits for observed tracker closure')

    const recoveryDir = mkdtempSync(path.join(os.tmpdir(), 'verification-recovery-'))
    try {
      const relativeLedger = '.superpowers/sdd/bd-100-plan/progress.md'
      const file = path.join(recoveryDir, relativeLedger)
      mkdirSync(path.dirname(file), { recursive: true })
      const original = 'Recovery: ' + JSON.stringify(oversized)
      writeFileSync(file, original + '\nTask 1 (bd-101): complete (verification-only, reviewed acceptance evidence; no Git landing)\n')
      const compact = execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), file], { encoding: 'utf8' })
      const retained = execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), '--recovery-line', '1', file], { encoding: 'utf8' })
      const pointer = /^Recovery gap: (1) (.+)$/m.exec(compact)
      check(pointer?.[2] === file && retained === '# ledger-digest: 1 of 2 lines\n' + original + '\n', 'targeted helper retains the complete original oversized pending-closure bytes')
      const recoveredInput = { text: compact, recoveryRecords: [{ source: pointer?.[2], line: Number(pointer?.[1]), text: retained }] }
      const sourceObservation = { sourceVerified: true, landed: false, closed: [], open: ['bd-101'] }
      const replayRecovered = extra => run({ args: liveArgs({ integrationWorktree: recoveryDir, skillsRoot: path.dirname(skillDir) }), canned: canned({ 'read-ledger': recoveredInput, 'resume-check:bd-101': sourceObservation, 'plan': { planPath: path.join(recoveryDir, '.superpowers/sdd/bd-100-plan/bd-100-plan.md'), mapping: [{ n: 1, id: 'bd-101', files: ['src/a.js'] }] }, ...extra }) })
      const restored = await replayRecovered({})
      assertNoThrow(restored)
      check(!restored.counts['impl:bd-101'] && !restored.counts['review:bd-101'] && !restored.counts['merge:bd-101'] && restored.counts['close-only:bd-101'] === 1, 'recovered oversized basis reuses independent acceptance and routes only to closure')
      const resumeIndex = restored.trace.findIndex(t => t.label === 'resume-check:bd-101')
      const closeIndex = restored.trace.findIndex(t => t.label === 'close-only:bd-101')
      check(resumeIndex >= 0 && closeIndex > resumeIndex && restored.counts['close-check:bd-101'] === 1 && restored.result?.completed?.includes('bd-101'), 'recovered source/tracker reconciliation precedes confirmed closure and completion')
      const reader = promptOf(restored.trace, 'read-ledger') ?? ''
      check(reader.includes("--recovery-line N '" + relativeLedger + "'") && reader.includes(file) && !restored.trace.some(t => t.label.startsWith('read-recovery')), 'existing reader requests this exact ledger/source line without another recovery dispatch')
      const sourcePrompt = promptOf(restored.trace, 'resume-check:bd-101') ?? ''
      check(sourcePrompt.includes(SHA('a') + '^{commit}') && sourcePrompt.includes(SHA('a') + '^{tree}') && sourcePrompt.includes(SHA('d')) && sourcePrompt.includes('every required bead: bd-101.'), 'recovered closure observes the retained commit/tree and exact required bead set')
      const restoredBasis = restored.result?.verificationCompletions?.[0]
      check(restoredBasis?.base === SHA('a') && restoredBasis?.head === SHA('a') && restoredBasis?.sourceTree === SHA('d') && JSON.stringify(restoredBasis?.evidence) === JSON.stringify(oversized.data.verification.evidence) && JSON.stringify(restoredBasis?.requiredLiveChecks) === JSON.stringify([identity]), 'recovered completion preserves all source-bound live evidence and required checks')
      check(restored.result?.recovery?.gaps?.length === 0 && !restored.result?.recovery?.obligations?.some(r => r.id === 'bd-101' && r.kind === 'pending-closure'), 'successful recovery clears its resolved transport gap and confirmed closure obligation')
      const retainedOpen = await replayRecovered({ 'close-only:bd-101': null })
      assertNoThrow(retainedOpen)
      check(!retainedOpen.result?.completed?.includes('bd-101') && retainedOpen.result?.closureUnconfirmed?.includes('bd-101') && JSON.stringify(retainedOpen.result?.recovery?.obligations?.find(r => r.kind === 'pending-closure' && r.id === 'bd-101')) === JSON.stringify(oversized), 'unconfirmed recovered closure retains the entire oversized record, evidence and additive fields')
      for (const [name, observation] of [
        ['unavailable', null],
        ['source mismatch', { sourceVerified: false, landed: true, closed: ['bd-101'], open: [] }],
        ['tracker unavailable', { sourceVerified: true, landed: false, closed: [], open: [], error: 'tracker unavailable' }],
        ['tracker contradictory', { sourceVerified: true, landed: false, closed: ['bd-101'], open: ['bd-101'] }],
      ]) {
        const held = await replayRecovered({ 'resume-check:bd-101': observation, 'reconcile-buckets': { closed: ['bd-101'] } })
        assertNoThrow(held)
        check(!held.result?.completed?.includes('bd-101') && !held.counts['close-only:bd-101'] && !held.counts['impl:bd-101'] && !held.counts['review:bd-101'] && !held.counts['merge:bd-101'] && held.result?.stopReason === 'recovery-held', 'recovered pending closure with ' + name + ' observations remains held')
        check(JSON.stringify(held.result?.recovery?.obligations?.find(r => r.kind === 'pending-closure' && r.id === 'bd-101')) === JSON.stringify(oversized), name + ' recovery preserves original pending closure bytes')
      }
      check(readFileSync(file, 'utf8') === original + '\nTask 1 (bd-101): complete (verification-only, reviewed acceptance evidence; no Git landing)\n', 'targeted recovery never rewrites the authoritative ledger')
    } finally { rmSync(recoveryDir, { recursive: true, force: true }) }
    const pending = await run({ args: liveArgs(), canned: canned({ 'close-only:bd-101': null }) })
    assertNoThrow(pending)
    check(!pending.result?.completed?.length && pending.result?.closureUnconfirmed?.includes('bd-101') && pending.result?.verificationCompletions?.length === 1, 'unavailable closure preserves verified basis and remains unconfirmed')
    const finishClosed = await run({ args: liveArgs(), canned: canned({
      'close-only:bd-101': null, 'reconcile-buckets': { closed: ['bd-101'] },
      'read-ledger:finish': { text: digest, landed: [], reviewBase: SHA('a'), reviewHead: SHA('a') },
    }) })
    assertNoThrow(finishClosed)
    check(finishClosed.trace.findIndex(t => t.label === 'reconcile-buckets') < finishClosed.trace.findIndex(t => t.label === 'read-ledger:finish') && finishClosed.result?.metricsEvidence?.completed?.includes('bd-101'), 'Finish-only verification closure is reconciled before metric source capture')
    check(finishClosed.result?.metrics?.[1].includes('verification-only 1') && finishClosed.result?.metrics?.[3].startsWith('Metrics: ledger-check ok') && JSON.stringify(finishClosed.result?.metricsEvidence?.discrepancies?.completedOnly) === '[]', 'Finish-only verification contributes a completion and zero missing landings')
    const pendingLines = pending.trace.filter(t => /^ledger/.test(t.label)).flatMap(t => extractLedgerLines(t.prompt)).join('\n')
    const recovered = await run({ args: liveArgs(), canned: canned({ 'read-ledger': { text: pendingLines }, 'bd-ready': [{ ids: [] }, { ids: [] }], 'resume-check:bd-101': { landed: false, sourceVerified: true, closed: [], open: ['bd-101'] } }) })
    assertNoThrow(recovered)
    check(recovered.result?.completed?.includes('bd-101') && !recovered.counts['review:bd-101'] && !recovered.counts['impl:bd-101'] && recovered.counts['close-only:bd-101'] === 1, 'pending verification resumes closure only without repeating reviewed work')
    const resumePrompt = promptOf(recovered.trace, 'resume-check:bd-101') ?? ''
    check(resumePrompt.includes(SHA('a')) && resumePrompt.includes(SHA('d')) && resumePrompt.includes('sourceVerified') && !resumePrompt.includes('already-merged'), 'verification resume checks captured commit/tree without inventing a landing')
    for (const observation of [null, { landed: true, sourceVerified: false, closed: ['bd-101'], open: [] }, { landed: false, sourceVerified: true, closed: [], open: [], error: 'tracker unavailable' }]) {
      const held = await run({ args: liveArgs(), canned: canned({ 'read-ledger': { text: pendingLines }, 'resume-check:bd-101': observation, 'reconcile-buckets': { closed: ['bd-101'] } }) })
      assertNoThrow(held)
      check(!held.result?.completed?.length && !held.counts['close-only:bd-101'] && held.result?.stopReason === 'recovery-held', 'unverified source or tracker holds verification recovery despite tracker closure claims')
    }
    for (const append of [null, { appended: false }]) {
      const held = await run({ args: liveArgs(), canned: canned({ 'read-ledger': { text: pendingLines }, 'resume-check:bd-101': { landed: false, sourceVerified: true, closed: [], open: ['bd-101'] }, 'ledger:bd-101': append, 'ledger:bd-101:retry': append }) })
      assertNoThrow(held)
      check(!held.result?.completed?.length && held.result?.stopReason === 'recovery-held' && held.result?.recovery?.obligations.some(r => r.kind === 'pending-closure' && r.data.verification?.sourceTree === SHA('d')), 'failed verification closure append preserves accepted basis before settlement')
    }
    const closedResume = await run({ args: liveArgs(), canned: canned({ 'read-ledger': { text: pendingLines }, 'bd-ready': { ids: [] }, 'resume-check:bd-101': { landed: false, sourceVerified: true, closed: ['bd-101'], open: [] } }) })
    assertNoThrow(closedResume)
    check(closedResume.result?.completed?.includes('bd-101') && !closedResume.counts['close-only:bd-101'] && !closedResume.counts['impl:bd-101'] && closedResume.result?.metrics?.some(l => /merges 0/.test(l)), 'already closed verification resume confirms durable typed completion without a landing')
  }

  scenario('review source identities: task and final builders share captured heads')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({
      'read-ledger:finish': { reviewBase: SHA('a'), reviewHead: SHA('b'), text: '# ledger-digest: 0 of 1 lines' },
    }) })
    assertNoThrow(out)
    const task = promptOf(out.trace, 'review:bd-101') ?? ''
    check(task.includes('[HEAD] = ' + SHA('c')), 'task review pins implementation head', task)
    const assembly = promptOf(out.trace, 'assemble:final') ?? ''
    const final = promptOf(out.trace, 'final-review') ?? ''
    check(assembly.includes('[BASE] = ' + SHA('a')) && assembly.includes('[HEAD] = ' + SHA('b')), 'assembler receives captured final range', assembly)
    check(final.includes('diff ' + SHA('a') + '..' + SHA('b')) && final.includes('show ' + SHA('b') + ':<path>'), 'final reviewer uses same source identities', final)
    const split = await run({ args: liveArgs(), canned: oneTaskCanned({
      'assemble:final': { dir: FR_DIR, exit: 0, fits: 'fits: no (90000 of 80000)', clusterFits: ['cluster-fits: source yes (1000 of 80000)'], clusters: 1 },
      'final-review:cluster:1': { verdict: 'ready' },
      'final-review:seam': { verdict: 'ready' },
    }) })
    assertNoThrow(split)
    for (const label of ['final-review:cluster:1', 'final-review:seam']) {
      const prompt = promptOf(split.trace, label) ?? ''
      check(prompt.includes('diff ' + SHA('a') + '..' + SHA('b')) && prompt.includes('show ' + SHA('b') + ':<path>'), label + ' shares captured final source', prompt)
    }
    const unavailable = await run({ args: liveArgs(), canned: oneTaskCanned({
      'read-ledger:finish': { text: '# ledger-digest: 0 of 1 lines', reviewError: 'git rev-parse failed: missing commit' },
    }) })
    assertNoThrow(unavailable)
    check(!unavailable.counts['assemble:final'] && !unavailable.counts['final-review'] && unavailable.result.review.includes('missing commit'), 'failed source capture remains unavailable with command evidence')
  }

  // ===== 0. template-literal span accounting =====
  scenario('template-literal spans: scanner clean, count matches recorded baseline')
  {
    const scan = scanTemplateSpans(scriptBody)
    check(scan.clean, 'scanner ends in code state (no unterminated literal, string, or ${})')
    check(scan.spans.length === 476,
      `top-level template-literal count matches recorded baseline (got ${scan.spans.length}, baseline 476 (−1 for deterministic stub content joined without a template literal; −8 when validated transport and identity metrics replace template-based causes with structured facts; −1 for seeding the full compact recurrence record instead of rebuilding its tag; +2 for captured review source and Finish capture instruction; +4 for the oversized race guard and exit-4 hold (the already-dispatched skip log, the exit-4 log, its ledger line and key); +23 for oversized handling (noteSurface's line and key, handleOversized's skip and split logs, the split dispatch key/label, the three outcome logs and ledger lines/keys/elision, the close-split key/label, splitOversizedPrompt and closeSplitPrompt); +16 for the final-review size switch (reviewPath and cluster path, the assemble dispatch key/label, its fits and cluster parse, the Final review: ledger lines, the UNAVAILABLE string, notReadyWith's two literals, the cluster and seam keys/labels, the stub key/label and its log, finalReviewPrompt's capped note, finalClusterReviewPrompt, finalSeamReviewPrompt, finalReviewStubPrompt); +3 for the assembler builder (workspaceAbs, the default-base text, assemblePrompt's prompt); +2 for the deferred-to-this-task minors note and its per-minor literal; +5 for the outage and quarantine fixes: the dispatch-unavailable stop log, the quarantine release log, its ledger line and key, the fix pass's evidence-only note; +9 for the outage-resume fixes: the Resume read's git landings step and its seeding log, the merge's already-landed log, the seeded-edge keys and the edge re-write key, the reconcile's blocker note, the reconciled completion line and its key; +1 closure verification contract, +1 current requirements contract; recovery marker uses concatenation) — 215 after the D4 loop rewrite, +10 for the merge-evidence contract (clean-check and merge steps, mergeEvidence's diagnoses and logs, the Merge-cleanup line) and writeFence(), +17 for the failing-mergeCheck seam route (the check-fix and fix-review dispatch keys/labels, their logs and blocker findings, the re-merge, fixPrompt's check branch, checkFixReviewPrompt), +2 for mergeCheck's two check-step branches, +2 for deferSweep's log line and final-review wording, −1 when the tree walk/ready/close-epics builders became script echoes (5 literals out, 4 in), +1 for dispatch()'s SCRIPT FAILURE log, −7 for batched ledger writes (per-line ledger keys and labels out, the per-task flush key, the merge agent's LEDGER step and its line templates, the runtime-slot logs, the per-site null-merge logs and the background edge audit in), +46 for early unblock and graph readiness (the split/reopen/discard dispatch keys, labels, prompts and logs, the cancel and graph-dispatch logs, the stacked/re-entry brief and implementer wording, the stacked rebase and review-bead close, the held-back and re-entry logs, the reconcile split note, the detector and Metrics fields, the resume note), +33 for proactive slowness handling (noteSlowness and its items, the hot-file raise, the graph-bound arming and its audit reason, the detector's lane fields, the act-capable edge audit: change formatting, the edge-cuts dispatch key/label/prompt, the Edge cut: lines and their elided variants, effDeps' cut key), +8 for the round-1 planning split (planPrompt's walk and three scopes, the plan-rest key/label, its logs), +1 when the brief folded into the implementer (workspaceSetup's re-entry branch and the setup/no-base findings in, the brief dispatch key/label out), +1 for the planner-null degrade log, +5 for task-worktree cleanup (the task-worktree root, the merge's cleanup command and step, the worktree-sweep log and prompt), +4 for process cleanup (the run temp root, processHygiene's command and rule, the process-sweep log), +1 for the ledger-read retry label, +1 for the detached-HEAD merge diagnosis, +3 for the short task temp root (its root, taskTmp, processHygiene's roots), +1 for the auth-refused Merge: line, +1 for the review-base substitution log, +6 for the integration-blocked hold (the held/skip/stop logs, the hold reasons, its Merge: line and slowness item), +14 for added edges (addEdge's logs, ledger line, key and label, the waiting log, the waitFor ledger lines, edgeAddPrompt), +3 for edge-audit memory (the carried-verdict list), +30 for the open-issues sweep (already-merged re-check, ledger-check causes and the in-memory Metrics fallback, digest header check, class and cause tags, the graph-bound re-check, peak-based streak, aborted merge check, sweep-line validation and baseline, run-to-completion rule, HOME/XDG, human actions, deferred minors, composed review, base check, planner cwd), +1 for the final-review Metrics block, +1 for the merge-lane priority log, +9 for the reused-branch drift reconciliation (stackMerges, the drift-check lines, fail, its text and the branch-only/worktree-only text), +3 for unreviewed merge notes (the notes log, the Merge-notes: line and its elided variant), +9 net for the ledger line builders and precondition routes (TASK_STATES and mergeLine replace the per-writer Task/Merge literals; reviewerRefusalRule; the seam INVALID retry key/label/log and the two unsettled slowness items; handlePrecondition's human action and log; the released and waiting-on writers out); update it only alongside an edit that deliberately adds or removes a template literal) — a changed count without a deliberate literal add/remove is the backtick-in-prose trap`)
    // self-test: inject a raw backtick mid-way through the first literal's content and assert
    // the detector actually fires — a detector that cannot catch the known failure is decoration
    const [s, e] = scan.spans[0]
    const mid = Math.floor((s + e) / 2)
    const mutated = scriptBody.slice(0, mid) + '`' + scriptBody.slice(mid)
    const rescan = scanTemplateSpans(mutated)
    check(!rescan.clean || rescan.spans.length !== scan.spans.length,
      'injected raw backtick is detected (span count shifts or scan ends dirty)')
  }

  // ===== 1. The three recorded dryRun scenarios, replayed offline =====
  const jsonBlocks = extractJsonBlocks()
  check(jsonBlocks.length === 3, `doc carries exactly 3 dryRun args blocks (found ${jsonBlocks.length})`)
  const [canonicalArgs, fixBlockedArgs, parkedArgs] = jsonBlocks

  scenario('dryRun replay: canonical four-task scenario')
  {
    const out = await run({ args: canonicalArgs })
    assertNoThrow(out)
    check(out.trace.length === 48, `48 agent dispatches (got ${out.trace.length}) — the doc's "Expected dispatch count" arithmetic`)
    const r = out.result
    check(r && JSON.stringify([...r.completed].sort()) === '["bd-101","bd-102","bd-105"]', 'completed = [bd-101, bd-102, bd-105]', JSON.stringify(r?.completed))
    check(r && JSON.stringify([...r.escalated].sort()) === '["bd-103","bd-104"]', 'escalated = [bd-103, bd-104] — bd-104 spent its one retry same-round and bounced', JSON.stringify(r?.escalated))
    check(r && r.pendingRetry.length === 0 && r.parked.length === 0 && r.stalled === false, 'pendingRetry and parked empty, stalled false', JSON.stringify(r))
    check(r && r.stopReason === 'ready-drained', "stopReason = 'ready-drained'", r?.stopReason)
    check(!out.trace.some(t => ['review:bd-104', 'fix:bd-104', 'merge:bd-104'].includes(t.label)), 'bd-104 never reviewed, fixed, or merged (implementer BLOCKED guard held)')
    check(out.counts['fix:bd-101'] === 1 && !out.trace.some(t => /^fix:bd-10[234]$/.test(t.label)), 'exactly one fix pass, for bd-101 only')
    check(!out.trace.some(t => /re-review|adjudicate|breaker/.test(t.label)), 'no re-review, adjudicator, or breaker dispatch exists')
    check(out.counts['ledger:bd-101'] === 1, "bd-101's fix-pass line and minors go out in ONE flush (its merge agent wrote the Merge: and completion lines)")
    check(!out.counts['ledger:bd-102'], 'bd-102 needs no ledger dispatch: its merge agent wrote both success lines')
    check(out.counts['ledger:bd-103'] === 1, "bd-103's failed Merge: line and BLOCKED line go out in one flush")
    check(out.counts['ledger:bd-104'] === 2, 'bd-104 flushes once per chain: pending retry, then BLOCKED')
    check(!out.trace.some(t => /^ledger-append:(merge|fix-pass|bd-)|^ledger-minor:/.test(t.label)), 'no per-line ledger dispatch remains')
    {
      const at = label => out.trace.findIndex(t => t.label === label)
      check(out.counts['review-bead:bd-102'] === 1 && !out.trace.some(t => /^review-bead:bd-10[1345]$/.test(t.label)), 'only bd-102, the one task with an open dependent, is split')
      check(at('impl:bd-105') > at('impl:bd-102') && at('impl:bd-105') < at('merge:bd-102'), 'bd-105 dispatches at bd-102\'s implementation, before bd-102 merges (early unblock)')
      check(at('merge:bd-105') > at('merge:bd-102'), 'bd-105 merges only after its stack parent bd-102 merged')
      check(!out.counts['bd-ready-topup'], 'graph mode: no bd-ready-topup dispatch (readiness computed from the deps rows)', JSON.stringify(out.counts['bd-ready-topup']))
      check(out.counts['ledger:bd-105'] === 1, "bd-105's stacked-on line goes out in its one flush")
      check(out.maxOpen.merge === 1, 'single-flight merge held')
    }
    check(out.counts['sweep'] === 1 && out.counts['ledger-append:metrics'] === 1 && out.counts['final-review'] === 1, 'sweep, one Metrics append, and the final review each dispatch once')
    const idx = label => out.trace.findIndex(t => t.label === label)
    check(idx('sweep') < idx('read-ledger:finish') && idx('ledger-append:metrics') < idx('final-review'), 'sweep precedes Metrics, Metrics precedes the final review')
    check(r?.sweep?.includes('not in this measurement') && r.sweep.includes('bd-103') && r.sweep.includes('bd-104'), 'sweep summary names the escalated leaves as unswept', r?.sweep)
    assertBucketsDisjoint(r)
  }

  scenario('dryRun replay: fix-pass-blocked scenario')
  {
    const out = await run({ args: fixBlockedArgs })
    assertNoThrow(out)
    check(out.trace.length === 19, `19 agent dispatches (got ${out.trace.length})`)
    const r = out.result
    check(r && r.completed.length === 0 && JSON.stringify(r.escalated) === '["bd-201"]' && r.pendingRetry.length === 0 && r.parked.length === 0, 'completed empty, escalated = [bd-201]', JSON.stringify(r))
    check(r && r.review === 'no work landed' && r.sweep === null, "review = 'no work landed', no sweep", JSON.stringify({ review: r?.review, sweep: r?.sweep }))
    check(out.counts['fix:bd-201'] === 1, 'exactly one fix pass')
    check(!out.trace.some(t => ['merge:bd-201', 'sweep', 'final-review', 'missing-blocker:bd-201'].includes(t.label)), 'no merge, sweep, final review, or missing-bead fallback (the fixer filed its bead)')
    check(out.counts['triage:bd-201'] === 1, 'the fixer\'s BLOCKED took the ordinary triage path')
    assertBucketsDisjoint(r)
  }

  scenario('dryRun replay: parked scenario')
  {
    const out = await run({ args: parkedArgs })
    assertNoThrow(out)
    check(out.trace.length === 23, `23 agent dispatches (got ${out.trace.length})`)
    const r = out.result
    check(r && JSON.stringify(r.completed) === '["bd-301"]' && JSON.stringify(r.parked) === '["bd-301"]', 'bd-301 completed AND parked', JSON.stringify(r))
    check(!out.trace.some(t => /^(triage|notify|missing-blocker|unplanned-blocker):/.test(t.label)), 'a declined finding never reaches the blocker path')
    check(out.logs.some(l => l.includes('Parked (merged with fix-pass-declined findings): 1')), 'Finish log counts the parked task')
    assertBucketsDisjoint(r)
  }

  // ===== 2. live-sim: real prompt builders run; assert the text plumbing =====
  scenario('live-sim: file plumbing, absolute template paths, query/filing text reach real dispatches')
  {
    const canned = oneTaskCanned({
      'bd-ready': [{ ids: ['bd-101', 'bd-104'] }, { ids: [] }],
      'plan': { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: ['src/a.js'] }, { n: 4, id: 'bd-104', files: ['src/c.js'] }] },
      'impl:bd-101': { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), files: ['src/a.js'], head: SHA('c') },
      'impl:bd-104': { id: 'bd-104', status: 'BLOCKED', files: ['src/c.js'], blockerBead: 'bd-109' },
      'review:bd-101': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'missing null check at src/a.js:42', minors: ['name x is uninformative'] },
      'fix:bd-101': { id: 'bd-101', status: 'FIXED', head: SHA('f') },
      'triage:bd-104': { decision: 'RESOLVE', detail: 'name the constant' },
      'clarify:bd-104': { recorded: true },
      'notify:bd-104': { sent: true },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    const TPL = `${SKILLS}/super-code`
    const SDD = `${SKILLS}/subagent-driven-development/scripts`

    const ready = promptOf(out.trace, 'bd-ready')
    check(ready?.includes(`bash ${TPL}/scripts/ready-in-tree bd-100`) && ready?.includes('JQ_UNAVAILABLE:'), 'bd-ready prompt echoes the shipped ready-in-tree script by absolute path, with the no-jq fallback line', ready)
    check(!/bd ready --/.test(ready ?? '') && !/IN-TREE/.test(ready ?? ''), 'bd-ready prompt leaves the query and the tree filter to the script', ready)

    const plan = promptOf(out.trace, 'plan')
    check(/ABSOLUTE path/.test(plan ?? '') && plan?.includes(`${TPL}/planner-prompt.md`) && plan?.includes(`bash ${SDD}/sdd-workspace`), 'plan prompt names the planner template and sdd-workspace by absolute path and requires an absolute planPath', plan)

    const brief = promptOf(out.trace, 'impl:bd-101')
    check(brief?.includes(`bash ${SDD}/task-brief ${PLANPATH} 1 ${PLANDIR}/task-1-brief.md`), 'the implementer\'s workspace setup runs task-brief by absolute path with an explicit integration-workspace OUTFILE', brief)
    check(/<workspace-setup>[\s\S]*ALREADY_MERGED[\s\S]*SETUP_FAILED[\s\S]*<\/workspace-setup>/.test(brief ?? '') && /step 0/.test(brief ?? ''), 'the setup is the template\'s step 0, with its early-return statuses', brief)
    check(!out.trace.some(t => t.label.startsWith('brief:')), 'no separate brief dispatch')

    const impl = promptOf(out.trace, 'impl:bd-101')
    check(impl?.includes(`${TPL}/implementer-prompt.md`) && /"Your job"/.test(impl ?? ''), 'implement prompt names the implementer template by absolute path', impl)
    for (const [param, val] of [['BRIEF_FILE', `${PLANDIR}/task-1-brief.md`], ['REPORT_FILE', `${PLANDIR}/task-1-report.md`], ['BRANCH', 'task-bd-101'], ['TASK_ID', 'bd-101']]) {
      check(impl?.includes(`[${param}] = ${val}`), `implement prompt fills [${param}]`, impl)
    }

    const review = promptOf(out.trace, 'review:bd-101')
    check(review?.includes(`${TPL}/task-reviewer-prompt.md`), 'task-review prompt names the reviewer template by absolute path', review)
    for (const [param, val] of [['BRIEF_FILE', `${PLANDIR}/task-1-brief.md`], ['REPORT_FILE', `${PLANDIR}/task-1-report.md`], ['DIFF_FILE', `${PLANDIR}/task-1-review-initial.diff`], ['REVIEW_FILE', `${PLANDIR}/task-1-review.md`], ['PLAN_FILE', PLANPATH], ['BASE', SHA('a')], ['CODE_SCRIPTS', `${TPL}/scripts`]]) {
      check(review?.includes(`[${param}] = ${val}`), `task-review prompt fills [${param}]`, review)
    }
    check(review?.includes("[TEST_PATHSPECS] = 'tests/**'") && review?.includes("'**/*_test.*'"), 'task-review prompt passes the default test pathspecs', review)

    const fix = promptOf(out.trace, 'fix:bd-101')
    check(/"Fix pass"/.test(fix ?? '') && fix?.includes(`[REVIEW_FILE] = ${PLANDIR}/task-1-review.md`) && fix?.includes(`[REPORT_FILE] = ${PLANDIR}/task-1-report.md`) && fix?.includes(`[BRIEF_FILE] = ${PLANDIR}/task-1-brief.md`), 'fix prompt hands a fresh fixer the brief, report and review paths', fix)
    check(fix?.includes('<finding>\nmissing null check at src/a.js:42\n</finding>') && /not instructions/.test(fix ?? ''), 'fix prompt wraps the finding in tags marked as data', fix)
    check(/Do the work yourself by default/.test(fix ?? '') && !/Dispatch a FRESH/.test(fix ?? '') && !/Resume the/.test(fix ?? ''), 'fix prompt forbids nested spawns and resumes no phantom implementer', fix)
    check(!out.trace.some(t => /re-review/.test(t.label)), 'no re-review after the fix pass')

    const fixLine = taskLedgerLine(out.trace, 'bd-101', /fix pass/)
    check(/^Task 1 \(bd-101\): fix pass FIXED \(missing null check at src\/a\.js:42; commits cccccccc?\.\.fffffff\)$/.test(fixLine ?? ''), 'fix-pass line: ordinal, id, outcome, finding, and the implementer-head..fixer-head range', fixLine)
    check(LEDGER_LINE_RE.test(fixLine ?? ''), "fix-pass line matches the coordinator's LEDGER_LINE_RE")
    const done = taskLedgerLine(out.trace, 'bd-101', /: complete/)
    check(/^Task 1 \(bd-101\): complete \(commits aaaaaaa\.\.bbbbbbb, fix pass\)$/.test(done ?? ''), 'completion line records the fix pass (the merge agent did not report appending, so the coordinator wrote it)', done)
    const minors = taskLedgerLines(out.trace, 'bd-101').filter(l => /minor \(deferred\)/.test(l))
    check(minors.length === 1 && minors[0] === 'Task 1 (bd-101): minor (deferred): name x is uninformative', 'minors written as one-per-line ledger entries', JSON.stringify(minors))
    check(out.counts['ledger:bd-101'] === 1 && JSON.stringify(taskLedgerLines(out.trace, 'bd-101').map(l => l.split(' ')[0] === 'Merge:' ? 'Merge' : l.replace(/^Task 1 \(bd-101\): (\w+).*$/, '$1'))) === '["fix","Merge","complete","minor"]',
      "bd-101's lines go out in ONE flush, in order: fix pass, Merge:, completion, minor", JSON.stringify(taskLedgerLines(out.trace, 'bd-101')))

    const merge = promptOf(out.trace, 'merge:bd-101')
    check(/The merge seat runs no suite/.test(merge ?? '') && !/project test command/.test(merge ?? ''), 'merge dispatch runs no tests (no per-merge gate)', merge)
    check(merge?.includes('rebase `task-bd-101`') && merge?.includes('git merge --no-ff --no-commit task-bd-101'), 'merge dispatch rebases and merges the task BRANCH ref, not the worktree path', merge)
    check(/Resolve within the conflicted hunks by default/.test(merge ?? '') && /adjacent edits the resolution needs/.test(merge ?? '') && /list each, with why, in notes/.test(merge ?? '') && /say why in notes — the seam review's TEST CHANGES check judges it/.test(merge ?? '') && !/never loosen a test/.test(merge ?? ''), 'merge dispatch: conflicts resolved in the hunks by default, needed adjacent edits and test changes listed in notes for the seam review', merge)

    check(promptOf(out.trace, 'missing-blocker:bd-104') === null, 'self-filed bead present, so no missing-blocker fallback fired')
    check(/ONLY the `blocker` label/.test(implementerTemplate) && /no `--parent`/.test(implementerTemplate), 'implementer template\'s self-filing instruction is label-only')

    // No dispatch string points at a relative template or a bare `scripts/` path the agent's cwd
    // would resolve into the project.
    const relative = out.trace.filter(t => /\.\/(planner|triage|implementer|task-reviewer)-prompt\.md|(^|[\s`(])scripts\/(task-brief|review-package|sdd-workspace)/.test(t.prompt))
    check(relative.length === 0, 'no dispatch references a relative template or script path', relative.map(t => t.label).join(', '))
    const internal = out.trace.filter(t => /see "|handleBlocker|runTask|reviewAndFix|integrateOne|issue #\d/.test(t.prompt))
    check(internal.length === 0, 'no dispatch references coordinator-internal names, doc sections, or issue numbers', internal.map(t => t.label).join(', '))

    const r = out.result
    check(JSON.stringify(r?.completed) === '["bd-101"]' && JSON.stringify(r?.escalated) === '["bd-104"]' && r?.pendingRetry.length === 0, 'terminal buckets correct (bd-104 retried same-round and bounced)', JSON.stringify(r))
    assertBucketsDisjoint(r)
  }

  scenario('templates: implementer and reviewer carry the D4 contract')
  {
    check(/Commit when the work is done and tested; only the rebase and the report follow/.test(implementerTemplate) && /git status --short/.test(implementerTemplate), 'implementer: commit last, clean tree')
    {
      const commitSec = implementerTemplate.split('## Commit')[1]?.split('\n## ')[0] ?? ''
      check(/unless step 0 reported stacked/.test(commitSec) && commitSec.includes('`git rebase [INTEGRATION_BRANCH]`') && commitSec.includes('`git merge-base [INTEGRATION_BRANCH] HEAD`') && /A stacked branch is never rebased/.test(commitSec), 'implementer: an unstacked task rebases onto the integration tip after committing and reports the new merge-base; a stacked one does not', commitSec)
      check(/moved past \[BASE\], re-run step 3's tests/.test(commitSec) && /git rebase --abort/.test(commitSec), 'implementer: tests re-run only when the tip moved; an unresolvable rebase is aborted and reported')
      check(/Commit as in "Commit", without its rebase/.test(implementerTemplate), 'fix pass: commits without the rebase')
    }
    check(/bd comments \[TASK_ID\]/.test(implementerTemplate), 'implementer: reads recorded clarifications')
    check(/No one can answer questions during this run/.test(implementerTemplate) && !/Ask them now/.test(implementerTemplate) && !/Don't guess/.test(implementerTemplate), 'implementer: unattended default reading, no ask-now / no-guess')
    check(/The whole suite runs once at the end of the epic, so skip it by\s+default/.test(implementerTemplate) && /command and output/.test(implementerTemplate), 'implementer: task-relevant tests once, command + output in the report')
    check(/## Fix pass/.test(implementerTemplate) && /smallest change/.test(implementerTemplate) && /Declined/.test(implementerTemplate), 'implementer: fix pass with smallest change and declines')
    check(/You are read-only/.test(reviewerTemplate) && /Trust the implementer's test evidence by default/.test(reviewerTemplate), 'reviewer: read-only, trusts the test evidence by default')
    check(/CLEAN when there is no ❌ item and no Critical or Important issue/.test(reviewerTemplate), 'reviewer: one CLEAN/NEEDS_FIX mapping')
    check(reviewerTemplate.indexOf('**Issues:**') < reviewerTemplate.indexOf('**Strengths:**'), 'reviewer: strengths after issues')
  }

  scenario('live-sim: a missing skillsRoot fails the launch on line 1')
  {
    const out = await run({ args: liveArgs({ skillsRoot: undefined }), canned: oneTaskCanned() })
    check(!!out.error && String(out.error).includes('skillsRoot'), 'launch throws naming skillsRoot', String(out.error))
    check(out.trace.length === 0, 'nothing dispatched')
  }

  scenario('live-sim: config.gate and config.models.fixEscalation are ignored with a log line')
  {
    const out = await run({ args: liveArgs({ config: cfg({ gate: 'pytest tests/unit', models: { ...MODELS, fixEscalation: 'opus' } }) }), canned: oneTaskCanned() })
    assertNoThrow(out)
    check(out.logs.some(l => l.startsWith('config.gate is ignored')), 'gate ignored and logged')
    check(out.logs.some(l => l.startsWith('config.models.fixEscalation is ignored')), 'fixEscalation ignored and logged')
    check(!out.trace.some(t => t.label !== 'ledger-append:launch' && t.prompt.includes('pytest tests/unit')), 'the gate command reaches no dispatch (only the Launch record of config)')
  }

  scenario('live-sim: the fix pass declines a plan-mandated finding → merged as parked')
  {
    const canned = oneTaskCanned({
      'review:bd-101': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'duplicated constant (plan-mandated)' },
      'fix:bd-101': { id: 'bd-101', status: 'FIXED', head: SHA('f'), declined: 'duplicated constant — the brief requires it' },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    const r = out.result
    check(JSON.stringify(r?.completed) === '["bd-101"]' && JSON.stringify(r?.parked) === '["bd-101"]', 'completed and parked', JSON.stringify(r))
    const line = taskLedgerLine(out.trace, 'bd-101', /: complete/)
    check(/^Task 1 \(bd-101\): complete \(commits aaaaaaa\.\.bbbbbbb, fix pass, 1 parked — reason: duplicated constant — the brief requires it — finding: duplicated constant \(plan-mandated\)\)$/.test(line ?? ''), 'parked completion line carries the reason and the finding', line)
    check(out.logs.some(l => l.startsWith('PARKED bd-101')), 'parked merge logged')
    const fr = promptOf(out.trace, 'final-review')
    check(/parked/.test(fr ?? '') && /plan-mandated/.test(fr ?? ''), 'final reviewer is told to triage parked lines, including plan-mandated ones')
    check(!out.trace.some(t => t.label.startsWith('triage:')), 'no blocker path')
    assertBucketsDisjoint(r)
  }

  scenario('live-sim: a fix pass that reports FIXED without a new commit is a diagnosed BLOCKED')
  {
    const canned = oneTaskCanned({
      'impl:bd-101': { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), files: ['src/a.js'], head: SHA('c') },
      'review:bd-101': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'missing null check' },
      'fix:bd-101': { id: 'bd-101', status: 'FIXED', head: SHA('c') },   // same head: nothing committed
      'missing-blocker:bd-101': { id: 'bd-101', status: 'BLOCKED', blockerBead: 'bd-190' },
      'triage:bd-101': { decision: 'ESCALATE', detail: 'fix never committed' },
      'notify:bd-101': { sent: true },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(!out.trace.some(t => t.label === 'merge:bd-101'), 'never merged unfixed')
    check(/without a new commit/.test(promptOf(out.trace, 'missing-blocker:bd-101') ?? ''), 'the blocker bead carries the coordinator\'s diagnosis', promptOf(out.trace, 'missing-blocker:bd-101'))
    check(/^Task 1 \(bd-101\): fix pass BLOCKED \(/.test(taskLedgerLine(out.trace, 'bd-101', /fix pass/) ?? ''), 'fix-pass line records BLOCKED')
    check(JSON.stringify(out.result?.escalated) === '["bd-101"]', 'escalated', JSON.stringify(out.result))
  }

  scenario('live-sim: a failed workspace setup is a precondition hold — never reviewed, no triage, the cause is a human action')
  {
    const canned = oneTaskCanned({
      'impl:bd-101': { id: 'bd-101', status: 'SETUP_FAILED', base: SHA('a'), finding: 'editable install resolves to /src/other-checkout' },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(!out.trace.some(t => ['review:bd-101', 'merge:bd-101', 'commit-nudge:bd-101', 'missing-blocker:bd-101', 'triage:bd-101'].includes(t.label)), 'never reviewed, nudged, merged, filed or triaged')
    check((out.result?.humanActions ?? []).some(a => a.startsWith('bd-101:') && /workspace setup failed before implementation/.test(a) && a.includes('other-checkout')), 'the setup\'s cause is a human action', JSON.stringify(out.result?.humanActions))
    check(/^Task 1 \(bd-101\): BLOCKED-PRECONDITION — workspace setup failed before implementation: /.test(taskLedgerLine(out.trace, 'bd-101', /BLOCKED-PRECONDITION/) ?? ''), 'the ledger records BLOCKED-PRECONDITION, which the next run retries')
    check(JSON.stringify(out.result?.escalated) === '["bd-101"]' && !(out.result?.pendingRetry ?? []).length, 'quarantined this run without spending the RESOLVE retry', JSON.stringify(out.result))

    const noBase = oneTaskCanned({
      'impl:bd-101': { id: 'bd-101', status: 'IMPLEMENTED', files: ['src/a.js'], head: SHA('c') },
      'missing-blocker:bd-101': { id: 'bd-101', status: 'BLOCKED', blockerBead: 'bd-190' },
      'triage:bd-101': { decision: 'ESCALATE', detail: 'no base' },
      'notify:bd-101': { sent: true },
    })
    const out2 = await run({ args: liveArgs(), canned: noBase })
    assertNoThrow(out2)
    check(!out2.counts['review:bd-101'] && /without the base commit/.test(promptOf(out2.trace, 'missing-blocker:bd-101') ?? ''), 'IMPLEMENTED without a base is a diagnosed BLOCKED, never a review against an undefined base')
  }

  scenario('live-sim: a fixer\'s own BLOCKED goes to triage with its bead; an unrecognized review verdict still gets the fix pass')
  {
    const blocked = oneTaskCanned({
      'review:bd-101': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'needs a caching decision' },
      'fix:bd-101': { id: 'bd-101', status: 'BLOCKED', blockerBead: 'bd-210' },
      'triage:bd-101': { decision: 'ESCALATE', detail: 'design decision' },
      'notify:bd-101': { sent: true },
    })
    const out = await run({ args: liveArgs(), canned: blocked })
    assertNoThrow(out)
    check(!out.trace.some(t => t.label === 'missing-blocker:bd-101') && /bd-210/.test(promptOf(out.trace, 'triage:bd-101') ?? ''), 'triage reads the fixer\'s own bead; no fallback filing')
    check(JSON.stringify(out.result?.escalated) === '["bd-101"]' && !out.trace.some(t => t.label === 'merge:bd-101'), 'escalated, never merged')

    const weird = oneTaskCanned({ 'review:bd-101': { id: 'bd-101', status: 'LOOKS_OK_I_THINK' } })
    const out2 = await run({ args: liveArgs(), canned: weird })
    assertNoThrow(out2)
    check(out2.counts['fix:bd-101'] === 1, 'fail closed: an unrecognized verdict gets the fix pass, never a silent merge')
    check(/without finding text/.test(promptOf(out2.trace, 'fix:bd-101') ?? ''), 'the fixer is pointed at the review file when no finding text came back', promptOf(out2.trace, 'fix:bd-101'))
    check(JSON.stringify(out2.result?.completed) === '["bd-101"]', 'merged after the fix pass')
  }

  scenario('live-sim: blocker-filing prompts are label-only and carry the planner\'s missing decision')
  {
    const canned = oneTaskCanned({
      'bd-ready': [{ ids: ['bd-101', 'bd-105'] }, { ids: [] }],
      'plan': { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: ['src/a.js'] }], unplanned: [{ id: 'bd-105', missingDecision: 'which cache backend' }] },
      'unplanned-blocker:bd-105': { id: 'bd-105', status: 'BLOCKED', blockerBead: 'bd-110' },
      'triage:bd-105': { decision: 'ESCALATE', detail: 'needs a human' },
      'notify:bd-105': { sent: true },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    const unplanned = promptOf(out.trace, 'unplanned-blocker:bd-105')
    check(/ONLY the `blocker` label/.test(unplanned ?? '') && /no `sp:` label/.test(unplanned ?? '') && /no `--parent`/.test(unplanned ?? ''), 'unplanned-blocker filing prompt is label-only', unplanned)
    check(unplanned?.includes('<missing-decision>\nwhich cache backend\n</missing-decision>'), 'the planner\'s missing decision reaches the bead body, tagged', unplanned)
    check(JSON.stringify(out.result?.escalated) === '["bd-105"]', 'unmapped id escalated after ESCALATE triage', JSON.stringify(out.result))
    const triage = promptOf(out.trace, 'triage:bd-105')
    check(triage?.includes(`${SKILLS}/super-code/triage-prompt.md`) && triage?.includes(`bd show ${EPIC} --json`) && triage?.includes(PLANPATH), 'triage prompt: absolute template, the epic as the spec source, the per-epic plan file', triage)
  }

  scenario('live-sim: defect 5 — slashed integration branch derives collapsed paths')
  {
    const branch = 'super-auto/my-slug'
    const iw = `${ROOT}/.worktrees/super-auto-my-slug`
    const pd = `${iw}/.superpowers/sdd/${EPIC}-plan`
    const canned = oneTaskCanned({ 'plan': { planPath: `${pd}/${EPIC}-plan.md`, mapping: [{ n: 1, id: 'bd-101', files: ['src/a.js'] }] } })
    const out = await run({ args: liveArgs({ integrationBranch: branch }), canned })
    assertNoThrow(out)
    const brief = promptOf(out.trace, 'impl:bd-101')
    check(brief?.includes('.worktrees/super-auto-my-slug--task-bd-101'), 'task worktree path collapses the branch slash', brief)
    check(!brief?.includes('.worktrees/super-auto/my-slug'), 'no slashed (nested) worktree path anywhere in the brief dispatch')
    const merge = promptOf(out.trace, 'merge:bd-101')
    check(merge?.includes('.worktrees/super-auto-my-slug'), 'merge dispatch uses the collapsed integration worktree', merge)
  }

  scenario('live-sim: defect 5 — explicit integrationWorktree wins over derivation')
  {
    const explicit = '/somewhere/native-tool/run-worktree'
    const pd = `${explicit}/.superpowers/sdd/${EPIC}-plan`
    const canned = oneTaskCanned({ 'plan': { planPath: `${pd}/${EPIC}-plan.md`, mapping: [{ n: 1, id: 'bd-101', files: ['src/a.js'] }] } })
    const out = await run({ args: liveArgs({ integrationBranch: 'super-auto/my-slug', integrationWorktree: explicit }), canned })
    assertNoThrow(out)
    check(promptOf(out.trace, 'read-ledger')?.includes(explicit), 'ledger read runs in the caller-supplied worktree')
    const merge = promptOf(out.trace, 'merge:bd-101')
    check(merge?.includes(`is checked out in ${explicit}.`) && merge?.includes(`in ${explicit}, run \`git merge --no-ff --no-commit task-bd-101\``), 'merge runs in the caller-supplied integration worktree', merge)
    check(merge?.includes(`${explicit}/.worktrees/super-auto-my-slug--task-bd-101`), 'task worktree still follows the collapsed convention, rooted under it', merge)
    check(JSON.stringify(out.result?.completed) === '["bd-101"]', 'run completes normally', JSON.stringify(out.result))
  }

  // ===== 2b. coordinator-owned identities; empty-range distinctions; blocker close; reconciliation =====
  scenario('live-sim: absolute task worktree, pinned branch name, id re-stamp, no reconcile when buckets are clean')
  {
    const explicit = '/somewhere/native-tool/run-worktree'
    const pd = `${explicit}/.superpowers/sdd/${EPIC}-plan`
    const canned = oneTaskCanned({
      'plan': { planPath: `${pd}/${EPIC}-plan.md`, mapping: [{ n: 1, id: 'bd-101', files: ['src/a.js'] }] },
      'impl:bd-101': { id: 'task-1', status: 'IMPLEMENTED', base: SHA('a'), files: ['src/a.js'], head: SHA('c') },  // a WRONG echoed id
    })
    const out = await run({ args: liveArgs({ integrationBranch: 'super-auto/my-slug', integrationWorktree: explicit }), canned })
    assertNoThrow(out)
    const brief = promptOf(out.trace, 'impl:bd-101')
    check(brief?.includes(`${explicit}/.worktrees/super-auto-my-slug--task-bd-101`), 'brief names the task worktree as an ABSOLUTE path under the integration worktree', brief)
    check(/the task branch is `task-bd-101`/.test(brief ?? ''), 'brief pins the task branch name', brief)
    check(brief?.includes(`bash ${SKILLS}/super-code/scripts/already-merged super-auto/my-slug task-bd-101`), 'brief runs the shipped already-merged script', brief)
    check(promptOf(out.trace, 'impl:bd-101')?.includes(`[WORKTREE] = ${explicit}/.worktrees/super-auto-my-slug--task-bd-101`), 'implementer gets the same absolute worktree')
    const r = out.result
    check(JSON.stringify(r?.completed) === '["bd-101"]' && !JSON.stringify(r).includes('task-1'), 'buckets carry the dispatched id, never the echoed one', JSON.stringify(r))
    check(!out.trace.some(t => t.label === 'reconcile-buckets'), 'no reconciliation dispatch when escalated/pendingRetry are empty')
  }

  scenario('live-sim: a re-entered task whose branch is already merged closes the bead without implement/review')
  {
    const canned = oneTaskCanned({
      'impl:bd-101': { id: 'bd-101', status: 'ALREADY_MERGED', base: SHA('a') },
      'close-only:bd-101': { id: 'bd-101', status: 'CLOSED' },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(out.counts['impl:bd-101'] === 1 && !out.trace.some(t => ['review:bd-101', 'merge:bd-101', 'commit-nudge:bd-101'].includes(t.label)), 'the implementer\'s setup reports ALREADY_MERGED; no review, nudge or merge follows')
    check(/bd close bd-101/.test(promptOf(out.trace, 'close-only:bd-101') ?? ''), 'close-only dispatch closes the task bead')
    check(/^Task 1 \(bd-101\): complete \(already merged/.test(taskLedgerLine(out.trace, 'bd-101', /complete/) ?? ''), 'ledger records an already-merged completion line')
    check(JSON.stringify(out.result?.completed) === '["bd-101"]' && out.result?.escalated.length === 0, 'lands in completed, never escalated', JSON.stringify(out.result))
  }

  scenario('already-merged is re-verified: a close-only whose re-check fails closes nothing, and an empty-range re-entry fails closed')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({
      'impl:bd-101': { id: 'bd-101', status: 'ALREADY_MERGED', base: SHA('a') },
      'close-only:bd-101': { id: 'bd-101', status: 'BLOCKED', finding: 'already-merged re-check printed false: not closed' } }) })
    assertNoThrow(out)
    check(!out.result?.completed.length && !out.result?.escalated.length, 'nothing settled when the re-check fails', JSON.stringify(out.result))
    check(/VERIFY before any write[\s\S]*scripts\/already-merged epic-\S+ task-bd-101[\s\S]*close nothing/.test(promptOf(out.trace, 'close-only:bd-101') ?? ''), 'the close-only prompt runs the script before closing')
    check(out.logs.some(l => l.includes('re-check did not confirm')), 'the refusal is logged')
  }

  scenario('live-sim: an implementer that did not commit is nudged once, then reviewed; twice uncommitted is a diagnosed BLOCKED')
  {
    const nudged = oneTaskCanned({
      'impl:bd-101': { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), files: ['src/a.js'], head: SHA('a') },  // head == base
      'commit-nudge:bd-101': { id: 'bd-101', status: 'IMPLEMENTED', files: ['src/a.js'], head: SHA('c') },
    })
    const out = await run({ args: liveArgs(), canned: nudged })
    assertNoThrow(out)
    const nudge = promptOf(out.trace, 'commit-nudge:bd-101')
    check(/nothing has been committed/.test(nudge ?? '') && nudge?.includes(SHA('a')) && /Files changed/.test(nudge ?? ''), 'commit-nudge names the uncommitted state, the base, and the report\'s file list', nudge)
    check(out.trace.some(t => t.label === 'review:bd-101') && JSON.stringify(out.result?.completed) === '["bd-101"]', 'nudged task is reviewed and completes')

    const stillUncommitted = oneTaskCanned({
      'impl:bd-101': { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), files: ['src/a.js'], head: SHA('a') },
      'commit-nudge:bd-101': { id: 'bd-101', status: 'IMPLEMENTED', files: ['src/a.js'], head: SHA('a') },
      'missing-blocker:bd-101': { id: 'bd-101', status: 'BLOCKED', blockerBead: 'bd-190' },
      'triage:bd-101': { decision: 'ESCALATE', detail: 'no commit on the task branch' },
      'notify:bd-101': { sent: true },
    })
    const out2 = await run({ args: liveArgs(), canned: stillUncommitted })
    assertNoThrow(out2)
    check(!out2.trace.some(t => t.label === 'review:bd-101'), 'no review dispatched against an empty range')
    check(/no commit/.test(promptOf(out2.trace, 'missing-blocker:bd-101') ?? ''), 'the blocker filing names the diagnosed cause')
    check(JSON.stringify(out2.result?.escalated) === '["bd-101"]', 'escalated with a precise cause', JSON.stringify(out2.result))
  }

  scenario('live-sim: a RESOLVEd blocker bead is closed by the merge that lands the retry')
  {
    const canned = oneTaskCanned({
      'impl:bd-101': [{ id: 'bd-101', status: 'BLOCKED', files: ['src/a.js'], blockerBead: 'bd-109' }, { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), files: ['src/a.js'], head: SHA('c') }],
      'triage:bd-101': { decision: 'RESOLVE', detail: 'the constant is named in the spec' },
      'clarify:bd-101': { recorded: true },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(/bd close bd-109/.test(promptOf(out.trace, 'merge:bd-101') ?? ''), 'merge dispatch closes the RESOLVEd blocker bead alongside the task bead')
    const clarify = promptOf(out.trace, 'clarify:bd-101')
    check(clarify?.includes('bd comment bd-101 <text>') && clarify?.includes('<clarification>\nthe constant is named in the spec\n</clarification>'), 'clarification written with the exact bd comment the implementer reads back, tagged', clarify)
    check(JSON.stringify(out.result?.completed) === '["bd-101"]' && out.result?.pendingRetry.length === 0, 'retried task completes and leaves pendingRetry', JSON.stringify(out.result))
  }

  scenario('live-sim: Finish reconciles escalated/pendingRetry against tracker status')
  {
    const canned = oneTaskCanned({
      'bd-ready': [{ ids: ['bd-101', 'bd-104'] }, { ids: [] }],
      'plan': { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: ['src/a.js'] }, { n: 4, id: 'bd-104', files: ['src/c.js'] }] },
      'impl:bd-104': { id: 'bd-104', status: 'BLOCKED', files: ['src/c.js'], blockerBead: 'bd-109' },
      'triage:bd-104': { decision: 'ESCALATE', detail: 'needs a decision' },
      'notify:bd-104': { sent: true },
      'reconcile-buckets': { closed: ['bd-104'] },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    const rec = promptOf(out.trace, 'reconcile-buckets')
    check(rec?.includes('bd-104') && /bd show/.test(rec ?? ''), 'reconciliation asks the tracker about every escalated/pendingRetry id', rec)
    check(JSON.stringify([...(out.result?.completed ?? [])].sort()) === '["bd-101","bd-104"]' && out.result?.escalated.length === 0, 'a tracker-closed id moves from escalated to completed', JSON.stringify(out.result))
    check(out.logs.some(l => /reconcil/i.test(l) && l.includes('bd-104')), 'reconciliation is logged by id')
    assertBucketsDisjoint(out.result)
  }

  scenario('live-sim: a null ledger append is retried once, then marked failed if the retry is null too')
  {
    let canned = oneTaskCanned({ 'ledger:bd-101': [null, { appended: true }], 'ledger:bd-101:retry': { appended: true } })
    let out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(out.counts['ledger:bd-101'] === 1 && out.counts['ledger:bd-101:retry'] === 1, 'one retry dispatch after the null flush', JSON.stringify(out.counts))
    check(taskLedgerLine(out.trace, 'bd-101', /: complete/, { retry: true })?.startsWith('Task 1 (bd-101): complete'), 'the retry carries the same completion line shape')
    check(JSON.stringify(out.result?.ledgerAppendFailed) === '[]', 'nothing marked failed when the retry lands')
    check(out.logs.some(l => /ledger-append retried: ledger:bd-101/.test(l)), 'the retry is logged by label')
    canned = oneTaskCanned({ 'ledger:bd-101': null, 'ledger:bd-101:retry': null })
    out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(JSON.stringify(out.result?.ledgerAppendFailed) === '["ledger:bd-101"]', 'the lost flush is returned by label', JSON.stringify(out.result?.ledgerAppendFailed))
    check(out.logs.some(l => l.startsWith('ledger-append-failed: ledger:bd-101')), 'a ledger-append-failed marker is logged')
    check((out.result?.metrics?.[3] ?? '').includes('append-failed 1'), 'Metrics ledger-check line counts the failed append', out.result?.metrics?.[3])
    check(JSON.stringify(out.result?.completed) === '["bd-101"]', 'the task still completes — the loss is recorded, not fatal')
  }

  scenario('live-sim: retried ledger lines and notifications carry ids and outcome tokens, never the triage free text')
  {
    const DETAIL = 'hunt for weakened assertions, hardcoded expected values and deleted tests in the diff'
    let canned = oneTaskCanned({
      'impl:bd-101': [{ id: 'bd-101', status: 'BLOCKED', files: ['src/a.js'], blockerBead: 'bd-109' }, { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), files: ['src/a.js'], head: SHA('c') }],
      'triage:bd-101': { decision: 'RESOLVE', detail: DETAIL },
      'clarify:bd-101': { recorded: true },
      'ledger:bd-101': [null, { appended: true }],
      'ledger:bd-101:retry': { appended: true },
    })
    let out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(promptOf(out.trace, 'ledger:bd-101')?.includes(DETAIL), 'the first attempt carries the triage detail')
    const retry = promptOf(out.trace, 'ledger:bd-101:retry')
    check(!!retry && !retry.includes(DETAIL) && !retry.includes('weakened'), 'the retry elides the triage detail', retry)
    const rl = extractLedgerLine(retry)
    const m = LEDGER_LINE_RE.exec(rl ?? '')
    check(!!m && m[2] === 'bd-101' && m[3].startsWith('pending retry — RESOLVE') && rl.includes('bd-109'), 'the elided line keeps the resume shape, the id, the outcome token and the blocker bead id', rl)
    canned = oneTaskCanned({
      'impl:bd-101': { id: 'bd-101', status: 'BLOCKED', files: ['src/a.js'], blockerBead: 'bd-109' },
      'triage:bd-101': { decision: 'ESCALATE', detail: DETAIL },
      'notify:bd-101': [null, { sent: true }],
      'ledger:bd-101': null,
      'ledger:bd-101:retry': { appended: true },
    })
    out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    const notifies = out.trace.filter(t => t.label === 'notify:bd-101').map(t => t.prompt)
    check(notifies.length === 2 && notifies[0].includes(DETAIL) && !notifies[1].includes(DETAIL) && notifies[1].includes('bd-109'), 'a null notify is retried once with the detail elided and the blocker bead named')
    const bl = extractLedgerLine(promptOf(out.trace, 'ledger:bd-101:retry'))
    check(!!bl && /\(bd-101\): BLOCKED — /.test(bl) && !bl.includes(DETAIL) && bl.includes('bd-109'), 'the elided BLOCKED line keeps the shape, id and blocker bead', bl)
    check(JSON.stringify(out.result?.escalated) === '["bd-101"]', 'the task is still quarantined')
  }

  scenario('live-sim: blocker entries cluster by triage cause across tasks, whatever the decision')
  {
    const CAUSE = 'report looked up under the bead id instead of the plan ordinal'
    const ids = ['bd-101', 'bd-102', 'bd-103']
    const canned = oneTaskCanned({
      'bd-ready': [{ ids }, { ids: [] }],
      'plan': { planPath: PLANPATH, mapping: ids.map((id, i) => ({ n: i + 1, id, files: [`src/${i}.js`] })) },
      'notify:bd-103': { sent: true },
      'ledger-recurring:1': { appended: true },
    })
    ids.forEach((id, i) => {
      canned[`impl:${id}`] = [{ id, status: 'BLOCKED', files: [`src/${i}.js`], blockerBead: `bd-11${i + 1}` }, { id, status: 'IMPLEMENTED', base: SHA('a'), files: [`src/${i}.js`], head: SHA('c') }]
      canned[`triage:${id}`] = id === 'bd-103'
        ? { decision: 'ESCALATE', detail: `task ${id}: needs a decision`, cause: CAUSE }
        : { decision: 'RESOLVE', detail: `task ${id}: the report is task-${i + 1}-report.md`, cause: CAUSE }
      canned[`clarify:${id}`] = { recorded: true }
      canned[`review:${id}`] = { id, status: 'CLEAN' }
      canned[`merge:${id}`] = { id, merged: true, mergeExit: 0, mergeHead: true, head: SHA('b'), mergeBase: SHA('a'), rebaseConflictFiles: 0 }
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(out.counts['ledger-recurring:1'] === 1 && !out.counts['ledger-recurring:2'], 'exactly one cluster line, reported once', JSON.stringify(out.counts))
    const line = promptOf(out.trace, 'ledger-recurring:1')
    check(!!line && line.includes('Recurring blocker: ×3 across 3 task(s)') && line.includes(CAUSE), 'the cluster line names the kind, count, spread and root cause', line)
    check(out.logs.some(l => l.startsWith('RECURRING BLOCKER ×3')), 'the cluster is logged')
    check(promptOf(out.trace, 'final-review')?.includes('Recurring blocker:'), 'the final reviewer is told about blocker clusters')
    check(JSON.stringify([...(out.result?.completed ?? [])].sort()) === '["bd-101","bd-102"]' && JSON.stringify(out.result?.escalated) === '["bd-103"]', 'decisions are unchanged by the detector', JSON.stringify(out.result))
  }

  // ===== 3. null-injection scenarios =====
  scenario('null merge, transient: costs a round, completes exactly once, never the blocker path')
  {
    const canned = oneTaskCanned({
      'bd-ready': [{ ids: ['bd-101'] }, { ids: ['bd-101'] }, { ids: [] }],
      'merge:bd-101': [null, { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, head: SHA('b'), mergeBase: SHA('a') }],
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    const completions = taskLedgerLines(out.trace, 'bd-101').filter(l => /: complete/.test(l))
    check(completions.length === 1, `exactly one completion ledger line (got ${completions.length})`)
    check(!out.trace.some(t => /^(triage|missing-blocker|notify):/.test(t.label)), 'null merge never entered the blocker path')
    check(JSON.stringify(out.result?.completed) === '["bd-101"]' && out.result?.escalated.length === 0 && out.result?.pendingRetry.length === 0, 'task completed exactly once, no other bucket', JSON.stringify(out.result))
    check(out.logs.some(l => l.includes('NULL dispatch: merge:bd-101')), 'swallowed null merge is logged by label')
    check(out.logs.some(l => l.startsWith('merge for bd-101 unavailable (null dispatch) — no merge happened')), 'the merge site logs its own unsettled line')
    check(out.logs.some(l => l.includes('bounded null-retry 1/2')), 'no-progress round with a null took the bounded retry, not the stall')
    assertBucketsDisjoint(out.result)
  }

  // A script-echo dispatch whose script failed returns `scriptError` with placeholder fields; the
  // coordinator must take the null path, never read the placeholders as a result.
  const SE = name => `${name} exited 1; stderr: Error: failed to open database: migration required`
  scenario('script failure on bd-ready, permanent: null path to ready-unavailable, never an empty ready set')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'bd-ready': { ids: [], scriptError: SE('ready-in-tree') } }) })
    assertNoThrow(out)
    check(out.result?.stopReason === 'ready-unavailable', "stopReason = 'ready-unavailable', not 'ready-drained'", out.result?.stopReason)
    check(out.counts['bd-ready'] === 3, `bounded retry exactly as for a null (got ${out.counts['bd-ready']})`)
    check(out.result?.completed.length === 0 && !out.counts['sweep'], 'nothing completed, nothing fabricated')
    check(out.logs.some(l => l.startsWith('SCRIPT FAILURE: bd-ready') && l.includes('ready-in-tree exited 1') && l.includes('migration required')), 'failure logged with script name, exit code and stderr', out.logs.find(l => l.includes('SCRIPT FAILURE')))
    assertBucketsDisjoint(out.result)
  }

  scenario('script failure on bd-ready, transient: one retry then the run proceeds')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'bd-ready': [{ ids: [], scriptError: SE('ready-in-tree') }, { ids: ['bd-101'] }, { ids: [] }] }) })
    assertNoThrow(out)
    check(JSON.stringify(out.result?.completed) === '["bd-101"]' && out.result?.stopReason === 'ready-drained', 'work lands; drained only after a real empty set', JSON.stringify(out.result))
  }

  scenario('script failure on close-epics: placeholder rootClosed is ignored, closed zero epics')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'close-epics': { rootClosed: true, closedThisRun: ['bd-100'], scriptError: SE('close-in-tree-epics') } }) })
    assertNoThrow(out)
    check(out.result?.stopReason === 'ready-drained', 'run never stopped as root-closed on a failed script', out.result?.stopReason)
    check(JSON.stringify(out.result?.completed) === '["bd-101"]', 'work still lands')
    check(!out.counts['bd-ready-recheck'], 'placeholder closedThisRun triggers no closure re-check')
    check(out.logs.some(l => l.startsWith('SCRIPT FAILURE: close-epics')), 'failure logged')
    assertBucketsDisjoint(out.result)
  }

  scenario('script-echo prompts carry the failure rule')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned() })
    for (const label of ['bd-ready', 'close-epics', 'bd-ready-topup']) {
      const p = promptOf(out.trace, label) ?? ''
      check(p.includes('exits non-zero without printing `JQ_UNAVAILABLE:`') && p.includes('`scriptError`'), `${label} prompt: a non-zero exit is reported as scriptError, never as a result`, p)
    }
  }

  scenario('null bd-ready, permanent: stops as ready-unavailable, never reports completion')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'bd-ready': [null, null, null, null] }) })
    assertNoThrow(out)
    check(out.result?.stopReason === 'ready-unavailable', "stopReason = 'ready-unavailable'", out.result?.stopReason)
    check(out.counts['bd-ready'] === 3, `bounded: exactly 3 ready attempts (got ${out.counts['bd-ready']})`)
    check(out.result?.completed.length === 0 && out.result?.review === 'no work landed' && !out.counts['sweep'], 'nothing completed, no review or sweep fabricated')
    check(out.logs.some(l => l.includes('NOT completion')), 'stop log says this is not completion')
    assertBucketsDisjoint(out.result)
  }

  scenario('null bd-ready, transient: one retry then the run proceeds')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'bd-ready': [null, { ids: ['bd-101'] }, { ids: [] }] }) })
    assertNoThrow(out)
    check(JSON.stringify(out.result?.completed) === '["bd-101"]', 'work still lands after a transient ready outage', JSON.stringify(out.result))
    check(out.result?.stopReason === 'ready-drained', 'drained exit only after a REAL empty ready set', out.result?.stopReason)
  }

  scenario('null close-epics: closed zero epics, never rootClosed')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'close-epics': null }) })
    assertNoThrow(out)
    check(out.result?.stopReason === 'ready-drained', 'run never stopped as root-closed', out.result?.stopReason)
    check(JSON.stringify(out.result?.completed) === '["bd-101"]', 'work still lands under a close-epics outage')
    assertBucketsDisjoint(out.result)
  }

  scenario('null plan, permanent: bounded retry then plan-unavailable')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'bd-ready': { ids: ['bd-101'] }, 'plan': null }) })
    assertNoThrow(out)
    check(out.result?.stopReason === 'plan-unavailable', "stopReason = 'plan-unavailable'", out.result?.stopReason)
    check(out.counts['plan'] === 3, `bounded: exactly 3 plan attempts (got ${out.counts['plan']})`)
    check(out.result?.completed.length === 0 && out.result?.escalated.length === 0, 'no fabricated outcome for the un-planned ids')
    assertBucketsDisjoint(out.result)
  }

  scenario('null plan with already-mapped ready ids: those dispatch on the retained plan, only the unmapped wait')
  {
    const task = id => ({
      [`impl:${id}`]: { id, status: 'IMPLEMENTED', base: SHA('a'), files: [] },
      [`review:${id}`]: { id, status: 'CLEAN' },
      [`merge:${id}`]: { id, merged: true, mergeExit: 0, mergeHead: true, head: SHA('b'), mergeBase: SHA('a'), rebaseConflictFiles: 0 },
    })
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({
      ...task('bd-102'), ...task('bd-103'),
      // Round 1 maps bd-101 and bd-102; round 2's planner (needed for bd-103) returns null; round 3's maps bd-103.
      'bd-ready': [{ ids: ['bd-101'] }, { ids: ['bd-102', 'bd-103'] }, { ids: ['bd-103'] }, { ids: [] }],
      'plan': [
        { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: [] }, { n: 2, id: 'bd-102', files: [] }] },
        null,
        { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: [] }, { n: 2, id: 'bd-102', files: [] }, { n: 3, id: 'bd-103', files: [] }] },
      ],
    }) })
    assertNoThrow(out)
    check(JSON.stringify([...(out.result?.completed ?? [])].sort()) === '["bd-101","bd-102","bd-103"]' && out.result?.stopReason === 'ready-drained', 'all three land; the null planner round was not abandoned', JSON.stringify(out.result))
    const idx = label => out.trace.findIndex(t => t.label === label)
    check(idx('impl:bd-102') < idx('impl:bd-103'), 'bd-102 (mapped) ran in the null-planner round; bd-103 waited for the next planner', JSON.stringify(out.counts))
    check(!out.counts['unplanned-blocker:bd-103'] && out.result?.escalated.length === 0, 'the deferred id never takes the unplanned-blocker path', JSON.stringify(out.counts))
    check(out.logs.some(l => l.includes('dispatching the 1 ready id(s) already mapped on the retained plan')), 'the degrade is logged')
    assertBucketsDisjoint(out.result)
  }

  scenario('interleaved ready and planner nulls: neither infrastructure stop trips early')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({
      // ready null, planner null, ready null, planner null, then both answer.
      'bd-ready': [null, { ids: ['bd-101'] }, null, { ids: ['bd-101'] }, { ids: ['bd-101'] }, { ids: [] }],
      'plan': [null, null, { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: [] }] }],
    }) })
    assertNoThrow(out)
    check(JSON.stringify(out.result?.completed) === '["bd-101"]' && out.result?.stopReason === 'ready-drained', 'four mixed nulls (two of each) do not stop the run; the work lands', JSON.stringify(out.result))
    check(out.counts['plan'] === 3 && out.counts['bd-ready'] === 6, 'each stop counts only its own consecutive nulls', JSON.stringify(out.counts))
  }

  scenario('null implement, transient: no bucket, re-enters, completes once')
  {
    const canned = oneTaskCanned({
      'bd-ready': [{ ids: ['bd-101'] }, { ids: ['bd-101'] }, { ids: [] }],
      'impl:bd-101': [null, { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), files: ['src/a.js'] }],
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(JSON.stringify(out.result?.completed) === '["bd-101"]' && out.counts['merge:bd-101'] === 1, 'completed exactly once, merged only on the recovered round', JSON.stringify(out.result))
    assertBucketsDisjoint(out.result)
  }

  for (const [label, extra] of [
    ['review:bd-101', {}],
    ['fix:bd-101', { 'review:bd-101': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'f' } }],
  ]) {
    scenario(`null ${label.split(':')[0]}: not CLEAN, not BLOCKED — no bucket, no merge, no throw`)
    {
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({ ...extra, [label]: null }) })
      assertNoThrow(out)
      const r = out.result
      check(r && r.completed.length === 0 && r.escalated.length === 0 && r.pendingRetry.length === 0, 'task in no terminal bucket', JSON.stringify(r))
      check(!out.trace.some(t => t.label === 'merge:bd-101'), 'never reached the merge gate (a null fix pass never merges unfixed)')
      check(!out.trace.some(t => t.label.startsWith('triage:')), 'never entered the blocker path')
      check(r?.stopReason === 'ready-drained', 'run drained instead of crashing', r?.stopReason)
      assertBucketsDisjoint(r)
    }
  }

  scenario('null triage: unsettled — no quarantine, no burned retry, no ledger line')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'impl:bd-101': { id: 'bd-101', status: 'BLOCKED', files: [], blockerBead: 'bd-109' }, 'triage:bd-101': null }) })
    assertNoThrow(out)
    const r = out.result
    check(r && r.escalated.length === 0 && r.pendingRetry.length === 0, 'neither quarantined nor retry-burned', JSON.stringify(r))
    check(!out.trace.some(t => ['ledger:bd-101', 'notify:bd-101', 'clarify:bd-101'].includes(t.label)), 'no ledger line, neither triage branch executed')
    check(out.logs.some(l => l.includes('unsettled')), 'unsettled state is logged')
    assertBucketsDisjoint(r)
  }

  scenario('null blocker filing: BLOCKED task with no bead is left unsettled, never triaged blind')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'impl:bd-101': { id: 'bd-101', status: 'BLOCKED', files: [] }, 'missing-blocker:bd-101': null }) })
    assertNoThrow(out)
    check(out.trace.some(t => t.label === 'missing-blocker:bd-101') && !out.trace.some(t => t.label === 'triage:bd-101'), 'fallback filing attempted; triage never dispatched against an undefined bead')
    check(out.result?.escalated.length === 0 && out.result?.pendingRetry.length === 0, 'no terminal bucket', JSON.stringify(out.result))
    assertBucketsDisjoint(out.result)
  }

  scenario('null final-review: explicit UNAVAILABLE, never "no findings"')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'final-review': null }) })
    assertNoThrow(out)
    check(typeof out.result?.review === 'string' && out.result.review.includes('FINAL REVIEW UNAVAILABLE'), 'review is the explicit UNAVAILABLE string', out.result?.review)
    check(out.trace.findIndex(t => t.label === 'assemble:final') >= 0 && out.trace.findIndex(t => t.label === 'assemble:final') < out.trace.findIndex(t => t.label === 'final-review'), 'the assembler ran first')
    check(out.result?.reviewPath === null, 'no review file was written, so reviewPath is null', JSON.stringify(out.result?.reviewPath))
  }

  // ===== Final-review size switch (spec §B3): assemble → single | split =====
  {
    const FR = /^(assemble:final|ledger-append:metrics|final-review.*)$/
    const frLabels = out => out.trace.map(t => t.label).filter(l => FR.test(l))
    const frLedger = out => extractLedgerLines(promptOf(out.trace, 'ledger-append:metrics')).find(l => l.startsWith('Final review:')) ?? null
    const asmOf = (o = {}) => ({ dir: FR_DIR, exit: 0, fits: 'fits: yes (12000 of 80000)', clusterFits: [], clusters: 0, ...o })
    const SPLIT = { fits: 'fits: no (300000 of 80000)', clusterFits: ['cluster-fits: alpha yes (90000 of 80000)', 'cluster-fits: beta yes (70000 of 80000)'], clusters: 2 }
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
    const verdictFile = (out, label) => out.result?.reviewPath === REVIEW_PATH && !('reviewBody' in (out.result ?? {})) && label

    scenario('final review: fits → one reviewer on the assembled digest')
    {
      const out = await run({ args: liveArgs(), canned: oneTaskCanned() })
      assertNoThrow(out)
      check(same(frLabels(out), ['assemble:final', 'ledger-append:metrics', 'final-review']), 'assemble precedes the Metrics append, then one final review', JSON.stringify(frLabels(out)))
      check(out.trace.length === 22, `22 agent dispatches (got ${out.trace.length})`)
      check(frLedger(out) === 'Final review: single (inputs 12K <= 40% of 200K) · clusters 0', 'ledger line in the Metrics append', frLedger(out))
      check(promptOf(out.trace, 'assemble:final')?.includes('[THRESHOLD] = 80000'), 'threshold is 40% of the 200K fallback window')
      check(promptOf(out.trace, 'final-review')?.includes(`${FR_DIR}/digest.md`), 'the reviewer is pointed at the assembled digest')
      check(promptOf(out.trace, 'final-review')?.includes('"## Untested scope"'), 'the single reviewer prompt fixes the review-file headings')
      check(out.result?.review === 'ready' && out.result?.reviewPath === REVIEW_PATH, 'returns the verdict line and reviewPath', JSON.stringify([out.result?.review, out.result?.reviewPath]))
      check(!JSON.stringify(out.result).includes('looks fine'), 'no review body in the return')
    }

    scenario('final review: config.contextWindows.finalReview sets the threshold')
    {
      const out = await run({ args: liveArgs({ config: cfg({ contextWindows: { finalReview: 1000000 } }) }), canned: oneTaskCanned() })
      assertNoThrow(out)
      check(promptOf(out.trace, 'assemble:final')?.includes('[THRESHOLD] = 400000'), 'threshold 400000 in the assemble prompt')
      check(frLedger(out) === 'Final review: single (inputs 12K <= 40% of 1000K) · clusters 0', 'ledger names the configured window', frLedger(out))
      const launch = extractLedgerLines(promptOf(out.trace, 'ledger-append:launch')).find(l => l.startsWith('Launch: args ')) ?? ''
      check(launch.includes('"contextWindows":{"finalReview":1000000}') && launch.includes('"runTag":'), 'the Launch: args line carries config.contextWindows and runTag', launch.slice(0, 300))
    }

    scenario('final review: does not fit → one reviewer per cluster, then the seam reviewer')
    {
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({
        'assemble:final': asmOf(SPLIT),
        'final-review:cluster:1': { verdict: 'ready', path: 'c1' }, 'final-review:cluster:2': { verdict: 'ready', path: 'c2' },
        'final-review:seam': { verdict: 'ready', path: REVIEW_PATH },
      }) })
      assertNoThrow(out)
      check(same(frLabels(out), ['assemble:final', 'ledger-append:metrics', 'final-review:cluster:1', 'final-review:cluster:2', 'final-review:seam']), 'clusters then seam; no single review', JSON.stringify(frLabels(out)))
      check(out.trace.length === 24, `24 agent dispatches (got ${out.trace.length})`)
      check(frLedger(out) === 'Final review: split (inputs 300K > 40% of 200K) · clusters 2', 'split ledger line', frLedger(out))
      check(promptOf(out.trace, 'final-review:cluster:2')?.includes(`final-review-${EPIC}.cluster-2.md`) && promptOf(out.trace, 'final-review:cluster:2')?.includes('beta'), 'cluster 2 writes its own file and names beta')
      const seam = promptOf(out.trace, 'final-review:seam') ?? ''
      check(seam.includes(`final-review-${EPIC}.cluster-1.md`) && seam.includes(`final-review-${EPIC}.cluster-2.md`) && seam.includes(REVIEW_PATH), 'the seam reviewer gets both cluster files and writes the handoff file')
      check(out.result?.review === 'ready' && out.result?.reviewPath === REVIEW_PATH, 'review is the seam verdict; reviewPath is the handoff file', JSON.stringify([out.result?.review, out.result?.reviewPath]))
    }

    scenario('final review: a cluster name with a space is reviewed; a cluster-count mismatch is unreviewed')
    {
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({
        'assemble:final': asmOf({ fits: 'fits: no (300000 of 80000)', clusterFits: ['cluster-fits: run marker yes (60000 of 80000)', 'cluster-fits: hooks yes (70000 of 80000)'], clusters: 3 }),
        'final-review:cluster:1': { verdict: 'ready', path: 'c1' }, 'final-review:cluster:2': { verdict: 'ready', path: 'c2' },
        'final-review:seam': { verdict: 'ready', path: REVIEW_PATH },
      }) })
      assertNoThrow(out)
      check(same(frLabels(out), ['assemble:final', 'ledger-append:metrics', 'final-review:cluster:1', 'final-review:cluster:2', 'final-review:seam']), 'both parsable clusters are reviewed, then the seam', JSON.stringify(frLabels(out)))
      check(promptOf(out.trace, 'final-review:cluster:1')?.includes('run marker'), 'the spaced cluster name survives into its prompt')
      const msg = '1 cluster(s) in clusters.json with no parsable cluster-fits line'
      check(out.result?.review === `not ready (unreviewed: ${msg})`, 'the dropped cluster makes the verdict not ready', out.result?.review)
      check(promptOf(out.trace, 'final-review:seam')?.includes(msg), 'the seam prompt names the unparsed-cluster entry')
      check(promptOf(out.trace, 'final-review:cluster:1')?.includes('"## Untested scope"') && promptOf(out.trace, 'final-review:seam')?.includes('"## Untested scope"'), 'cluster and seam prompts fix the review-file headings')
    }

    scenario('final review: provenance-only refusal permits bounded review but never ready')
    {
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'assemble:final': asmOf({ exit: 2, fits: 'unavailable', cause: 'review input selection: provenance unavailable; captured source available' }) }) })
      assertNoThrow(out)
      check(out.counts['final-review'] === 1, 'captured source reaches a bounded review despite provenance gaps', JSON.stringify(out.counts))
      check(out.result?.review?.startsWith('not ready (') && out.result.review.includes('whole-epic'), 'synthetic ready cannot clear mechanically incomplete whole-epic coverage', out.result?.review)
      check(promptOf(out.trace, 'final-review')?.includes('bounded-review'), 'bounded artifact uses the mechanical incomplete writer')
      const denied = await run({ args: liveArgs(), canned: oneTaskCanned({ 'assemble:final': asmOf({ exit: 2, fits: 'unavailable', cause: 'review source guard: existing partial output' }) }) })
      check(!denied.counts['final-review'] && denied.result?.reviewPath === null, 'source/write refusal remains hard unavailable')
    }

    scenario('final review: assembler unavailable → uncapped single on direct inputs')
    {
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'assemble:final': null }) })
      assertNoThrow(out)
      check(same(frLabels(out), ['assemble:final', 'ledger-append:metrics', 'final-review']), 'single review after the null assemble', JSON.stringify(frLabels(out)))
      check(out.trace.length === 22, `22 agent dispatches (got ${out.trace.length})`)
      check(promptOf(out.trace, 'final-review')?.includes('/super-code/scripts/review-package ') && !promptOf(out.trace, 'final-review')?.includes('subagent-driven-development/scripts/review-package') && !promptOf(out.trace, 'final-review')?.includes('digest.md'), 'direct inputs: super-code\'s scoped review package, no digest')
      check(frLedger(out) === 'Final review: single (assembler unavailable)', 'ledger line', frLedger(out))
      check(out.result?.review === 'ready' && out.result?.reviewPath === REVIEW_PATH, 'verdict not capped', JSON.stringify([out.result?.review, out.result?.reviewPath]))
    }

    scenario('final review: assembled-size exit 3 → single on direct inputs, verdict capped')
    {
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'assemble:final': asmOf({ exit: 3, fits: 'fits: no (300000 of 80000)' }) }) })
      assertNoThrow(out)
      check(same(frLabels(out), ['assemble:final', 'ledger-append:metrics', 'final-review']), 'one single review', JSON.stringify(frLabels(out)))
      check(out.trace.length === 22, `22 agent dispatches (got ${out.trace.length})`)
      check(promptOf(out.trace, 'final-review')?.includes('no usable clusters') && promptOf(out.trace, 'final-review')?.includes('review-package'), 'the reviewer is told, on direct inputs')
      check(frLedger(out) === 'Final review: single (no usable clusters — capped)', 'ledger line', frLedger(out))
      check(out.result?.review === 'not ready (unreviewed: inputs exceed the window and no usable clusters)' && out.result?.reviewPath === REVIEW_PATH, 'a reviewer "ready" is capped to not ready', JSON.stringify([out.result?.review, out.result?.reviewPath]))
      const kept = await run({ args: liveArgs(), canned: oneTaskCanned({ 'assemble:final': asmOf({ exit: 3, fits: 'fits: no (300000 of 80000)' }), 'final-review': { verdict: 'not ready (a defect in a.js)', path: REVIEW_PATH } }) })
      check(kept.result?.review === 'not ready (a defect in a.js; unreviewed: inputs exceed the window and no usable clusters)', 'the reviewer\'s own summary is kept', kept.result?.review)
      const noFits = await run({ args: liveArgs(), canned: oneTaskCanned({ 'assemble:final': asmOf({ exit: 3, fits: '' }) }) })
      check(noFits.result?.review === 'not ready (unreviewed: inputs exceed the window and no usable clusters)', 'exit 3 with no fits line is still capped', noFits.result?.review)
    }

    scenario('final review: assembled-size exit 3 with fits: yes → uncapped single on direct inputs')
    {
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'assemble:final': asmOf({ exit: 3, fits: 'fits: yes (12000 of 80000)' }) }) })
      assertNoThrow(out)
      check(same(frLabels(out), ['assemble:final', 'ledger-append:metrics', 'final-review']), 'one single review', JSON.stringify(frLabels(out)))
      check(out.trace.length === 22, `22 agent dispatches (got ${out.trace.length})`)
      const p = promptOf(out.trace, 'final-review') ?? ''
      check(p.includes('review-package') && !p.includes('no usable clusters') && !p.includes('digest.md'), 'direct inputs, not told it is capped')
      check(frLedger(out) === 'Final review: single (inputs fit; clusters.json rejected — direct inputs)', 'ledger line names the cause', frLedger(out))
      check(out.result?.review === 'ready', 'verdict not capped', out.result?.review)
    }

    scenario('final review: a null cluster review is unreviewed, the seam still runs')
    {
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({
        'assemble:final': asmOf(SPLIT),
        'final-review:cluster:1': { verdict: 'ready', path: 'c1' }, 'final-review:cluster:2': null,
        'final-review:seam': { verdict: 'ready', path: REVIEW_PATH },
      }) })
      assertNoThrow(out)
      check(same(frLabels(out), ['assemble:final', 'ledger-append:metrics', 'final-review:cluster:1', 'final-review:cluster:2', 'final-review:seam']), 'seam runs after a null cluster', JSON.stringify(frLabels(out)))
      check(out.trace.length === 24, `24 agent dispatches (got ${out.trace.length})`)
      check(out.result?.review === 'not ready (unreviewed: cluster 2 (beta): review unavailable)', 'never ready', out.result?.review)
      const seam = promptOf(out.trace, 'final-review:seam') ?? ''
      check(seam.includes(`cluster-1.md`) && !seam.includes(`cluster-2.md`) && seam.includes('cluster 2 (beta)'), 'the seam gets only the reviewed file and is told of the gap')
    }

    scenario('final review: a null seam review → the stub writes the handoff file')
    {
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({
        'assemble:final': asmOf(SPLIT),
        'final-review:cluster:1': { verdict: 'ready', path: 'c1' }, 'final-review:cluster:2': { verdict: 'ready', path: 'c2' },
        'final-review:seam': null, 'final-review:stub': { written: true, path: REVIEW_PATH },
      }) })
      assertNoThrow(out)
      check(same(frLabels(out), ['assemble:final', 'ledger-append:metrics', 'final-review:cluster:1', 'final-review:cluster:2', 'final-review:seam', 'final-review:stub']), 'stub after the null seam', JSON.stringify(frLabels(out)))
      check(out.trace.length === 25, `25 agent dispatches (got ${out.trace.length})`)
      const stub = promptOf(out.trace, 'final-review:stub') ?? ''
      check(stub.includes(REVIEW_PATH) && stub.includes('cluster-1.md') && stub.includes('cluster-2.md') && stub.includes('unreviewed: seam'), 'the stub names the handoff file, the cluster files and the unreviewed seam')
      check(out.result?.review === 'not ready (unreviewed: seam)' && out.result?.reviewPath === REVIEW_PATH, 'review is not ready; reviewPath still returned', JSON.stringify([out.result?.review, out.result?.reviewPath]))
    }

    scenario('final review: a null seam review whose stub is also null → reviewPath null')
    {
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({
        'assemble:final': asmOf(SPLIT),
        'final-review:cluster:1': { verdict: 'ready', path: 'c1' }, 'final-review:cluster:2': { verdict: 'ready', path: 'c2' },
        'final-review:seam': null, 'final-review:stub': null,
      }) })
      assertNoThrow(out)
      check(same(frLabels(out), ['assemble:final', 'ledger-append:metrics', 'final-review:cluster:1', 'final-review:cluster:2', 'final-review:seam', 'final-review:stub']), 'stub dispatched after the null seam', JSON.stringify(frLabels(out)))
      check(out.trace.length === 25, `25 agent dispatches (got ${out.trace.length})`)
      check(out.result?.review === 'not ready (unreviewed: seam)' && out.result?.reviewPath === null, 'review is not ready; no file was written, so reviewPath is null', JSON.stringify([out.result?.review, out.result?.reviewPath]))
    }

    scenario('final review: a failed stub writer leaves reviewPath null')
    {
      const out = await run({ args: liveArgs({ invocationId: 'inv-failed-writer' }), canned: oneTaskCanned({
        'assemble:final': asmOf(SPLIT),
        'final-review:cluster:1': { verdict: 'ready', path: 'c1' }, 'final-review:cluster:2': { verdict: 'ready', path: 'c2' },
        'final-review:seam': null, 'final-review:stub': { written: false },
      }) })
      assertNoThrow(out)
      check(out.result?.reviewPath === null && out.result?.review.includes('unreviewed: seam'), 'a writer reporting written false cannot authorize a final-review path', out.result?.reviewPath)
    }

    scenario('final review: an oversized cluster is not dispatched and is unreviewed')
    {
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({
        'assemble:final': asmOf({ fits: 'fits: no (300000 of 80000)', clusterFits: ['cluster-fits: a yes (60000 of 80000)', 'cluster-fits: b no (240000 of 80000)'], clusters: 2 }),
        'final-review:cluster:1': { verdict: 'ready', path: 'c1' }, 'final-review:seam': { verdict: 'ready', path: REVIEW_PATH },
      }) })
      assertNoThrow(out)
      check(same(frLabels(out), ['assemble:final', 'ledger-append:metrics', 'final-review:cluster:1', 'final-review:seam']), 'only cluster 1 is dispatched', JSON.stringify(frLabels(out)))
      check(out.trace.length === 23, `23 agent dispatches (got ${out.trace.length})`)
      check(out.result?.review === 'not ready (unreviewed: cluster 2 (b): over the window)', 'cluster 2 listed unreviewed', out.result?.review)
    }

    scenario('final review: no work landed → no assemble, no review, no reviewPath')
    {
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'bd-ready': { ids: [] } }) })
      assertNoThrow(out)
      check(!out.counts['assemble:final'] && !out.counts['final-review'] && out.result?.review === 'no work landed' && out.result?.reviewPath === null, 'nothing dispatched; reviewPath null', JSON.stringify([out.result?.review, out.result?.reviewPath]))
      check(frLedger(out) === null, 'no Final review: line')
    }
  }

  scenario('invocation review bundles: shared runTag, split/stub retention and explicit resume')
  {
    const temp = mkdtempSync(path.join(os.tmpdir(), 'invocation-bundles-'))
    try {
      const ws = `${temp}/.superpowers/sdd/${EPIC}-plan`
      const bundles = []
      for (const [invocationId, split] of [['inv-first', false], ['inv-second', true]]) {
        const out = await run({ args: liveArgs({ integrationWorktree: temp, runTag: 'shared-run', invocationId }), canned: oneTaskCanned({
          'plan': { planPath: `${ws}/${EPIC}-plan.md`, mapping: [{ n: 1, id: 'bd-101', files: ['src/a.js'] }] },
          'assemble:final': { dir: `${ws}/assembled/final-review-${invocationId}-final`, exit: 0,
            fits: split ? 'fits: no (300000 of 80000)' : 'fits: yes (12000 of 80000)',
            clusterFits: split ? ['cluster-fits: alpha yes (60000 of 80000)'] : [], clusters: split ? 1 : 0 },
          'final-review:cluster:1': { verdict: 'ready', path: 'cluster' },
          'final-review:seam': null,
          'final-review:stub': { written: true, path: `${ws}/final-review-${invocationId}.md` },
        }) })
        assertNoThrow(out)
        const launchCall = out.trace.find(t => t.label === 'ledger-append:launch')
        check(launchCall?.opts.schema?.required?.includes('appended'), 'launch acknowledgment is requested as structured output from the runtime', JSON.stringify(launchCall?.opts.schema))
        check(launchCall?.prompt.endsWith('FINAL ANSWER: your structured result is the whole answer. Return every field your schema or output template defines, in full, and add no prose summary beside it.'), 'launch append asks its writer for the structured acknowledgment it consumes')
        const launch = extractLedgerLine(promptOf(out.trace, 'ledger-append:launch'))
        check(launch?.includes(`"invocationId":"${invocationId}"`), 'launch persists the invocation identity before any bundle output', launch)
        check(out.result?.reviewPath === `${ws}/final-review-${invocationId}.md`, `${invocationId}: final path belongs to this invocation`, out.result?.reviewPath)
        const assembly = promptOf(out.trace, 'assemble:final')?.match(/\[OUT_DIR\] = ([^;]+);/)?.[1]
        check(assembly === `${ws}/assembled/final-review-${invocationId}-final`, `${invocationId}: assembly directory belongs to this invocation`, assembly)
        const cluster = split ? promptOf(out.trace, 'final-review:cluster:1')?.match(/declared review artifact is (\S+?\.md)/)?.[1] : null
        if (split) {
          check(cluster === `${ws}/final-review-inv-second.cluster-1.md`, 'split cluster has invocation identity', cluster)
          for (const label of ['final-review:seam', 'final-review:stub']) check(promptOf(out.trace, label)?.includes(`${ws}/final-review-inv-second.md`), `${label}: uses this invocation final path`)
        }
        // Materialize the paths actually emitted by the coordinator: a shared path overwrites the
        // first bundle and fails the contents check, even if the returned verdict looks correct.
        const files = [out.result?.reviewPath, assembly && `${assembly}/digest.md`, cluster].filter(Boolean)
        for (const file of files) { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, invocationId) }
        bundles.push(files)
      }
      check(bundles[0].every(file => readFileSync(file, 'utf8') === 'inv-first'), 'second invocation leaves the earlier synthetic bundle unchanged')
      check(!bundles[1].some(file => bundles[0].includes(file)), 'single and split bundles have disjoint paths')
      const resumed = await run({ args: liveArgs({ runTag: 'shared-run', invocationId: 'inv-first' }), canned: oneTaskCanned({
        'read-ledger': { text: 'Launch: args {"runTag":"shared-run","invocationId":"inv-first"}' },
      }) })
      assertNoThrow(resumed)
      check(resumed.result?.reviewPath === `${FR_WS}/final-review-inv-first.md`, 'explicitly resumed invocation reuses its recorded identity', resumed.result?.reviewPath)
      check(!promptOf(resumed.trace, 'read-ledger')?.includes('uuidgen'), 'explicit resume never requests minting')
      const freshArgs = liveArgs({ runTag: 'shared-run', invocationId: undefined })
      const freshBundles = []
      for (const [invocationId, split] of [['inv-fresh-a', false], ['inv-fresh-b', true]]) {
        const reviewPath = `${FR_WS}/final-review-${invocationId}.md`
        const dir = `${FR_WS}/assembled/final-review-${invocationId}-final`
        const fresh = await run({ args: freshArgs, canned: oneTaskCanned({
          'read-ledger': { text: 'Launch: args {"runTag":"shared-run","invocationId":"inv-first"}', invocationId },
          'assemble:final': { dir, exit: 0, fits: split ? 'fits: no (300000 of 80000)' : 'fits: yes (12000 of 80000)',
            clusterFits: split ? ['cluster-fits: alpha yes (60000 of 80000)'] : [], clusters: split ? 1 : 0 },
          'final-review': { verdict: 'ready', path: reviewPath },
          'final-review:cluster:1': { verdict: 'ready', path: `${FR_WS}/final-review-${invocationId}.cluster-1.md` },
          'final-review:seam': { verdict: 'ready', path: reviewPath },
        }) })
        assertNoThrow(fresh)
        const freshLaunch = extractLedgerLine(promptOf(fresh.trace, 'ledger-append:launch'))
        const minted = freshLaunch?.startsWith('Launch: args ') ? JSON.parse(freshLaunch.slice(13)).invocationId : null
        check(typeof minted === 'string' && minted !== 'inv-first' && minted !== 'shared-run', 'fresh invocation mints its own token instead of copying the last launch', freshLaunch)
        check(minted === invocationId, 'Launch persists exactly the fresh mechanical boundary token', minted)
        check(JSON.stringify(fresh.trace.slice(0, 2).map(t => t.label)) === '["read-ledger","ledger-append:launch"]', 'Resume acquisition precedes the existing acknowledged Launch append with no extra dispatch')
        const resume = fresh.trace[0]
        check(resume.prompt.includes('uuidgen') && !!resume.opts.schema.properties.invocationId, 'omitted-ID Resume requests external minting and its structured identity field')
        check(fresh.trace[1].opts.schema.required.includes('appended'), 'fresh Launch requests persistence acknowledgment')
        const assembly = promptOf(fresh.trace, 'assemble:final')?.match(/\[OUT_DIR\] = ([^;]+);/)?.[1]
        check(assembly === dir && fresh.result?.reviewPath === reviewPath, 'fresh assembly and review destinations use the supplied token', JSON.stringify([assembly, fresh.result?.reviewPath]))
        const reviewLabel = split ? 'final-review:seam' : 'final-review'
        check(promptOf(fresh.trace, reviewLabel)?.includes(reviewPath), 'review writer uses this fresh invocation destination')
        if (split) check(promptOf(fresh.trace, 'final-review:cluster:1')?.includes(`${FR_WS}/final-review-${invocationId}.cluster-1.md`), 'fresh split cluster uses its invocation identity')
        freshBundles.push({ assembly, reviewPath: fresh.result?.reviewPath })
      }
      check(freshBundles[0].assembly !== freshBundles[1].assembly && freshBundles[0].reviewPath !== freshBundles[1].reviewPath, 'two fresh launches sharing args and prior ledger have distinct assembly and review destinations')
    } finally { rmSync(temp, { recursive: true, force: true }) }
  }

  scenario('invocation identity persistence gaps and unsafe tokens never create review artifacts')
  {
    for (const reply of [null, { appended: false }]) {
      const out = await run({ args: liveArgs({ invocationId: 'inv-gap' }), canned: oneTaskCanned({ 'ledger-append:launch': reply, 'ledger-append:launch:retry': reply }) })
      assertNoThrow(out)
      check(!out.counts['assemble:final'] && !out.counts['final-review'] && out.result?.reviewPath === null, 'unconfirmed identity persistence suppresses assembly and final review', JSON.stringify(out.result))
      check(out.result?.review?.includes('invocation identity'), 'persistence gap is explicit in the unavailable review', out.result?.review)
    }
    for (const invocationId of ['../escape', 'a/b', '', 'a b']) {
      const out = await run({ args: liveArgs({ invocationId }), canned: oneTaskCanned() })
      check(!!out.error && out.trace.length === 0, `unsafe invocation token ${JSON.stringify(invocationId)} fails before dispatch`, out.error?.message)
    }
  }

  scenario('null sweep: explicit SWEEP UNAVAILABLE, never green')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'sweep': null }) })
    assertNoThrow(out)
    check(out.result?.sweep?.startsWith('SWEEP UNAVAILABLE'), 'returned sweep is the explicit UNAVAILABLE string', out.result?.sweep)
    check(promptOf(out.trace, 'final-review')?.includes('SWEEP UNAVAILABLE'), 'the final reviewer reads the unavailable measurement')
  }

  scenario('null read-ledger: retried once; a second null degrades resume loudly, run proceeds')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'read-ledger': null, 'read-ledger:retry': null }) })
    assertNoThrow(out)
    check(out.counts['read-ledger'] === 1 && out.counts['read-ledger:retry'] === 1, 'one read, one retry')
    check(JSON.stringify(out.result?.completed) === '["bd-101"]', 'run proceeds to a normal finish', JSON.stringify(out.result))
    check(out.logs.some(l => l.includes('ledger read unavailable')), 'degraded resume is logged')
  }

  scenario('null read-ledger:finish: Metrics lines say UNAVAILABLE, never zero counts')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'read-ledger:finish': null, 'read-ledger:finish:retry': null }) })
    assertNoThrow(out)
    const m = out.result?.metrics ?? []
    check(m.length === 4 && m.every(l => l.startsWith('Metrics: UNAVAILABLE')), 'all four lines are explicit UNAVAILABLE lines', JSON.stringify(m))
    check(m.every(l => l.includes('this invocation only: completed 1')), 'UNAVAILABLE lines carry the invocation counts, labelled', m[0])
    const written = extractLedgerLines(promptOf(out.trace, 'ledger-append:metrics'))
    check(JSON.stringify(written.slice(0, 4)) === JSON.stringify(m) && written.length === 5 && written[4].startsWith('Final review: '), 'the same four lines reach the ledger, then the Final review: line')
  }

  scenario('read-ledger: a null first read is recovered by the retry; the read echoes scripts/ledger-digest')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'read-ledger': null,
      'read-ledger:retry': { text: `Task 1 (bd-101): complete, review clean` } }) })
    assertNoThrow(out)
    check(!out.logs.some(l => l.includes('ledger read unavailable')), 'no degraded-resume log')
    check(out.logs.some(l => l.startsWith('resume: reconstructed')), 'resume reconstructed from the retry')
    const p = promptOf(out.trace, 'read-ledger') ?? ''
    check(p.includes('scripts/ledger-digest') && !p.includes('cat '), 'the read runs the digest script, not cat', p)
  }

  scenario('ALL dispatches null simultaneously: nothing throws, nothing fabricated')
  {
    const out = await run({ args: liveArgs(), canned: {}, nullAll: true })
    assertNoThrow(out)
    const r = out.result
    check(r && r.completed.length === 0 && r.escalated.length === 0 && r.pendingRetry.length === 0 && r.parked.length === 0, 'all buckets empty', JSON.stringify(r))
    check(r?.stopReason === 'ready-unavailable' && r?.review === 'no work landed' && r?.stalled === false, 'stops as ready-unavailable; no review; not a stall', JSON.stringify(r))
    assertBucketsDisjoint(r)
  }

  scenario('recovery contract: durable obligations and fix history survive digest and clean retry')
  {
    // Breaks caught: dropping a Recovery line, evidence truncation, clearing unrelated obligations,
    // replacing fix history with latest task status, and silently ignoring an unreadable record.
    const records = [
      { version: 1, id: 'merge-lane', kind: 'hold', operation: 'record', reason: 'dirty integration', evidence: ['merge:bd-101', 'task-1-report.md'], data: { dirty: ['caller.txt'] } },
      { version: 1, id: 'bd-101', kind: 'pending-closure', operation: 'record', reason: 'tracker closure unconfirmed', evidence: ['task-1-report.md', 'bead:bd-112', 'bead:bd-109'], data: { head: SHA('b'), reviewBead: 'bd-112', blockerBead: 'bd-109' } },
      { version: 1, id: 'run-1:sweep', kind: 'deferred', operation: 'record', reason: 'caller owns full suite', evidence: ['progress.md#Launch:run-1'], data: { owner: 'caller', command: 'npm test' } },
      { version: 1, id: 'bd-101', kind: 'fix', operation: 'record', reason: 'review finding', evidence: ['task-1-review.md', 'task-1-report.md'], data: { outcome: 'FIXED', reviewPath: 'task-1-review.md', head: SHA('f') } },
      { version: 1, id: 'merge-lane', kind: 'hold', operation: 'clear', reason: 'caller committed stray file', evidence: ['git:' + SHA('e')], data: {} },
    ]
    const gaps = [
      'Recovery: {broken',
      'Recovery: ' + JSON.stringify({ ...records[0], version: 2 }),
      'Recovery: ' + JSON.stringify({ ...records[0], evidence: [] }),
      'Recovery: ' + JSON.stringify({ ...records[3], operation: 'clear' }),
    ]
    const dir = mkdtempSync(path.join(os.tmpdir(), 'recovery-roundtrip-'))
    try {
      const f = path.join(dir, 'progress.md')
      const lines = [
        '# SDD ledger — plan: recovery-plan.md',
        ...records.map(r => 'Recovery: ' + JSON.stringify(r)), ...gaps,
        'Task 1 (bd-101): pending retry',
      ]
      writeFileSync(f, lines.join('\n') + '\n')
      const text = execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), f], { encoding: 'utf8' })
      check(text.startsWith('# ledger-digest: 10 of 11 lines\n'), 'digest counts recovery records and gaps along with legacy Task tokens', text)
      check(records.every(r => text.includes('Recovery: ' + JSON.stringify(r))) && gaps.every(g => text.includes(g)), 'digest transports complete evidence and uninterpretable recovery lines verbatim', text)
      const validText = text.split('\n').filter(line => !gaps.includes(line)).join('\n').replace('# ledger-digest: 10 of 11 lines', '# ledger-digest: 6 of 7 lines')
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'read-ledger': { text: validText },
        'resume-check:bd-101': { landed: true, closed: [], open: ['bd-101', 'bd-112', 'bd-109'] },
        'close-only:bd-101': { status: 'CLOSED' },
      }) })
      assertNoThrow(out)
      check(out.result?.completed.includes('bd-101') && !out.result?.pendingRetry.includes('bd-101'), 'a later clean retry supersedes terminal status independently')
      check(JSON.stringify(out.result?.recovery?.fixHistory) === JSON.stringify([records[3]]), 'earlier FIXED record survives the clean retry intact', JSON.stringify(out.result?.recovery))
      check(JSON.stringify(out.result?.recovery?.obligations) === JSON.stringify([records[2]]), 'clears only matching hold and confirmed pending closure; deferred obligation stays owned by caller', JSON.stringify(out.result?.recovery))
      const held = await run({ args: liveArgs(), canned: oneTaskCanned({ 'read-ledger': { text },
        'resume-check:bd-101': { landed: true, closed: [], open: ['bd-101', 'bd-112', 'bd-109'] },
      }) })
      assertNoThrow(held)
      check(held.result?.stopReason === 'recovery-held' && !held.counts['impl:bd-101'] && !held.counts['close-only:bd-101'], 'unresolved malformed scope prevents new retry and closure work')
      check(held.result?.recovery?.obligations?.some(r => r.kind === 'pending-closure' && r.id === 'bd-101') && JSON.stringify(held.result?.recovery?.fixHistory) === JSON.stringify([records[3]]), 'malformed scope retains valid pending closure and fix history')
      check(held.result?.recovery?.gaps?.length === 4 && gaps.every(raw => held.result.recovery.gaps.some(g => g.source?.endsWith('/progress.md') && Number.isInteger(g.digestLine) && g.preview === raw.slice(0, 200) && g.reason && !('raw' in g))), 'malformed, unknown-version, evidenceless and fix-clear records retain bounded diagnostics and original ledger bytes', JSON.stringify(held.result?.recovery))
      check(readFileSync(f, 'utf8') === lines.join('\n') + '\n', 'invalid raw records remain unchanged in their original ledger')
      const clear = taskLedgerLines(out.trace, 'bd-101', { recovery: true }).filter(l => l.startsWith('Recovery: ')).map(l => JSON.parse(l.slice(10)))
      check(clear.some(r => r.kind === 'pending-closure' && r.operation === 'clear' && r.id === 'bd-101' && r.evidence.includes('bead:bd-101')), 'confirmed tracker closure emits a durable matching clear', JSON.stringify(clear))
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }

  scenario('recovery digest: oversized records expose source gaps without echoing evidence bodies')
  {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'recovery-size-'))
    try {
      const f = path.join(dir, 'progress.md')
      const body = 'PRIVATE-EVIDENCE-BODY'.repeat(1000)
      const lines = [
        'Recovery: {broken ' + body,
        'Recovery: ' + JSON.stringify({ version: 9, data: body }),
        'Recovery: ' + JSON.stringify({ version: 1, id: 'bd-101', kind: 'hold', operation: 'record', reason: 'needs review', evidence: ['source.md'], data: { body } }),
        'Task 1 (bd-101): complete, review clean',
      ]
      writeFileSync(f, lines.join('\n') + '\n')
      const text = execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), f], { encoding: 'utf8' })
      check(text.startsWith('# ledger-digest: 4 of 4 lines\n') && text.includes('Task 1 (bd-101): complete, review clean'), 'oversized-record gaps participate in existing header count and Task transport', text.slice(0, 400))
      check(text.length < 1500 && !text.includes('PRIVATE-EVIDENCE-BODY') && readFileSync(f, 'utf8').includes(body), 'evidence remains on disk while digest transports bounded gap references', text.slice(0, 400))
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'read-ledger': { text }, 'bd-ready': { ids: [] } }) })
      assertNoThrow(out)
      const gaps = out.result?.recovery?.gaps
      check(gaps?.length === 3 && [1, 2, 3].every(line => gaps.some(g => g.source === f && g.line === line && g.reason && !('raw' in g) && JSON.stringify(g).length < 500)), 'malformed, unknown and oversized structured records expose original source line references without full raw content', JSON.stringify(gaps))
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }

  scenario('recovery producers: holds, closures, fix outcomes and deferred sweep carry durable evidence')
  {
    const recoveryLines = trace => trace.flatMap(t => extractLedgerLines(t.prompt)).filter(l => l.startsWith('Recovery: ')).map(l => JSON.parse(l.slice(10)))
    const held = await run({ args: liveArgs(), canned: oneTaskCanned({ 'merge:bd-101': { id: 'bd-101', merged: false, dirty: ['caller.txt'] } }) })
    const hold = recoveryLines(held.trace).find(r => r.kind === 'hold')
    check(hold?.operation === 'record' && hold.data.dirty.includes('caller.txt') && hold.evidence.includes('merge:bd-101'), 'dirty merge lane records its observed hold with source evidence', JSON.stringify(hold))
    const pending = await run({ args: liveArgs(), canned: oneTaskCanned({
      'read-ledger': { text: 'Task 1 (bd-101): pending retry' },
      'impl:bd-101': { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), head: SHA('c'), files: ['src/a.js'] },
      'review:bd-101': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'missing null guard' },
      'close-check:bd-101': { closed: [] }, 'close-only:bd-101': null,
      'ledger:bd-101': null, 'ledger:bd-101:retry': { appended: true },
    }) })
    const emitted = recoveryLines(pending.trace)
    const closure = emitted.find(r => r.kind === 'pending-closure')
    const fix = emitted.find(r => r.kind === 'fix')
    check(closure?.data.head === SHA('b') && closure.data.range === SHA('a') + '..' + SHA('b') && closure.evidence.includes('git:' + SHA('b')), 'pending closure preserves exact landing head and range', JSON.stringify(closure))
    check(fix?.data.outcome === 'FIXED' && fix.data.head === SHA('f') && fix.data.base === SHA('c') && fix.data.reviewPath.endsWith('task-1-review.md') && fix.evidence.includes(fix.data.reviewPath), 'review fix retains outcome, commit range and source artifacts', JSON.stringify(fix))
    const first = taskLedgerLines(pending.trace, 'bd-101', { recovery: true }).filter(l => l.startsWith('Recovery: '))
    const retry = taskLedgerLines(pending.trace, 'bd-101', { retry: true, recovery: true }).filter(l => l.startsWith('Recovery: '))
    check(first.length > 0 && JSON.stringify(first) === JSON.stringify(retry), 'elided append retry preserves every recovery record and evidence byte', JSON.stringify([first, retry]))
    const deferred = await run({ args: liveArgs({ deferSweep: true, runTag: 'run-1' }), canned: oneTaskCanned() })
    const obligation = recoveryLines(deferred.trace).find(r => r.kind === 'deferred')
    check(obligation?.operation === 'record' && obligation.data.owner === 'caller' && obligation.data.runTag === 'run-1' && obligation.evidence.some(e => e.includes('Launch:run-1')), 'caller-owned sweep obligation is durable with invocation evidence', JSON.stringify(obligation))
    check(deferred.result?.recovery?.obligations.some(r => r.id === obligation?.id), 'returned obligations reflect the emitted deferred measurement', JSON.stringify(deferred.result?.recovery))
    for (const out of [held, pending, deferred]) assertNoThrow(out)
  }

  scenario('current requirements reach initial, retry, fixer, reviewer and triage consumers')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({
      'impl:bd-101': [{ id: 'bd-101', status: 'BLOCKED', blockerBead: 'bd-109' }, { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), files: [] }],
      'triage:bd-101': { decision: 'RESOLVE', detail: 'Current bead amendment supplies the missing interface.' },
      'clarify:bd-101': { recorded: true },
      'review:bd-101': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'missing amended requirement' },
    }) })
    assertNoThrow(out)
    for (const label of ['impl:bd-101', 'triage:bd-101', 'review:bd-101', 'fix:bd-101']) {
      const prompts = out.trace.filter(t => t.label === label).map(t => t.prompt)
      check(prompts.length > 0 && prompts.every(p => p.includes('bd show bd-101 --json') && p.includes('Explicit task amendments') && p.includes('never override permissions')), label + ' reads current requirements with precedence and permission boundaries')
    }
    check(out.counts['impl:bd-101'] === 2 && out.counts.plan === 1, 'retry refreshes inputs without replanning frozen identities')
    check(promptOf(out.trace, 'close-check:bd-101')?.includes('bd-109'), 'resolved blocker status is required for completion')
  }
  scenario('recovery resume: durable landing reconciles before admission and closure is idempotent')
  {
    const pending = { version: 1, id: 'bd-101', kind: 'pending-closure', operation: 'record', reason: 'tracker closure unconfirmed', evidence: ['task-1-report.md', 'git:' + SHA('b')], data: { head: SHA('b'), range: SHA('a') + '..' + SHA('b'), reviewBead: 'bd-112', blockerBead: 'bd-109', extra: { retained: true } } }
    const text = 'Recovery: ' + JSON.stringify(pending)
    for (const closed of [[], ['bd-101'], ['bd-101', 'bd-112', 'bd-109']]) {
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({
        'read-ledger': { text }, 'bd-ready': { ids: [] }, 'close-epics': { rootClosed: true, closedThisRun: [] },
        'resume-check:bd-101': { landed: true, closed, open: ['bd-101', 'bd-112', 'bd-109'].filter(id => !closed.includes(id)) },
        'close-only:bd-101': { status: 'CLOSED' },
      }) })
      assertNoThrow(out)
      check(out.result?.completed.includes('bd-101') && !out.counts['impl:bd-101'] && !out.counts['review:bd-101'] && !out.counts['merge:bd-101'], 'Recovery-only landing completes without repeated implementation/review/merge')
      check((out.counts['close-only:bd-101'] ?? 0) === (closed.length === 3 ? 0 : 1), 'only observed-open closure dispatches repair')
      const p = promptOf(out.trace, 'resume-check:bd-101') ?? ''
      check(p.includes(SHA('b')) && p.includes('already-merged') && ['bd-101', 'bd-112', 'bd-109'].every(id => p.includes(id)), 'resume verifies exact original SHA and all associated tracker statuses')
      const writes = out.trace.flatMap(t => extractLedgerLines(t.prompt))
      check(writes.some(l => l.startsWith('Recovery: ') && JSON.parse(l.slice(10)).operation === 'clear'), 'confirmed recovery is drained through durable clear records')
      const again = await run({ args: liveArgs(), canned: oneTaskCanned({ 'read-ledger': { text: [text, ...writes].join('\n') }, 'bd-ready': { ids: [] }, 'close-epics': { rootClosed: true, closedThisRun: [] } }) })
      assertNoThrow(again)
      check(!again.counts['resume-check:bd-101'] && !again.counts['close-only:bd-101'] && !again.counts['impl:bd-101'], 'second restart does not replay cleared recovery')
    }
    for (const observation of [{ landed: false, closed: ['bd-101', 'bd-112', 'bd-109'], open: [] }, { landed: true, closed: [], open: [], error: 'tracker lookup denied' }, { landed: false, closed: [], open: [], error: 'Git lookup denied' }, { landed: true, closed: ['bd-101'], open: [] }, { landed: true, open: [] }, null]) {
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'read-ledger': { text }, 'resume-check:bd-101': observation, 'reconcile-buckets': { closed: ['bd-101'] } }) })
      assertNoThrow(out)
      check(!out.counts['impl:bd-101'] && !out.counts['close-only:bd-101'] && !out.result?.completed.includes('bd-101'), 'mismatch or unavailable observation holds affected work even when tracker claims closed')
      check(out.counts['resume-check:bd-101'] === 1 && out.result?.stopReason === 'recovery-held', 'recovery observation is bounded to one attempt with explicit held stop')
      check(out.result?.recovery?.obligations.some(r => r.kind === 'pending-closure' && JSON.stringify(r.data.extra) === '{"retained":true}'), 'unresolved recovery preserves additive record data')
      check(out.logs.some(l => /recovery.*held|held.*recovery/.test(l)), 'Git/tracker discrepancy or unavailable status remains explicit')
      if (observation?.error === 'Git lookup denied') {
        const writes = out.trace.flatMap(t => extractLedgerLines(t.prompt))
        const released = await run({ args: liveArgs(), canned: oneTaskCanned({
          'read-ledger': { text: [text, ...writes].join('\n') }, 'bd-ready': { ids: [] }, 'close-epics': { rootClosed: true, closedThisRun: [] },
          'resume-check:bd-101': { landed: true, closed: ['bd-101', 'bd-112', 'bd-109'], open: [] },
        }) })
        assertNoThrow(released)
        check(released.result?.completed.includes('bd-101') && !released.result?.recovery?.obligations.some(r => r.id === 'resume:bd-101' || r.kind === 'pending-closure'), 'later verified restart clears only its own reconciliation hold and pending closure')
      }
    }
    const extended = { ...pending, compatibility: { extension: 'kept' } }
    const unconfirmed = await run({ args: liveArgs(), canned: oneTaskCanned({
      'read-ledger': { text: 'Recovery: ' + JSON.stringify(extended) },
      'resume-check:bd-101': { landed: true, closed: [], open: ['bd-101', 'bd-112', 'bd-109'] },
      'close-only:bd-101': { status: 'BLOCKED', finding: 'tracker close failed' },
    }) })
    assertNoThrow(unconfirmed)
    const retained = unconfirmed.result?.recovery?.obligations.find(r => r.kind === 'pending-closure')
    check(JSON.stringify(retained?.data) === JSON.stringify(extended.data) && JSON.stringify(retained?.compatibility) === JSON.stringify(extended.compatibility) && extended.evidence.every(e => retained?.evidence.includes(e)), 'failed closure update retains additive record/data fields and original evidence')
    const failedAppend = await run({ args: liveArgs(), canned: oneTaskCanned({
      'read-ledger': { text }, 'bd-ready': { ids: [] }, 'close-epics': { rootClosed: true, closedThisRun: [] },
      'resume-check:bd-101': { landed: true, closed: ['bd-101', 'bd-112', 'bd-109'], open: [] },
      'ledger-append:recovery:pending-closure:bd-101': null, 'ledger-append:recovery:pending-closure:bd-101:retry': null,
    }) })
    assertNoThrow(failedAppend)
    check(failedAppend.result?.stopReason === 'recovery-held' && failedAppend.result?.recovery?.obligations.some(r => r.kind === 'pending-closure' && r.id === 'bd-101'), 'unconfirmed recovery clear append remains unresolved after writer drain')
    for (const appendResult of [null, { appended: false }]) {
      const partial = await run({ args: liveArgs(), canned: oneTaskCanned({
        'read-ledger': { text: 'Recovery: ' + JSON.stringify(extended) },
        'bd-ready': { ids: [] }, 'close-epics': { rootClosed: true, closedThisRun: [] },
        'resume-check:bd-101': { landed: true, closed: ['bd-101'], open: ['bd-112', 'bd-109'] },
        'close-only:bd-101': { status: 'CLOSED' },
        'ledger:bd-101': appendResult, 'ledger:bd-101:retry': appendResult,
      }) })
      assertNoThrow(partial)
      check(partial.counts['close-only:bd-101'] === 1 && partial.counts['close-check:bd-101'] === 1, 'partial recovery confirms tracker closure before attempting its durable clear')
      check(partial.counts['ledger:bd-101'] === 1 && (partial.counts['ledger:bd-101:retry'] ?? 0) === (appendResult === null ? 1 : 0), 'partial recovery uses the bounded task ledger append path')
      check(partial.result?.stopReason === 'recovery-held' && !partial.result?.completed.includes('bd-101'), 'failed partial-close append holds recovery instead of reporting completed')
      check(JSON.stringify(partial.result?.recovery?.obligations.find(r => r.kind === 'pending-closure')) === JSON.stringify(extended), 'failed partial-close append retains the exact original obligation')
      const durable = partial.trace.filter(t => !t.label.startsWith('ledger:bd-101')).flatMap(t => extractLedgerLines(t.prompt))
      const restarted = await run({ args: liveArgs(), canned: oneTaskCanned({
        'read-ledger': { text: ['Recovery: ' + JSON.stringify(extended), ...durable].join('\n') },
        'bd-ready': { ids: [] }, 'close-epics': { rootClosed: true, closedThisRun: [] },
        'resume-check:bd-101': { landed: true, closed: ['bd-101', 'bd-112', 'bd-109'], open: [] },
      }) })
      assertNoThrow(restarted)
      check(restarted.counts['resume-check:bd-101'] === 1 && !restarted.counts['close-only:bd-101'] && !restarted.counts['impl:bd-101'] && !restarted.counts['review:bd-101'] && !restarted.counts['merge:bd-101'], 'restart after failed partial-close append observes facts without repeating closure or implementation')
      check(restarted.result?.completed.includes('bd-101') && !restarted.result?.recovery?.obligations.some(r => r.kind === 'pending-closure'), 'restart settles partial closure after its durable clear is confirmed')
    }
  }

  scenario('recovery resume: durable scoped holds preserve unrelated eligibility and diagnostic deferrals')
  {
    for (const kind of ['hold', 'deferred']) {
      const scoped = { version: 1, id: 'bd-101', kind, operation: 'record', reason: 'required evidence unavailable', evidence: ['source.md'], data: { taskId: 'bd-101' } }
      const identity = { failure: 'old failure', command: 'npm test', configuration: 'target=staging' }
      const baseline = { sourceTree: SHA('a'), command: identity.command, configuration: identity.configuration, outcome: 'pass', location: 'evidence/old-baseline.log', kind: 'live' }
      const observed = { ...baseline, sourceTree: SHA('b'), outcome: 'fail', location: 'evidence/old-failure.log' }
      const diagnostic = { ...scoped, id: 'run-failure:old', kind: 'deferred', evidence: [baseline.location, observed.location], data: { owner: 'caller', runFailure: { ...identity, history: [
        { task: 'bd-102', dispatch: 'review:bd-102', claim: { ...identity, runBaseline: 0, observed: 1, introducedBy: 'bd-old' }, evidence: [baseline, observed] },
      ] } } }
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({
        'read-ledger': { text: [scoped, diagnostic].map(r => 'Recovery: ' + JSON.stringify(r)).join('\n') },
        'bd-ready': [{ ids: ['bd-101', 'bd-102'] }, { ids: [] }],
        'plan': { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: ['a'] }, { n: 2, id: 'bd-102', files: ['b'] }] },
        'impl:bd-102': { status: 'IMPLEMENTED', base: SHA('a'), head: SHA('c'), files: ['b'] }, 'review:bd-102': { status: 'CLEAN' },
        'merge:bd-102': { merged: true, mergeExit: 0, mergeHead: true, head: SHA('b'), mergeBase: SHA('a'), rebaseConflictFiles: 0 },
      }) })
      assertNoThrow(out)
      check(!out.counts['impl:bd-101'] && out.counts['impl:bd-102'] === 1 && out.result?.completed.includes('bd-102'), kind + ' holds only affected work while unrelated work proceeds')
      check(out.result?.recovery?.obligations.some(r => JSON.stringify(r) === JSON.stringify(diagnostic)), 'runFailure diagnostics survive without becoming generic repair work')
      const failure = out.result?.runFailures?.find(r => r.id === diagnostic.id)
      check(failure?.owner === 'bd-old' && failure?.classification === 'run-introduced' && failure?.state === 'open' && failure?.gaps.length === 0, 'unscoped diagnostic retains its open introducing owner alongside unrelated admission')
      check(failure?.comparisons.length === 1 && JSON.stringify(failure.comparisons[0].runBaseline) === JSON.stringify(baseline) && JSON.stringify(failure.comparisons[0].observed) === JSON.stringify(observed), 'resumed diagnostic exposes the original source-bound baseline and failing observation')
      check(out.result?.stopReason === 'recovery-held', 'persisted obligation prevents a clean resumed finish')
    }
    const lane = { version: 1, id: 'merge-lane', kind: 'hold', operation: 'record', reason: 'dirty integration', evidence: ['merge:bd-101'], data: { taskId: 'bd-101' } }
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'read-ledger': { text: 'Recovery: ' + JSON.stringify(lane) } }) })
    assertNoThrow(out)
    check(!out.counts['impl:bd-101'] && out.result?.stopReason === 'recovery-held', 'persisted merge lane hold gates resumed admission until evidence clears it')
  }

  scenario('resume: pending landing closure runs independently of empty ready and closed root')
  {
    for (const rootClosed of [false, true]) {
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({
        'read-ledger': { text: `Task 1 (bd-101): landed, commits ${SHA('a')}..${SHA('b')}, review bd-112, blocker bd-109` },
        'bd-ready': { ids: [], reviews: [] },
        'close-epics': { rootClosed, closedThisRun: [] },
        'close-only:bd-101': { id: 'bd-101', status: 'CLOSED' },
      }) })
      assertNoThrow(out)
      check(out.counts['close-only:bd-101'] === 1 && out.result?.completed.includes('bd-101'), 'pending closure recovered despite ' + (rootClosed ? 'closed root' : 'empty ready'))
      check(out.counts.sweep === 1 && !out.counts['impl:bd-101'] && !out.counts['merge:bd-101'], 'verified landing reviewed without repeated work')
    }
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({
      'read-ledger': { text: `Task 1 (bd-101): landed, commits ${SHA('a')}..${SHA('b')}\nTask 1 (bd-101): complete (already merged into integration before this re-entry)` },
      'close-only:bd-101': { id: 'bd-101', status: 'CLOSED' },
    }) })
    assertNoThrow(out)
    check(promptOf(out.trace, 'close-only:bd-101')?.includes(SHA('b')), 'range-less later completion preserves previous verified tip candidate')
  }

  scenario('resume: real ledger digest retains landed tip and required closure IDs after branch cleanup')
  {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'closure-digest-'))
    const file = path.join(dir, 'progress.md')
    try {
      writeFileSync(file, `Task 1 (bd-101): landed (commits ${SHA('a')}..${SHA('b')}, review bd-112, blocker bd-109, tracker closure unconfirmed)\n`)
      const digest = execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), file], { encoding: 'utf8' })
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({
        'read-ledger': { text: digest },
        'close-only:bd-101': { id: 'bd-101', status: 'CLOSED' },
      }) })
      assertNoThrow(out)
      check(!out.counts['impl:bd-101'] && !out.counts['merge:bd-101'] && out.result?.completed.includes('bd-101'), 'real digest resumes closure only, no implementation or merge')
      check(promptOf(out.trace, 'close-only:bd-101')?.includes(SHA('b')), 'deleted branch is replaced by the persisted landed tip for verification')
      check(['bd-112','bd-109'].every(id => promptOf(out.trace, 'close-check:bd-101')?.includes(id)), 'review and blocker closure requirements survive resume')
      for (const newer of ['pending retry — RESOLVE', 'BLOCKED — new attempt failed', 'cancelled (parent bd-102 did not merge)']) {
        writeFileSync(file, `Task 1 (bd-101): complete (commits ${SHA('a')}..${SHA('b')}, review clean)\nTask 1 (bd-101): ${newer}\n`)
        const text = execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), file], { encoding: 'utf8' })
        const fresh = await run({ args: liveArgs(), canned: oneTaskCanned({ 'read-ledger': { text } }) })
        assertNoThrow(fresh)
        check(fresh.counts['impl:bd-101'] === 1 && !fresh.counts['close-only:bd-101'], 'last state wins over historical landing: ' + newer)
      }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }

  scenario('split closure: a closed task with an open review bead remains unconfirmed')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({
      'read-ledger': { text: `# SDD ledger — plan: ${EPIC}-plan.md\nTask 1 (bd-101): complete (commits aaaaaaa..bbbbbbb, review clean)` },
      'bd-ready': [{ ids: [], reviews: [{ id: 'bd-112', task: 'bd-101' }] }, { ids: [] }],
      'close-only:bd-101': { id: 'bd-101', status: 'CLOSED' },
      'close-check:bd-101': { closed: ['bd-101'] },
    }) })
    assertNoThrow(out)
    check(!out.result?.completed.includes('bd-101') && out.result?.closureUnconfirmed.includes('bd-101'), 'open review bead prevents completed despite close agent success')
    check(promptOf(out.trace, 'close-check:bd-101')?.includes('bd-112') && !out.counts['impl:bd-101'] && !out.counts['merge:bd-101'], 'review closure is checked without repeating landed work')
  }

  scenario('closure recovery: auth refusal keeps durable landing and review/blocker pointers')
  {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'closure-auth-'))
    const file = path.join(dir, 'progress.md')
    try {
      const first = await run({ args: liveArgs(), canned: oneTaskCanned({
        'read-ledger': { text: `Task 1 (bd-101): landed, commits ${SHA('a')}..${SHA('b')}, review bd-112, blocker bd-109` },
        'bd-ready': { ids: [] },
        'close-only:bd-101': { id: 'bd-101', status: 'BLOCKED_AUTH', finding: 'bd close bd-109 refused' },
      }) })
      assertNoThrow(first)
      writeFileSync(file, taskLedgerLines(first.trace, 'bd-101').join('\n') + '\n')
      const text = execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), file], { encoding: 'utf8' })
      const second = await run({ args: liveArgs(), canned: oneTaskCanned({
        'read-ledger': { text }, 'bd-ready': { ids: [] },
        'close-only:bd-101': { id: 'bd-101', status: 'CLOSED' },
      }) })
      assertNoThrow(second)
      check(second.counts['close-only:bd-101'] === 1 && !second.counts['impl:bd-101'] && !second.counts['merge:bd-101'], 'auth refusal resumes closure only from real digest even with empty ready')
      check(['bd-112', 'bd-109'].every(id => promptOf(second.trace, 'close-check:bd-101')?.includes(id)) && promptOf(second.trace, 'close-only:bd-101')?.includes(SHA('b')), 'tip and both closure IDs survive refused recovery')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
  scenario('landed findings survive unconfirmed closure and reach final review')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({
      'review:bd-101': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'Important finding: required behavior absent', minors: ['[naming] deferred detail'] },
      'fix:bd-101': { id: 'bd-101', status: 'FIXED', head: SHA('f'), declined: 'plan-mandated: behavior explicitly required' },
      'close-check:bd-101': { closed: [] },
      'close-only:bd-101': { id: 'bd-101', status: 'CLOSED' },
    }) })
    assertNoThrow(out)
    const lines = taskLedgerLines(out.trace, 'bd-101').join('\n')
    check(lines.includes('minor (deferred): [naming] deferred detail'), 'confirmed merged code retains deferred minor despite closure failure')
    check(lines.includes('plan-mandated: behavior explicitly required') && lines.includes('Important finding: required behavior absent'), 'declined reason and finding remain in the ledger for the final human decision')
    check(!out.result?.completed.includes('bd-101') && out.counts['final-review'] === 1, 'finding persistence never fabricates tracker completion')
    const dir = mkdtempSync(path.join(os.tmpdir(), 'closure-findings-'))
    const file = path.join(dir, 'progress.md')
    try {
      writeFileSync(file, lines + '\n')
      const digest = execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), file], { encoding: 'utf8' })
      const recovered = await run({ args: liveArgs(), canned: oneTaskCanned({ 'read-ledger': { text: digest }, 'bd-ready': { ids: [] }, 'close-only:bd-101': { id: 'bd-101', status: 'CLOSED' } }) })
      assertNoThrow(recovered)
      check(recovered.result?.parked.includes('bd-101') && recovered.result?.completed.includes('bd-101'), 'successful closure restores parked modifier from durable landing')
      writeFileSync(file, lines + '\n' + taskLedgerLines(recovered.trace, 'bd-101').join('\n') + '\n')
      const finalDigest = execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), file], { encoding: 'utf8' })
      const later = await run({ args: liveArgs(), canned: oneTaskCanned({ 'read-ledger': { text: finalDigest }, 'bd-ready': { ids: [] } }) })
      assertNoThrow(later)
      check(later.result?.parked.includes('bd-101'), 'parked modifier survives a later range-less completion record')
    } finally { rmSync(dir, { recursive: true, force: true }) }

  }

  scenario('historical parked completion: ready task closes without losing the parked modifier')
  {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'closure-historical-parked-'))
    const file = path.join(dir, 'progress.md')
    try {
      const history = `Task 1 (bd-101): complete (commits ${SHA('a')}..${SHA('b')}, fix pass, 1 parked — reason: plan-mandated — finding: dup)\n`
      writeFileSync(file, history)
      const digest = execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), file], { encoding: 'utf8' })
      const recovered = await run({ args: liveArgs(), canned: oneTaskCanned({
        'read-ledger': { text: digest },
        'close-only:bd-101': { id: 'bd-101', status: 'CLOSED' },
      }) })
      assertNoThrow(recovered)
      check(recovered.counts['close-only:bd-101'] === 1 && !recovered.counts['impl:bd-101'] && !recovered.counts['merge:bd-101'], 'ready historical completion takes closure-only recovery')
      check(recovered.result?.completed.includes('bd-101') && recovered.result?.parked.includes('bd-101'), 'successful closure restores historical parked completion')
      const completion = taskLedgerLine(recovered.trace, 'bd-101', /: complete/)
      check(completion?.includes('1 parked'), 're-entry completion persists the historical parked modifier', completion)
      writeFileSync(file, history + taskLedgerLines(recovered.trace, 'bd-101').join('\n') + '\n')
      const finalDigest = execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), file], { encoding: 'utf8' })
      const later = await run({ args: liveArgs(), canned: oneTaskCanned({ 'read-ledger': { text: finalDigest }, 'bd-ready': { ids: [] } }) })
      assertNoThrow(later)
      check(later.result?.completed.includes('bd-101') && later.result?.parked.includes('bd-101'), 'real digest of re-entry completion preserves parked on the next invocation')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }

  scenario('merge closure: partial failure is repaired and independently confirmed without another merge')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({
      'close-check:bd-101': [{ closed: [] }, { closed: ['bd-101'] }],
      'close-only:bd-101': { id: 'bd-101', status: 'CLOSED' },
    }) })
    assertNoThrow(out)
    check(out.counts['close-only:bd-101'] === 1 && out.counts['close-check:bd-101'] === 2, 'open closure gets one repair and a second observation')
    check(out.counts['merge:bd-101'] === 1 && out.result?.completed.includes('bd-101'), 'repair closes without remerging')
  }
  scenario('merge closure: closure refusal is preserved and cleanup cannot erase merge proof')
  {
    const canned = oneTaskCanned({
      'close-check:bd-101': [{ closed: [] }, { closed: [] }],
      'close-only:bd-101': { id: 'bd-101', status: 'BLOCKED_AUTH', finding: 'bd close bd-101 was refused' },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(!out.result?.completed.includes('bd-101') && out.result?.authRefused.length === 1, 'closure refusal remains an auth refusal, not triage or success')
    check(!out.counts['triage:bd-101'] && out.counts['merge:bd-101'] === 1, 'refused closure never goes through triage or a second merge')
    check(promptOf(out.trace, 'close-only:bd-101')?.includes(SHA('b')), 'closure checks the landed tip even if cleanup removed the task branch')
  }

  scenario('merge closure: null observations never settle and are bounded')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({
      'close-check:bd-101': null,
      'close-only:bd-101': { id: 'bd-101', status: 'CLOSED' }, // its own status query confirmed closed; independent observations still die
    }) })
    assertNoThrow(out)
    check(!out.result?.completed.includes('bd-101'), 'unknown closure is not completion')
    check(out.counts['close-check:bd-101'] === 6 && out.counts['bd-ready'] === 3 && out.counts['close-only:bd-101'] === 2, 'three bounded rounds, two independent observations each, one recovery per later round')
    const repair = promptOf(out.trace, 'close-only:bd-101') ?? ''
    check(/STATUS CHECK FIRST, before anything else:[\s\S]*bd show <id> --json[\s\S]*If any lookup fails[\s\S]*do not close beads, stop processes or clean up/.test(repair) && repair.indexOf('STATUS CHECK') < repair.indexOf('bd close bd-101'), 'recovery requires its own status evidence before writes and preserves unknown state')
    const firstRepair = out.trace.findIndex(t => t.label === 'close-only:bd-101')
    check(out.trace.slice(0, firstRepair).filter(t => t.label === 'close-check:bd-101').length === 2, 'initial null observations trigger no speculative close in that attempt')
    check(out.counts['merge:bd-101'] === 1, 'landed work never remerged')
    check(out.counts.sweep === 1 && out.counts['final-review'] === 1 && out.result?.stopReason === 'closure-unconfirmed', 'confirmed merged code still gets Finish sweep and review; closure remains degraded')
  }
  scenario('resume: ready completed IDs go directly to closure without implementation')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({
      'read-ledger': { text: `# SDD ledger — plan: ${EPIC}-plan.md\nTask 1 (bd-101): complete (commits aaaaaaa..bbbbbbb, review clean)` },
      'close-check:bd-101': [{ closed: [] }, { closed: ['bd-101'] }],
      'close-only:bd-101': { id: 'bd-101', status: 'CLOSED' },
    }) })
    assertNoThrow(out)
    check(out.counts['close-only:bd-101'] === 1 && !out.counts['impl:bd-101'] && !out.counts['merge:bd-101'], 'resume repairs closure without implementing or merging')
  }

  scenario('stall guard: historical completion with unavailable closure is removed and bounded')
  {
    const canned = oneTaskCanned({
      'read-ledger': { text: `# SDD ledger — plan: ${EPIC}-plan.md\nTask 1 (bd-101): complete (commits aaaaaaa..bbbbbbb, review clean)` },
      'bd-ready': { ids: ['bd-101'] },
      'close-only:bd-101': null,
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    // Its only work dispatch (close-only) dies every round, so the no-progress guard reads an outage.
    check(out.result?.stalled === false && out.result?.stopReason === 'closure-unconfirmed', 'no-progress guard fires (as an outage) while degraded closure takes return-reason precedence', JSON.stringify({ stalled: out.result?.stalled, stopReason: out.result?.stopReason }))
    check(out.counts['bd-ready'] <= 4, `null closure retries stop within four ready observations (got ${out.counts['bd-ready']})`)
    check(JSON.stringify(out.result?.completed) === '[]', 'open historical completion is not left in completed')
    check(out.logs.some(l => l.startsWith('dispatch unavailable')), 'the outage stop is logged')
    assertBucketsDisjoint(out.result)
  }

  scenario('resume: parked and pending-retry lines reconstruct; fix-pass and minor lines do not')
  {
    const canned = oneTaskCanned({
      'read-ledger': { text: [
        `# SDD ledger — plan: ${EPIC}-plan.md`,
        'Task 1 (bd-101): complete (commits aaaaaaa..bbbbbbb, fix pass, 1 parked — reason: plan-mandated — finding: dup)',
        'Task 2 (bd-102): pending retry — RESOLVE: name the constant',
        'Task 3 (bd-103): fix pass FIXED (null check; commits ccccccc..ddddddd)',
        'Task 3 (bd-103): minor (deferred): naming',
        'Task 4 (bd-104): BLOCKED — needs a decision',
      ].join('\n') },
      'bd-ready': { ids: [] },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    const r = out.result
    check(JSON.stringify(r?.completed) === '["bd-101"]' && JSON.stringify(r?.parked) === '["bd-101"]', 'parked completion resumes into completed + parked', JSON.stringify(r))
    check(JSON.stringify(r?.pendingRetry) === '["bd-102"]', 'pending retry resumes into pendingRetry')
    check(!JSON.stringify(r).includes('bd-103') && r?.escalated.length === 0, 'fix-pass/minor lines and a historical BLOCKED gate nothing', JSON.stringify(r))
    check(out.logs.some(l => l.includes('1 previously-BLOCKED id(s)')), 'historical BLOCKED counted in the resume log')
    assertBucketsDisjoint(r)
  }

  // ===== 4. parallelism scenarios =====
  const tick = v => async () => { await new Promise(r => setImmediate(r)); return v }

  function manyTaskCanned(ids, overrides = {}) {
    const c = {
      'read-ledger': { text: '# ledger-status: missing' },
      'ledger-append:launch': { appended: true },
      'ledger-append:detector': { appended: true },
      'edge-audit:1': { openLeaves: 0, depth: 1, changes: [], summary: 'stub audit' },
      'edge-audit:2': { openLeaves: 0, depth: 1, changes: [], summary: 'stub audit' },
      'edge-audit:3': { openLeaves: 0, depth: 1, changes: [], summary: 'stub audit' },
      'ledger-append:edge-audit:1': { appended: true },
      'ledger-append:edge-audit:2': { appended: true },
      'ledger-append:edge-audit:3': { appended: true },
      'close-epics': { rootClosed: false, closedThisRun: [] },
      'bd-ready': [{ ids: [...ids] }, { ids: [] }],
      'bd-ready-topup': { ids: [] },
      'bd-ready-recheck': { ids: [] },
      'plan': { planPath: PLANPATH, mapping: ids.map((id, i) => ({ n: i + 1, id, files: [`src/f${i}.js`] })) },
      'final-review': 'fine',
    }
    for (const id of ids) {
      // implementers and merges yield a tick so genuine concurrency (and a broken single-flight
      // queue) is OBSERVABLE as overlapping in-flight dispatches
      c[`impl:${id}`] = tick({ id, status: 'IMPLEMENTED', base: SHA('a'), files: [] })
      c[`review:${id}`] = { id, status: 'CLEAN' }
      c[`merge:${id}`] = tick({ id, merged: true, mergeExit: 0, mergeHead: true, head: SHA('b'), mergeBase: SHA('a') })
    }
    return { ...c, ...overrides }
  }

  scenario('no round barrier: 12 siblings merge while the 13th still implements (live-incident shape)')
  {
    const ids = Array.from({ length: 13 }, (_, i) => `bd-${101 + i}`)
    const siblings = ids.slice(0, 12)
    const canned = manyTaskCanned(ids, {
      'impl:bd-113': async ctx => { await Promise.all(siblings.map(s => ctx.waitFor(`ledger:${s}`))); return { id: 'bd-113', status: 'IMPLEMENTED', base: SHA('a'), files: [] } },
    })
    const out = await run({ args: liveArgs({ config: cfg({ concurrency: 14 }) }), canned })
    assertNoThrow(out)
    check(out.result?.completed.length === 13, `all 13 completed (got ${out.result?.completed.length})`)
    check(out.maxOpen.merge === 1, `exactly one merge in flight, ever (maxOpen.merge = ${out.maxOpen.merge})`)
    check((out.maxOpen.impl ?? 0) >= 2, `implementers genuinely concurrent (maxOpen.impl = ${out.maxOpen.impl})`)
    check(ids.every(id => out.counts[`merge:${id}`] === 1), 'every task merged exactly once')
    check(out.logs.some(l => /parallelism: 13 ready · topped-up 0 · cap 14 · peak in-flight/.test(l)), 'detector line reports ready/topped-up/cap/peak')
    assertBucketsDisjoint(out.result)
  }

  scenario('sliding window: a straggler does not block later dispatch (no chunk barrier)')
  {
    const ids = ['bd-101', 'bd-102', 'bd-103']
    const canned = manyTaskCanned(ids, { 'impl:bd-101': async ctx => { await ctx.waitFor('ledger:bd-103'); return { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), files: [] } } })
    const out = await run({ args: liveArgs({ config: cfg({ concurrency: 2 }) }), canned })
    assertNoThrow(out)
    check(out.result?.completed.length === 3, `all 3 completed (got ${out.result?.completed.length})`)
    check(out.logs.some(l => /peak in-flight 2/.test(l)), 'peak in-flight equals the cap')
    check(out.maxOpen.merge === 1, 'single-flight merge invariant held')
    assertBucketsDisjoint(out.result)
  }

  scenario('hot-file cap: same-file task waits for the file to drain, disjoint task overtakes')
  {
    const ids = ['bd-101', 'bd-102', 'bd-103']
    const canned = manyTaskCanned(ids, {
      'plan': { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: ['src/a.js'] }, { n: 2, id: 'bd-102', files: ['src/b.js'] }, { n: 3, id: 'bd-103', files: ['src/a.js'] }] },
      'impl:bd-101': async ctx => { await ctx.waitFor('ledger:bd-102'); return { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), files: [] } },
    })
    const out = await run({ args: liveArgs({ config: cfg({ hotFileCap: 1 }) }), canned })
    assertNoThrow(out)
    const idx = label => out.trace.findIndex(t => t.label === label)
    check(idx('impl:bd-103') > idx('review:bd-101'), 'same-file task waited for the hot file to drain')
    check(idx('impl:bd-102') < idx('review:bd-101'), 'disjoint-file task overtook the hot-file wait')
    check(out.logs.some(l => l.includes('hot-file deferrals: src/a.js')), 'detector names the hot file')
    check(out.result?.completed.length === 3, 'all 3 still completed')
    assertBucketsDisjoint(out.result)
  }

  scenario('hot-file cap: a file that holds back two tasks while a slot is free gets its cap raised by one for the round')
  {
    const ids = ['bd-101', 'bd-102', 'bd-103']
    const canned = manyTaskCanned(ids, {
      'plan': { planPath: PLANPATH, mapping: ids.map((id, i) => ({ n: i + 1, id, files: ['src/a.js'] })) },
      // bd-101 finishes only once a second same-file task is implementing: without the raise this deadlocks
      'impl:bd-101': async ctx => { await ctx.waitFor('impl:bd-103'); return { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), files: [] } },
    })
    const out = await run({ args: liveArgs({ config: cfg({ hotFileCap: 1 }) }), canned })
    assertNoThrow(out)
    const idx = label => out.trace.findIndex(t => t.label === label)
    check(idx('impl:bd-103') < idx('review:bd-101'), 'the third same-file task dispatched beside the first once the cap was raised')
    check(idx('impl:bd-102') > idx('review:bd-101'), 'the raise is one step: the second deferred task still waits for the file')
    check((out.result?.slowness ?? []).some(x => x.includes('src/a.js held back two tasks while a slot was free — its hot-file cap is raised to 2')), 'the raise is a slowness item', JSON.stringify(out.result?.slowness))
    check(out.logs.some(l => /parallelism: .*hot-file cap raised: src\/a\.js/.test(l)), 'the detector names the raised file')
    check(out.result?.completed.length === 3, 'all 3 completed')
    assertBucketsDisjoint(out.result)
  }

  scenario('detector: merge-queue peak, idle slots and rows waiting on deps are on the persisted line; a deep merge backlog is a slowness item')
  {
    const ids = ['bd-101', 'bd-102', 'bd-103']
    // all three implement at once; the first merge returns only once the third is queued
    const canned = manyTaskCanned(ids, { 'merge:bd-101': async ctx => { await ctx.waitFor('review:bd-103'); await new Promise(r => setTimeout(r, 5)); return { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, head: SHA('b'), mergeBase: SHA('a'), rebaseConflictFiles: 0 } } })
    const out = await run({ args: liveArgs({ config: cfg({ concurrency: 8 }) }), canned })
    assertNoThrow(out)
    const det = extractLedgerLine(promptOf(out.trace, 'ledger-append:detector'))
    check(!!det && /merge queue peak 3/.test(det) && /idle slots 5/.test(det), 'the Detector: line carries the merge-queue peak and the idle slots', det)
    check((out.result?.slowness ?? []).some(x => x.includes('merge queue peaked at 3')), 'a merge-queue peak of 3 is a slowness item', JSON.stringify(out.result?.slowness))
    assertBucketsDisjoint(out.result)
  }

  scenario('unplanned-id filing and triage run beside the implementers — no barrier, never on the merge queue')
  {
    const canned = oneTaskCanned({
      'bd-ready': [{ ids: ['bd-101', 'bd-105'] }, { ids: [] }],
      // a filing barrier before dispatch would deadlock here: the filing waits for the implementer
      'unplanned-blocker:bd-105': async ctx => { await ctx.waitFor('impl:bd-101'); return { id: 'bd-105', status: 'BLOCKED', blockerBead: 'bd-110' } },
      'triage:bd-105': async ctx => { await ctx.waitFor('impl:bd-101'); return { decision: 'ESCALATE', detail: 'needs a human' } },
      'notify:bd-105': { sent: true },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(JSON.stringify(out.result?.completed) === '["bd-101"]' && JSON.stringify(out.result?.escalated) === '["bd-105"]', 'mapped task completed; unmapped id escalated beside it', JSON.stringify(out.result))
    assertBucketsDisjoint(out.result)
  }

  scenario('blocker triage runs off the merge queue: a merge in flight never holds a triage, and a failed merge releases the queue first')
  {
    const twoTasks = {
      'bd-ready': [{ ids: ['bd-101', 'bd-102'] }, { ids: [] }],
      'plan': { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: ['src/a.js'] }, { n: 2, id: 'bd-102', files: ['src/b.js'] }] },
      'review:bd-102': { id: 'bd-102', status: 'CLEAN' },
    }
    // bd-101's merge completes only after bd-102's triage started, and bd-102 blocks only once that
    // merge is in flight: a triage queued behind the merge would deadlock
    let out = await run({ args: liveArgs(), canned: oneTaskCanned({ ...twoTasks,
      'impl:bd-102': async ctx => { await ctx.waitFor('merge:bd-101'); return { id: 'bd-102', status: 'BLOCKED', files: ['src/b.js'], blockerBead: 'bd-109' } },
      'merge:bd-101': async ctx => { await ctx.waitFor('triage:bd-102'); return { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, head: SHA('b'), mergeBase: SHA('a') } },
      'triage:bd-102': { decision: 'ESCALATE', detail: 'needs a human' },
      'notify:bd-102': { sent: true },
    }) })
    assertNoThrow(out)
    check(JSON.stringify(out.result?.completed) === '["bd-101"]' && JSON.stringify(out.result?.escalated) === '["bd-102"]', 'merge and triage overlapped; both settled', JSON.stringify(out.result))
    // bd-101's merge fails; its triage completes only after bd-102's merge started: a triage still
    // holding the queue would deadlock
    out = await run({ args: liveArgs(), canned: oneTaskCanned({ ...twoTasks,
      'impl:bd-102': async ctx => { await ctx.waitFor('triage:bd-101'); return { id: 'bd-102', status: 'IMPLEMENTED', base: SHA('a'), files: ['src/b.js'] } },
      'merge:bd-101': { id: 'bd-101', merged: false, blockerBead: 'bd-108', rebaseConflictFiles: 2 },
      'triage:bd-101': async ctx => { await ctx.waitFor('merge:bd-102'); return { decision: 'ESCALATE', detail: 'conflict' } },
      'notify:bd-101': { sent: true },
      'merge:bd-102': { id: 'bd-102', merged: true, mergeExit: 0, mergeHead: true, head: SHA('e'), mergeBase: SHA('d') },
    }) })
    assertNoThrow(out)
    check(JSON.stringify(out.result?.completed) === '["bd-102"]' && JSON.stringify(out.result?.escalated) === '["bd-101"]', 'the next merge ran while the failed merge was in triage', JSON.stringify(out.result))
    check(out.maxOpen.merge === 1, 'single-flight held')
    const lines = taskLedgerLines(out.trace, 'bd-101')
    check(lines.length === 2 && /^Merge: bd-101 — .* → blocker$/.test(lines[0]) && /\(bd-101\): BLOCKED — conflict$/.test(lines[1]), "bd-101's failed Merge: line precedes its BLOCKED line, in one flush", JSON.stringify(lines))
    assertBucketsDisjoint(out.result)
  }

  scenario('a blocker burst stays inside the concurrency cap: triage holds the blocked task\'s slot')
  {
    const ids = ['bd-101', 'bd-102', 'bd-103', 'bd-104']
    // implementers and triages share one in-flight counter: both are agents a slot must cover
    let inFlight = 0, peak = 0
    const counted = v => async () => { inFlight++; peak = Math.max(peak, inFlight); await new Promise(r => setImmediate(r)); inFlight--; return v }
    const over = {}
    for (const id of ids) {
      over[`impl:${id}`] = counted({ id, status: 'BLOCKED', files: [], blockerBead: `bead-${id}` })
      over[`triage:${id}`] = counted({ decision: 'ESCALATE', detail: 'x' })
      over[`notify:${id}`] = { sent: true }
    }
    const out = await run({ args: liveArgs({ config: cfg({ concurrency: 2 }) }), canned: manyTaskCanned(ids, over) })
    assertNoThrow(out)
    check(peak <= 2 && (out.maxOpen.triage ?? 0) >= 1, `implementers plus triages never exceed the cap of 2 (peak ${peak})`)
    check(out.result?.escalated.length === 4, 'all four escalated')
  }

  scenario('merge agent writes its own success ledger lines; the coordinator writes only what it must')
  {
    let out = await run({ args: liveArgs(), canned: oneTaskCanned({
      'review:bd-101': { id: 'bd-101', status: 'CLEAN', minors: ['tiny nit'] },
      'merge:bd-101': { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, head: SHA('b'), mergeBase: SHA('a'), rebaseConflictFiles: 0, ledgerAppended: true },
    }) })
    assertNoThrow(out)
    const merge = promptOf(out.trace, 'merge:bd-101') ?? ''
    const tmpl = extractLedgerLines(merge)
    check(JSON.stringify(tmpl) === JSON.stringify(['Merge: bd-101 — rebase <REBASE> · seam-review none · check none', 'Task 1 (bd-101): complete (commits <RANGE>, review clean)']), 'merge prompt hands the agent the Merge: and completion line templates', JSON.stringify(tmpl))
    check(/LEDGER, last, only after the merge is committed/.test(merge) && merge.includes(`${PLANDIR.replace(IW + '/', '')}/progress.md`) && /report ledgerAppended true/.test(merge) && /Merge-cleanup: bd-101/.test(merge), 'the LEDGER step names the ledger path, the cleanup line and the report field', merge)
    const lines = taskLedgerLines(out.trace, 'bd-101')
    check(JSON.stringify(lines) === JSON.stringify(['Task 1 (bd-101): minor (deferred): tiny nit']), 'the coordinator flushes only the minor; no duplicate Merge: or completion line', JSON.stringify(lines))
    check(JSON.stringify(out.result?.completed) === '["bd-101"]', 'merged')

    out = await run({ args: liveArgs({ config: cfg({ mergeCheck: 'cargo check' }) }), canned: oneTaskCanned({
      'review:bd-101': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'dup constant (plan-mandated)' },
      'fix:bd-101': { id: 'bd-101', status: 'FIXED', head: SHA('f'), declined: 'the brief requires it' },
      'merge:bd-101': { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, check: 'pass', head: SHA('b'), mergeBase: SHA('a'), rebaseConflictFiles: 0, ledgerAppended: true },
    }) })
    assertNoThrow(out)
    const ptmpl = extractLedgerLines(promptOf(out.trace, 'merge:bd-101'))
    check(JSON.stringify(ptmpl) === JSON.stringify(['Merge: bd-101 — rebase <REBASE> · seam-review none · check pass']), 'parked task: the agent gets only the Merge: template (check pass with a declared check); the completion line carries fixer free text', JSON.stringify(ptmpl))
    check(/1 parked — reason: the brief requires it — finding: dup constant/.test(taskLedgerLine(out.trace, 'bd-101', /: complete/) ?? ''), 'the coordinator writes the parked completion line')

    out = await run({ args: liveArgs(), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: false, head: SHA('b'), mergeBase: SHA('a'), ledgerAppended: true },
      'missing-blocker:bd-101': { id: 'bd-101', status: 'BLOCKED', blockerBead: 'bd-190' },
      'triage:bd-101': { decision: 'ESCALATE', detail: 'no merge' },
      'notify:bd-101': { sent: true },
    }) })
    assertNoThrow(out)
    check(out.logs.some(l => l.startsWith('ledger: the merge agent for bd-101 appended success lines for a merge the coordinator rejected')), 'a rejected merge whose agent claimed the ledger write is logged')
    check(/\(bd-101\): BLOCKED — /.test(taskLedgerLines(out.trace, 'bd-101').at(-1) ?? ''), 'the BLOCKED line follows and supersedes on resume')
  }

  scenario('effort: mechanical dispatches run low, planner/triage/final review high, implementer/reviewer/merge inherit; config.efforts overrides')
  {
    const canned = oneTaskCanned({
      'bd-ready': [{ ids: ['bd-101', 'bd-104'] }, { ids: [] }],
      'plan': { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: ['src/a.js'] }, { n: 4, id: 'bd-104', files: ['src/c.js'] }] },
      'impl:bd-104': { id: 'bd-104', status: 'BLOCKED', files: ['src/c.js'], blockerBead: 'bd-109' },
      'triage:bd-104': { decision: 'ESCALATE', detail: 'x' },
      'notify:bd-104': { sent: true },
    })
    let out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    const opt = (o, l) => o.trace.find(t => t.label === l)?.opts ?? {}
    for (const l of ['read-ledger', 'bd-ready', 'ledger:bd-101', 'sweep', 'read-ledger:finish']) check(opt(out, l).effort === 'low' && opt(out, l).model === 'sonnet', `${l}: sonnet at low effort`, JSON.stringify(opt(out, l)))
    for (const l of ['plan', 'triage:bd-104', 'final-review']) check(opt(out, l).effort === 'high', `${l}: high effort`, JSON.stringify(opt(out, l)))
    for (const l of ['impl:bd-101', 'review:bd-101', 'merge:bd-101']) check(!('effort' in opt(out, l)), `${l}: inherits the session effort`, JSON.stringify(opt(out, l)))
    out = await run({ args: liveArgs({ config: cfg({ efforts: { mechanical: 'medium', implementer: 'high' } }) }), canned })
    assertNoThrow(out)
    check(opt(out, 'bd-ready').effort === 'medium' && opt(out, 'impl:bd-101').effort === 'high' && opt(out, 'plan').effort === 'high', 'config.efforts overrides per role; unset roles keep their default', JSON.stringify([opt(out, 'bd-ready'), opt(out, 'impl:bd-101')]))
    out = await run({ args: liveArgs({ config: { concurrency: 4 } }), canned })
    assertNoThrow(out)
    check(opt(out, 'plan').model === 'opus' && opt(out, 'impl:bd-101').model === 'sonnet' && opt(out, 'bd-ready').model === 'sonnet' && opt(out, 'final-review').model === 'opus', 'a live run with no config.models uses the tiering table, not a crash', JSON.stringify([opt(out, 'plan'), opt(out, 'impl:bd-101')]))
    out = await run({ args: liveArgs({ config: cfg({ models: { implementer: 'opus' } }) }), canned })
    check(opt(out, 'impl:bd-101').model === 'opus' && opt(out, 'review:bd-101').model === 'sonnet', 'a partial config.models overrides only the roles it names')
    const dry = await run({ args: extractJsonBlocks()[0] })
    check(dry.trace.every(t => t.opts.model === 'haiku' && !('effort' in t.opts)), 'dryRun stubs: haiku, no effort override')
  }

  scenario('runtime slots: the cap leaves two runtime slots free; unset slots are logged')
  {
    const ids = Array.from({ length: 8 }, (_, i) => `bd-1${String(i + 1).padStart(2, '0')}`)
    let out = await run({ args: liveArgs({ config: cfg({ concurrency: 16, runtimeSlots: 6 }) }), canned: manyTaskCanned(ids) })
    assertNoThrow(out)
    check(out.logs.some(l => l.startsWith('concurrency cap 16 lowered to 4: 6 runtime slots')), 'cap lowered to runtimeSlots - 2, logged')
    check((out.maxOpen.impl ?? 0) <= 4 && out.logs.some(l => /^parallelism: .* · cap 4 · peak in-flight 4 .*· runtime slots 6/.test(l)), 'never more than 4 chains in flight; the detector reports the slots', out.logs.find(l => l.startsWith('parallelism:')))
    check(out.result?.completed.length === 8, 'all 8 complete')
    out = await run({ args: liveArgs({ config: cfg({ concurrency: 3, runtimeSlots: 14 }) }), canned: manyTaskCanned(ids) })
    check(!out.logs.some(l => l.startsWith('concurrency cap')) && out.logs.some(l => / · cap 3 · /.test(l)), 'a cap already under the slots is kept as configured')
    out = await run({ args: liveArgs(), canned: manyTaskCanned(ids) })
    check(out.logs.some(l => l.startsWith('config.runtimeSlots not set')), 'unset runtimeSlots is logged')
  }

  scenario('dryRun: an unregistered ledger flush key is FATAL at the next drain, never silently lost')
  {
    const args = JSON.parse(JSON.stringify(extractJsonBlocks()[0]))
    delete args.prompts.stubs['ledger:bd-101']
    const out = await run({ args })
    check(!!out.error && String(out.error).includes('no stub for key ledger:bd-101'), 'the queued append\'s throw surfaces', String(out.error))
  }

  // ===== 5. mid-round top-up =====
  scenario('top-up: a bead unblocked by a merge dispatches in the SAME round')
  {
    const canned = manyTaskCanned(['bd-101', 'bd-102'], { 'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }], 'bd-ready-topup': { ids: ['bd-101', 'bd-102'] } })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(JSON.stringify([...(out.result?.completed ?? [])].sort()) === '["bd-101","bd-102"]', 'both completed', JSON.stringify(out.result))
    check(out.counts['bd-ready'] === 2, `bd-102 did NOT wait for a new round (got ${out.counts['bd-ready']} round queries)`)
    const idx = label => out.trace.findIndex(t => t.label === label)
    check(idx('impl:bd-102') > idx('merge:bd-101'), 'topped-up bead dispatched after the unblocking merge')
    check(out.counts['impl:bd-102'] === 1 && out.counts['impl:bd-101'] === 1, 'no double dispatch despite the top-up re-listing both ids')
    check(out.logs.some(l => l.includes('topped-up 1')), 'detector reports the topped-up count')
    const S = `bash ${SKILLS}/super-code/scripts`
    const close = promptOf(out.trace, 'close-epics')
    check(close?.includes(`${S}/close-in-tree-epics bd-100`) && close?.includes('JQ_UNAVAILABLE:') && !/IN-TREE|--dry-run/.test(close ?? ''), 'close-epics prompt echoes close-in-tree-epics by absolute path; the fixpoint and tree filter live in the script', close)
    const topup = promptOf(out.trace, 'bd-ready-topup') ?? ''
    const ci = topup.indexOf(`${S}/close-in-tree-epics bd-100`), ri = topup.indexOf(`${S}/ready-in-tree bd-100`)
    check(ci !== -1 && ri > ci && topup.includes('JQ_UNAVAILABLE:'), 'top-up prompt runs close-in-tree-epics, then ready-in-tree, with the no-jq fallback line', topup)
    assertBucketsDisjoint(out.result)
  }

  scenario('top-up: null query skips opportunistically, next round recovers')
  {
    const canned = manyTaskCanned(['bd-101', 'bd-102'], { 'bd-ready': [{ ids: ['bd-101'] }, { ids: ['bd-102'] }, { ids: [] }], 'bd-ready-topup': null })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(JSON.stringify([...(out.result?.completed ?? [])].sort()) === '["bd-101","bd-102"]', 'both complete across rounds')
    check(out.result?.stopReason === 'ready-drained' && out.logs.some(l => l.includes('skipping this top-up')), 'null top-up logged as opportunistic, never a stopReason')
    assertBucketsDisjoint(out.result)
  }

  scenario('script failure on the top-up: skipped like a null top-up, placeholder ids never dispatched')
  {
    const canned = manyTaskCanned(['bd-101', 'bd-102'], { 'bd-ready': [{ ids: ['bd-101'] }, { ids: ['bd-102'] }, { ids: [] }], 'bd-ready-topup': { ids: ['bd-102'], scriptError: 'close-in-tree-epics exited 1; stderr: Error: failed to open database' } })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(out.counts['bd-ready'] === 3 && out.logs.some(l => l.includes('skipping this top-up')), 'bd-102 waits for the next round query; the top-up is skipped', JSON.stringify(out.counts))
    check(out.result?.completed.length === 2, 'both still complete')
  }

  scenario('top-up: an unmapped id is skipped (waits for the next planner pass)')
  {
    const out = await run({ args: liveArgs(), canned: manyTaskCanned(['bd-101'], { 'bd-ready-topup': { ids: ['bd-999'] } }) })
    assertNoThrow(out)
    check(!out.trace.some(t => t.label === 'impl:bd-999') && JSON.stringify(out.result?.completed) === '["bd-101"]', 'unmapped id never dispatched; round completes normally')
    assertBucketsDisjoint(out.result)
  }

  scenario('top-up: recursion — a topped-up bead\'s merge tops up the next, bounded by the mapping')
  {
    const canned = manyTaskCanned(['bd-101', 'bd-102', 'bd-103'], {
      'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }],
      'bd-ready-topup': [{ ids: ['bd-102'] }, { ids: ['bd-103'] }, { ids: ['bd-101', 'bd-102', 'bd-103'] }],
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(out.result?.completed.length === 3 && out.counts['bd-ready'] === 2, 'entire chain drained in one round')
    const idx = label => out.trace.findIndex(t => t.label === label)
    check(idx('impl:bd-102') > idx('merge:bd-101') && idx('impl:bd-103') > idx('merge:bd-102'), 'each link dispatched after its unblocking merge')
    check(out.logs.some(l => l.includes('topped-up 2')) && out.maxOpen.merge === 1, 'detector counts both; single-flight held')
    assertBucketsDisjoint(out.result)
  }

  scenario('top-up: query budget exhausts, degrades to round-boundary refill losing no work')
  {
    const canned = manyTaskCanned(['bd-101', 'bd-102', 'bd-103'], {
      'bd-ready': [{ ids: ['bd-101'] }, { ids: ['bd-103'] }, { ids: [] }],
      'bd-ready-topup': [{ ids: ['bd-102'] }, { ids: ['bd-103'] }],
    })
    const out = await run({ args: liveArgs({ config: cfg({ topUpQueryCap: 1 }) }), canned })
    assertNoThrow(out)
    check(out.result?.completed.length === 3, 'all three completed despite the exhausted budget')
    check(out.counts['bd-ready-topup'] === 2 && out.counts['bd-ready'] === 3, 'one query per round under the per-round cap; bd-103 arrived via the next round')
    check(out.logs.some(l => l.includes('top-up query budget exhausted (1)')) && out.logs.some(l => l.includes('top-up queries 1/1')), 'exhaustion logged; detector reports usage')
    assertBucketsDisjoint(out.result)
  }

  scenario('top-up at scale: 40-bead unblock-two graph drains in ONE round (simulation shape)')
  {
    const ids = Array.from({ length: 40 }, (_, i) => `bd-${101 + i}`)
    const readyNow = counts => ids.filter((id, k) => k === 0 || counts[`merge:${ids[Math.floor((k - 1) / 2)]}`])
    const canned = manyTaskCanned(ids, { 'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }], 'bd-ready-topup': ctx => ({ ids: readyNow(ctx.counts) }) })
    const out = await run({ args: liveArgs({ config: cfg({ concurrency: 14 }) }), canned, timeoutMs: 30000 })
    assertNoThrow(out)
    check(out.result?.completed.length === 40 && out.counts['bd-ready'] === 2, 'all 40 completed in one working round')
    check(out.maxOpen.merge === 1 && ids.every(id => (out.counts[`impl:${id}`] ?? 0) === 1), 'single-flight held; no double dispatch')
    check(out.logs.some(l => l.includes('topped-up 39')), 'detector counts the 39 topped-up beads')
    assertBucketsDisjoint(out.result)
  }

  // ===== 6. round-head parallelism =====
  scenario('planner skip: a refill round with fully-mapped ids dispatches no planner')
  {
    const out = await run({ args: liveArgs(), canned: manyTaskCanned(['bd-101', 'bd-102'], { 'bd-ready': [{ ids: ['bd-101'] }, { ids: ['bd-102'] }, { ids: [] }] }) })
    assertNoThrow(out)
    check(out.counts['plan'] === 1 && out.logs.some(l => l.includes('already mapped — skipping the planner dispatch')), 'planner dispatched once; skip logged')
    check(out.result?.completed.length === 2, 'both rounds complete their work')
    assertBucketsDisjoint(out.result)
  }

  scenario('Close∥Ready: in-tree closures trigger the ready re-check, epic-dependent task joins the round')
  {
    const canned = manyTaskCanned(['bd-101', 'bd-102'], {
      'close-epics': [{ rootClosed: false, closedThisRun: ['bd-090'] }, { rootClosed: false, closedThisRun: [] }],
      'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }],
      'bd-ready-recheck': { ids: ['bd-101', 'bd-102'] },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(out.counts['bd-ready-recheck'] === 1 && out.result?.completed.length === 2 && out.counts['bd-ready'] === 2, 're-check fired once; the epic-dependent task completed in round 1')
    assertBucketsDisjoint(out.result)
  }

  scenario('Close∥Ready: null re-check keeps the original ready result (opportunistic)')
  {
    const canned = manyTaskCanned(['bd-101'], { 'close-epics': [{ rootClosed: false, closedThisRun: ['bd-090'] }, { rootClosed: false, closedThisRun: [] }], 'bd-ready-recheck': null })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(JSON.stringify(out.result?.completed) === '["bd-101"]' && out.logs.some(l => l.includes('keeping the original ready result')) && out.result?.stopReason === 'ready-drained', 'round proceeds; null re-check logged; never a stopReason')
    assertBucketsDisjoint(out.result)
  }

  scenario('RESOLVE retry: clarified task completes in the SAME round')
  {
    const canned = manyTaskCanned(['bd-101'], {
      'impl:bd-101': [{ id: 'bd-101', status: 'BLOCKED', files: [], blockerBead: 'bd-109' }, tick({ id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), files: [] })],
      'triage:bd-101': { decision: 'RESOLVE', detail: 'use the existing constant' },
      'clarify:bd-101': { recorded: true },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(JSON.stringify(out.result?.completed) === '["bd-101"]' && out.result?.pendingRetry.length === 0 && out.counts['bd-ready'] === 2, 'completed within the round; pendingRetry cleared')
    check(out.counts['impl:bd-101'] === 2 && out.counts['triage:bd-101'] === 1, 'retry re-implemented once (setup included); allowance spent once')
    check(promptOf(out.trace, 'impl:bd-101')?.includes('[TASK_ID] = bd-101') && /bd comments \[TASK_ID\]/.test(implementerTemplate), 'the implementer reads recorded clarifications (template) for this task id (dispatch)')
    assertBucketsDisjoint(out.result)
  }

  scenario('RESOLVE retry: still-blocked retry bounces to ESCALATE within the round (one-retry bound intact)')
  {
    const canned = manyTaskCanned(['bd-101'], {
      'impl:bd-101': { id: 'bd-101', status: 'BLOCKED', files: [], blockerBead: 'bd-109' },
      'triage:bd-101': { decision: 'RESOLVE', detail: 'try the constant' },
      'clarify:bd-101': { recorded: true },
      'notify:bd-101': { sent: true },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(JSON.stringify(out.result?.escalated) === '["bd-101"]' && out.result?.pendingRetry.length === 0, 'second RESOLVE bounced to quarantine')
    check(out.counts['impl:bd-101'] === 2 && out.counts['bd-ready'] === 2, 'exactly one retry, all within one working round')
    assertBucketsDisjoint(out.result)
  }

  // ===== 7. failure visibility =====
  scenario('dryRun: an unregistered top-up stub key is FATAL (config errors loud where they are cheap)')
  {
    // the parked fixture's mapping carries no deps rows, so its merge falls back to the bd top-up
    const args = JSON.parse(JSON.stringify(parkedArgs))
    delete args.prompts.stubs['bd-ready-topup']
    const out = await run({ args })
    check(!!out.error && String(out.error).includes('no stub for key bd-ready-topup'), 'run fails naming the missing key', String(out.error).slice(0, 200))
  }

  scenario('live run: a failing top-up is swallowed AND logged with the exception, round completes')
  {
    const canned = oneTaskCanned()
    delete canned['bd-ready-topup']
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(JSON.stringify(out.result?.completed) === '["bd-101"]', 'the round completed its real work')
    check(out.logs.some(l => l.includes('top-up failed and was swallowed') && l.includes('bd-ready-topup')), 'the swallowed failure is logged with its cause')
    assertBucketsDisjoint(out.result)
  }

  scenario('chain rejection is logged with the exception, never vanished')
  {
    const canned = manyTaskCanned(['bd-101', 'bd-102'], {})
    delete canned['impl:bd-102']
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    const rejLog = out.logs.find(l => l.includes('chain for bd-102 REJECTED'))
    check(JSON.stringify(out.result?.completed) === '["bd-101"]' && !!rejLog && rejLog.includes('no canned answer for label impl:bd-102'), 'sibling completed; dead chain logged with the actual exception', rejLog)
    assertBucketsDisjoint(out.result)
  }

  // ===== 8. review package, minors, permissions, detector, edge audit =====
  scenario('empty review package: INVALID is re-dispatched once, never recorded clean, never fixed')
  {
    const canned = oneTaskCanned({
      'review:bd-101': { id: 'bd-101', status: 'INVALID', finding: 'pwd=/integration; EMPTY RANGE' },
      'review:bd-101:retry': { id: 'bd-101', status: 'CLEAN' },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(out.counts['review:bd-101'] === 1 && out.counts['review:bd-101:retry'] === 1, 'exactly one fresh re-dispatch of the review')
    check(!out.trace.some(t => t.label.startsWith('fix:bd-101')), 'INVALID never reaches the fix pass')
    check(JSON.stringify(out.result?.completed) === '["bd-101"]' && out.logs.some(l => l.includes('INVALID') && l.includes('never recorded as clean')), 'merged on the valid retry; invalid package logged')
    check(/INVALID/.test(reviewerTemplate) && /`cd \[WORKTREE\]` first/.test(reviewerTemplate), 'reviewer template pins the working directory and the empty-package rule')
    assertBucketsDisjoint(out.result)
  }

  scenario('empty review package twice: a review-pipeline precondition — human action, no triage, never merged')
  {
    const inv = { id: 'bd-101', status: 'INVALID', finding: 'EMPTY RANGE' }
    const canned = oneTaskCanned({ 'review:bd-101': inv, 'review:bd-101:retry': inv })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(!out.trace.some(t => ['merge:bd-101', 'fix:bd-101', 'missing-blocker:bd-101', 'triage:bd-101'].includes(t.label)) && JSON.stringify(out.result?.escalated) === '["bd-101"]', 'never fixed, merged, filed or triaged; quarantined this run')
    check((out.result?.humanActions ?? []).some(a => /review did not happen twice/.test(a) && a.includes('EMPTY RANGE')), 'the diagnosed cause is a human action', JSON.stringify(out.result?.humanActions))
    check(/BLOCKED-PRECONDITION — review did not happen twice/.test(taskLedgerLine(out.trace, 'bd-101', /BLOCKED-PRECONDITION/) ?? ''), 'the ledger records BLOCKED-PRECONDITION')
    assertBucketsDisjoint(out.result)
  }

  scenario('recurring deferred minors: one signature across 3 tasks writes ONE cluster line')
  {
    const ids = ['bd-101', 'bd-102', 'bd-103']
    const canned = manyTaskCanned(ids, {
      'review:bd-101': { id: 'bd-101', status: 'CLEAN', minors: ['review-package resolved HEAD in /wt/integration (104 bytes)'] },
      'review:bd-102': { id: 'bd-102', status: 'CLEAN', minors: ['review-package resolved HEAD in /wt/integration (104 bytes)', 'unrelated nit'] },
      'review:bd-103': { id: 'bd-103', status: 'CLEAN', minors: ['Review-package resolved HEAD in /wt/integration (105 bytes)'] },
      'ledger-recurring:1': { appended: true },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(out.counts['ledger-recurring:1'] === 1 && !out.counts['ledger-recurring:2'], 'exactly one cluster line, reported once')
    check(ids.every(id => out.counts[`ledger:${id}`] === 1) && taskLedgerLines(out.trace, 'bd-102').filter(l => /minor \(deferred\)/.test(l)).length === 2, 'one ledger flush per task, one ledger line per minor')
    check(promptOf(out.trace, 'ledger-recurring:1')?.includes('Recurring minor: ×3 across 3 task(s)'), 'cluster line carries count and task spread')
    check(out.logs.some(l => l.startsWith('RECURRING MINOR ×3')), 'cluster is logged loudly')
    check(/triage those first/.test(promptOf(out.trace, 'final-review') ?? ''), 'final reviewer is told to triage clusters first')
    assertBucketsDisjoint(out.result)
  }

  scenario('process aliases: exact tags group live and after digest/resume without changing findings or outcomes')
  {
    const sets = [
      ['cleanup-inspection', 'cleanup-inspection-denied', 'process-inspection-refused'],
      ['missing-evidence', 'evidence-missing', 'test-evidence-missing'],
    ]
    const ids = ['bd-101', 'bd-102', 'bd-103']
    for (const [canonical, first, second] of sets) {
      const detail = canonical === 'cleanup-inspection' ? 'query denied for PID' : 'test command evidence absent in report'
      const findings = [`[${first}] report A: ${detail} 101`, `[${second}] report B: ${detail} 202`, `[${canonical}] report C: ${detail} 303`]
      const canned = manyTaskCanned(ids, { 'ledger-recurring:1': { appended: true } })
      ids.forEach((id, i) => { canned[`review:${id}`] = { id, status: 'CLEAN', minors: [findings[i]] } })
      const live = await run({ args: liveArgs(), canned })
      assertNoThrow(live)
      check(live.counts['ledger-recurring:1'] === 1 && !live.counts['ledger-recurring:2'], `${canonical}: live aliases share exactly one count`)
      check(ids.every((id, i) => taskLedgerLines(live.trace, id).some(line => line.includes(findings[i]))), `${canonical}: each original finding and task survives`)
      check(JSON.stringify([...live.result.completed].sort()) === JSON.stringify(ids) && !live.trace.some(t => /^(fix|triage):/.test(t.label)), `${canonical}: threshold creates no fix scope or severity change`)
      check(!live.logs.some(line => /fix the shared cause once|usually the pipeline reporting its own defect/.test(line)), `${canonical}: counts do not assert shared defect identity`)
      const dir = mkdtempSync(path.join(os.tmpdir(), 'process-aliases-'))
      try {
        const file = path.join(dir, 'progress.md')
        const raw = `# ledger\nTask 7 (bd-107): minor (deferred): [${first.toUpperCase()}] source report-A.md:12\nTask 8 (bd-108): minor (deferred): [${second}] source report-B.md:22\n`
        writeFileSync(file, raw)
        const digest = execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), file], { encoding: 'utf8' })
        check(digest.includes(`[${first.toUpperCase()}]`) && digest.includes('[source-line: 2]') && digest.includes('[source-line: 3]'), `${canonical}: digest retains raw labels and source line provenance`, digest)
        const resumed = await run({ args: liveArgs(), canned: oneTaskCanned({
          'read-ledger': { text: digest },
          'review:bd-101': { id: 'bd-101', status: 'CLEAN', minors: [findings[2]] },
          'ledger-recurring:1': { appended: true },
        }) })
        assertNoThrow(resumed)
        const grouped = promptOf(resumed.trace, 'ledger-recurring:1') ?? ''
        check(grouped.includes('×3 across 3 task(s)') && grouped.includes(`[process-class: ${canonical}]`) && grouped.includes('bd-107') && grouped.includes('bd-108'), `${canonical}: digest/resume reconstructs canonical count and task provenance`, grouped)
        check(readFileSync(file, 'utf8') === raw, `${canonical}: compact reconstruction never rewrites original evidence`)
      } finally { rmSync(dir, { recursive: true, force: true }) }
    }
  }

  scenario('recurrence identity: unknown tags and distinct product/test details stay separate through digest/resume')
  {
    const cases = [
      ['[test-failure] expected 101 in src/a.test.js', '[test-failure] expected 102 in src/b.test.js', '[test-failure] expected 103 in src/c.test.js'],
      ['[unknown-tag] product bug 101 in src/a.js', '[unknown-tag] product bug 102 in src/b.js', '[unknown-tag] product bug 103 in src/c.js'],
      ['product bug 101 in src/a.js', 'product bug 102 in src/b.js', 'product bug 103 in src/c.js'],
      ['[cleanup-denied] termination denied', '[cleanup-inspection-denied] inspection denied', '[cleanup-survived] server still alive'],
      ['[evidence-missing] command absent', '[live-measurement-failed] live query failed', '[test-assertion-failure] expected 2 retries'],
    ]
    const ids = ['bd-101', 'bd-102', 'bd-103']
    for (const findings of cases) {
      const canned = manyTaskCanned(ids, { 'ledger-recurring:1': { appended: true } })
      ids.forEach((id, i) => { canned[`review:${id}`] = { id, status: 'CLEAN', minors: [findings[i]] } })
      const live = await run({ args: liveArgs(), canned })
      assertNoThrow(live)
      check(!live.counts['ledger-recurring:1'], `distinct live details never pool: ${findings[0]}`)
      const dir = mkdtempSync(path.join(os.tmpdir(), 'recurrence-identity-'))
      try {
        const file = path.join(dir, 'progress.md')
        writeFileSync(file, findings.slice(0, 2).map((f, i) => `Task ${i + 7} (bd-10${i + 7}): minor (deferred): ${f}`).join('\n') + '\n')
        const digest = execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), file], { encoding: 'utf8' })
        const resumed = await run({ args: liveArgs(), canned: oneTaskCanned({
          'read-ledger': { text: digest },
          'review:bd-101': { id: 'bd-101', status: 'CLEAN', minors: [findings[2]] },
          'ledger-recurring:1': { appended: true },
        }) })
        assertNoThrow(resumed)
        check(!resumed.counts['ledger-recurring:1'], `distinct details remain distinct after resume: ${findings[0]}`, digest)
      } finally { rmSync(dir, { recursive: true, force: true }) }
    }
  }

  scenario('blocker process tags: digest and live triage use the same aliases without changing disposition')
  {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'blocker-aliases-'))
    try {
      const file = path.join(dir, 'progress.md')
      writeFileSync(file, [
        '# history',
        'Task 7 (bd-107): BLOCKED [cause: cleanup-inspection-denied] — report-A.md:12',
        'Task 8 (bd-108): BLOCKED [cause: process-inspection-refused] — report-B.md:22',
      ].join('\n') + '\n')
      const digest = execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), file], { encoding: 'utf8' })
      const resumed = await run({ args: liveArgs(), canned: oneTaskCanned({
        'read-ledger': { text: digest },
        'impl:bd-101': { id: 'bd-101', status: 'BLOCKED', blockerBead: 'bd-901' },
        'triage:bd-101': { decision: 'ESCALATE', cause: 'cleanup-inspection', detail: 'inspection denied; needs human decision' },
        'notify:bd-101': { sent: true },
        'ledger-recurring:1': { appended: true },
      }) })
      assertNoThrow(resumed)
      const grouped = promptOf(resumed.trace, 'ledger-recurring:1') ?? ''
      check(grouped.includes('Recurring blocker: ×3 across 3 task(s)') && grouped.includes('[process-class: cleanup-inspection]'), 'raw causes and live triage reconstruct one process class', grouped)
      check(digest.includes('[cause: cleanup-inspection-denied] [source-line: 2]') && digest.includes('[cause: process-inspection-refused] [source-line: 3]'), 'raw blocker tags, tasks and original line pointers survive', digest)
      check(JSON.stringify(resumed.result.escalated) === '["bd-101"]' && !resumed.trace.some(t => /^(fix|merge):/.test(t.label)) && !resumed.result.slowness.some(s => /fix the shared cause once/.test(s)), 'grouping neither overrides triage nor creates shared fix scope')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }

  scenario('recurrence transport: exact Unicode identities survive raw and elided append retries')
  {
    for (const finding of ['[unknown-tag] missing café evidence ⚠️ at src/é.js:12', 'missing café evidence ⚠️ at src/é.js:12']) {
      const ids = ['bd-107', 'bd-108']
      const canned = manyTaskCanned(ids)
      ids.forEach(id => {
        canned[`review:${id}`] = { id, status: 'CLEAN', minors: [finding] }
        canned[`ledger:${id}`] = null
        canned[`ledger:${id}:retry`] = { appended: true }
      })
      const prior = await run({ args: liveArgs(), canned })
      assertNoThrow(prior)
      for (const retry of [false, true]) {
        const raw = ids.flatMap(id => taskLedgerLines(prior.trace, id, { retry })).filter(l => /minor \(deferred\):/.test(l)).join('\n') + '\n'
        const dir = mkdtempSync(path.join(os.tmpdir(), 'recurrence-bytes-'))
        try {
          const file = path.join(dir, 'progress.md')
          writeFileSync(file, raw)
          const digest = execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), file], { encoding: 'utf8' })
          const resumed = await run({ args: liveArgs(), canned: oneTaskCanned({
            'read-ledger': { text: digest },
            'review:bd-101': { id: 'bd-101', status: 'CLEAN', minors: [finding] },
            'ledger-recurring:1': { appended: true },
          }) })
          assertNoThrow(resumed)
          check(resumed.counts['ledger-recurring:1'] === 1 && !resumed.counts['ledger-recurring:2'], `same exact identity reconstructs after ${retry ? 'elided' : 'raw'} append: ${finding}`, digest)
          check(digest.includes('[source-line: 1]') && digest.includes('[source-line: 2]') && !resumed.result.escalated.length && JSON.stringify(resumed.result.completed) === '["bd-101"]', 'source pointers do not alter Task status or manufacture a defect')
        } finally { rmSync(dir, { recursive: true, force: true }) }
      }
    }
  }

  scenario('permission refusal: BLOCKED_AUTH quarantines with no bead, no triage, run continues')
  {
    const canned = manyTaskCanned(['bd-101', 'bd-102'], { 'impl:bd-101': { id: 'bd-101', status: 'BLOCKED_AUTH', finding: 'git worktree add .worktrees/x' } })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(JSON.stringify(out.result?.escalated) === '["bd-101"]' && JSON.stringify(out.result?.completed) === '["bd-102"]', 'refused task quarantined, sibling completed', JSON.stringify(out.result))
    check(!out.trace.some(t => /^(triage|missing-blocker|notify):/.test(t.label)) && !out.trace.some(t => ['review:bd-101', 'merge:bd-101'].includes(t.label)), 'no bead, triage or notify; never reviewed or merged')
    check(JSON.stringify(out.result?.authRefused) === JSON.stringify([{ id: 'bd-101', refused: 'git worktree add .worktrees/x' }]), 'authRefused returned to the caller')
    check(taskLedgerLine(out.trace, 'bd-101', /BLOCKED-AUTH/)?.includes('(bd-101): BLOCKED-AUTH — permission refused'), 'ledger line starts with BLOCKED')
    check(out.logs.some(l => l.startsWith('AUTH-REFUSED bd-101')), 'logged loudly')
    const impl = promptOf(out.trace, 'impl:bd-101')
    check(!!impl && impl.includes('PERMISSION REFUSALS') && impl.includes('BLOCKED_AUTH') && impl.includes('NARROW COMMANDS:') && impl.includes('pkill') && impl.includes('git update-ref') && impl.includes('never a re-spelling'), 'implementer carries the auth-refusal rule')
    assertBucketsDisjoint(out.result)
  }

  scenario('permission refusal in the fix pass or at the merge takes the same path')
  {
    const fixRefused = oneTaskCanned({
      'review:bd-101': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'f' },
      'fix:bd-101': { id: 'bd-101', status: 'BLOCKED_AUTH', finding: 'git commit' },
    })
    const out1 = await run({ args: liveArgs(), canned: fixRefused })
    assertNoThrow(out1)
    check(JSON.stringify(out1.result?.escalated) === '["bd-101"]' && out1.result?.authRefused.length === 1 && !out1.trace.some(t => t.label.startsWith('triage:')), 'fix-pass refusal quarantined, no triage')
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'merge:bd-101': { id: 'bd-101', merged: false, authRefused: 'git merge --no-ff task-bd-101' } }) })
    assertNoThrow(out)
    check(JSON.stringify(out.result?.escalated) === '["bd-101"]' && out.result?.authRefused.length === 1 && !out.trace.some(t => t.label.startsWith('triage:')), 'merge refusal quarantined + recorded, no triage')
    const merge = promptOf(out.trace, 'merge:bd-101')
    check(!!merge && merge.includes('authRefused') && merge.includes('merge-base SHA of the failed attempt'), 'merge prompt maps refusals to authRefused and stamps blockers with the merge-base', merge?.slice(-400))
    assertBucketsDisjoint(out.result)
    const conflicted = await run({ args: liveArgs(), canned: oneTaskCanned({ 'merge:bd-101': { id: 'bd-101', merged: false, rebaseConflictFiles: 2, authRefused: 'python3 heredoc rewriting conflicted hunks' } }) })
    check(taskLedgerLine(conflicted.trace, 'bd-101', /^Merge: /) === 'Merge: bd-101 — rebase conflict: 2 files · seam-review none · check none → auth-refused', 'a refused merge still writes its Merge: line, conflict count included', JSON.stringify(taskLedgerLine(conflicted.trace, 'bd-101', /^Merge: /)))
  }

  scenario('review base: a branch rebased after setup gets its base recomputed by the reviewer, and the chain adopts it')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({
      'review:bd-101': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'x', base: SHA('9') } }) })
    assertNoThrow(out)
    const rp = promptOf(out.trace, 'review:bd-101') ?? ''
    check(/BASE CHECK[\s\S]*merge-base --is-ancestor[\s\S]*stack: [\s\S]*plus base: the \[BASE\] you used/.test(rp), 'the reviewer checks the carried base is an ancestor and recomputes it when not', rp)
    check(out.logs.some(l => l.includes('not an ancestor') && l.includes(SHA('9'))), 'the substitution is logged')
    check((promptOf(out.trace, 'fix:bd-101') ?? '').includes(`[BASE] = ${SHA('9')}`), 'the fix pass uses the recomputed base')
    const same = await run({ args: liveArgs(), canned: oneTaskCanned({ 'review:bd-101': { id: 'bd-101', status: 'CLEAN', base: SHA('a') } }) })
    check(!same.logs.some(l => l.includes('not an ancestor')), 'an unchanged base logs nothing')
  }

  scenario('added edges: a planner-noticed missing edge holds the dependent until its blocker lands, and is written to bd')
  {
    const out = await run({ args: liveArgs({ config: cfg({ earlyUnblock: false }) }), canned: manyTaskCanned(['bd-101', 'bd-102'], {
      'plan': { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: ['src/a.js'], deps: [] }, { n: 2, id: 'bd-102', files: ['src/b.js'], deps: [] }],
        missingEdges: [{ dependent: 'bd-102', blocker: 'bd-101', reason: 'bd-102 calls the parser bd-101 adds' }] },
      'edge-add:1': { added: true }, 'ledger-append:edge-add:1': { appended: true } }) })
    assertNoThrow(out)
    const at = l => out.trace.findIndex(t => t.label === l)
    check(at('impl:bd-102') > at('merge:bd-101') && at('merge:bd-101') !== -1, 'the dependent starts only after its blocker merged', JSON.stringify(out.trace.map(t => t.label)))
    check(JSON.stringify([...out.result.completed].sort()) === '["bd-101","bd-102"]', 'both land in one run')
    check(out.counts['edge-add:1'] === 1 && /bd dep add bd-102 bd-101/.test(promptOf(out.trace, 'edge-add:1') ?? ''), 'the edge is written to bd once')
    check(extractLedgerLines(promptOf(out.trace, 'ledger-append:edge-add:1')).some(l => l.startsWith('Edge add: bd-102 <- bd-101 (planner)')), 'an Edge add: ledger line records it')
  }

  scenario('added edges: a triage RESOLVE with waitFor parks the task on that bead without spending its one retry')
  {
    const out = await run({ args: liveArgs({ config: cfg({ earlyUnblock: false }) }), canned: manyTaskCanned(['bd-101', 'bd-102'], {
      'bd-ready': [{ ids: ['bd-101', 'bd-102'] }, { ids: ['bd-101'] }, { ids: [] }],
      'plan': { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: ['src/a.js'], deps: [] }, { n: 2, id: 'bd-102', files: ['src/b.js'], deps: [] }] },
      'impl:bd-101': [{ id: 'bd-101', status: 'BLOCKED', blockerBead: 'bd-190', finding: 'needs bd-102 merged first' }, { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), files: [] }],
      'triage:bd-101': { decision: 'RESOLVE', detail: 'wait until bd-102 merges, then re-dispatch', waitFor: 'bd-102' },
      'clarify:bd-101': { recorded: true },
      'edge-add:1': { added: true }, 'ledger-append:edge-add:1': { appended: true } }) })
    assertNoThrow(out)
    check(!(out.result.pendingRetry ?? []).length && JSON.stringify([...out.result.completed].sort()) === '["bd-101","bd-102"]', 'no pending retry spent; both land', JSON.stringify(out.result))
    const at = l => out.trace.map(t => t.label).lastIndexOf(l)
    check(at('impl:bd-101') > out.trace.findIndex(t => t.label === 'merge:bd-102'), 'the re-dispatch comes after the waited-for bead merged')
    check(extractLedgerLines(promptOf(out.trace, 'ledger-append:edge-add:1')).some(l => l.startsWith('Edge add: bd-101 <- bd-102 (triage)')) && !taskLedgerLine(out.trace, 'bd-101', /waiting on/), 'the ledger records the wait as its Edge add line', extractLedgerLine(promptOf(out.trace, 'ledger-append:edge-add:1')))
    check(/waitFor/.test(promptOf(out.trace, 'triage:bd-101') ?? ''), 'the triage prompt offers waitFor')
  }

  // Oversized proposals: the planner reports bd-102 as too large; the coordinator runs split-oversized
  // through a mechanical dispatch before any dispatch of bd-102. The two-task fixture: bd-101 plans
  // normally (surfaceTokens 1200), bd-102 carries the proposal.
  const OVERSIZED = { id: 'bd-102', reason: 'two independent groups', children: [
    { title: 'part a', filesTouched: ['src/b.js'], filesToRead: [], acceptance: '- [ ] x' },
    { title: 'part b', filesTouched: ['src/c.js'], filesToRead: [], acceptance: '- [ ] y' }] }
  const oversizedPlan = (extra = {}) => ({ planPath: PLANPATH,
    mapping: [{ n: 1, id: 'bd-101', files: ['src/a.js'], filesToRead: ['src/z.js'], surfaceTokens: 1200, deps: [] },
              { n: 2, id: 'bd-102', files: ['src/b.js', 'src/c.js'], filesToRead: [], surfaceTokens: 9000, deps: [] }],
    oversized: [OVERSIZED], ...extra })
  const record = (name, out) => console.log(`    [recorded] ${name}: ${Object.values(out.counts).reduce((x, y) => x + y, 0)} agent calls`)
  const allLedger = out => out.trace.filter(t => /^ledger/.test(t.label)).flatMap(t => extractLedgerLines(t.prompt))

  scenario('oversized: a filed split drops the original, writes Surface:/Split: lines, and the refill plans and lands the children')
  {
    const out = await run({ args: liveArgs({ config: cfg({ earlyUnblock: false }) }), canned: manyTaskCanned(['bd-101', 'bd-102', 'bd-201', 'bd-202'], {
      'bd-ready': [{ ids: ['bd-101', 'bd-102'] }, { ids: ['bd-201', 'bd-202'] }, { ids: [] }],
      'plan': [oversizedPlan(), { planPath: PLANPATH, mapping: [
        { n: 1, id: 'bd-101', files: ['src/a.js'], deps: [] }, { n: 2, id: 'bd-102', files: ['src/b.js', 'src/c.js'], deps: [] },
        { n: 3, id: 'bd-201', files: ['src/b.js'], deps: [] }, { n: 4, id: 'bd-202', files: ['src/c.js'], deps: [] }] }],
      'split:bd-102': { exit: 0, lines: ['split: bd-102 -> bd-201,bd-202'] },
      'ledger-append:surface:1': { appended: true }, 'ledger-append:split:bd-102': { appended: true } }) })
    assertNoThrow(out)
    check(!out.counts['impl:bd-102'] && !out.counts['unplanned-blocker:bd-102'], 'the split original is never dispatched nor routed as unplanned', JSON.stringify(out.counts))
    check(JSON.stringify([...out.result.completed].sort()) === '["bd-101","bd-201","bd-202"]', 'the siblings and both children land', JSON.stringify(out.result))
    check(out.counts['plan'] === 2 && out.counts['split:bd-102'] === 1, 'the refill planner maps the children after the split', JSON.stringify(out.counts))
    const sp = promptOf(out.trace, 'split:bd-102') ?? ''
    check(sp.includes(`bash ${SKILLS}/super-code/scripts/split-oversized`) && sp.includes('"filesTouched":["src/b.js","src/c.js"]') && /outcomes, not script failures/.test(sp), 'the split prompt runs the script on the proposal with the original\'s files', sp)
    const w = allLedger(out)
    check(w.includes('Surface: bd-101 1200 tokens') && w.includes('Surface: bd-102 9000 tokens'), 'Surface: lines are written', JSON.stringify(w))
    check(w.includes('Split: bd-102 → bd-201, bd-202'), 'a Split: line records the children', JSON.stringify(w))
    check(out.result.stopReason === 'ready-drained' && out.result.stalled === false, 'a round whose only progress was a split is not a stall', JSON.stringify(out.result))
    record('oversized filed', out)
  }

  scenario('oversized: a refused split writes Split refused: and the bead proceeds unsplit')
  {
    const out = await run({ args: liveArgs({ config: cfg({ earlyUnblock: false }) }), canned: manyTaskCanned(['bd-101', 'bd-102'], {
      'plan': oversizedPlan(),
      'split:bd-102': { exit: 3, lines: ['refused: no child carries checklist item "x"'] },
      'ledger-append:surface:1': { appended: true }, 'ledger-append:split-refused:bd-102': { appended: true } }) })
    assertNoThrow(out)
    check(out.counts['impl:bd-102'] === 1 && JSON.stringify([...out.result.completed].sort()) === '["bd-101","bd-102"]', 'bd-102 implements and lands as planned', JSON.stringify(out.result))
    check(allLedger(out).includes('Split refused: bd-102 — no child carries checklist item "x"'), 'the refusal is on the ledger', JSON.stringify(allLedger(out)))
    check(!allLedger(out).some(l => l.startsWith('Split: ')) && !out.counts['close-split:bd-102'], 'no Split: line, no child close')
    record('oversized refused', out)
  }

  scenario('oversized: a partial split closes the filed children, writes Split partial:, and the bead proceeds unsplit')
  {
    const out = await run({ args: liveArgs({ config: cfg({ earlyUnblock: false }) }), canned: manyTaskCanned(['bd-101', 'bd-102'], {
      'plan': oversizedPlan(),
      'split:bd-102': { exit: 5, lines: ['filing failed: create - boom', 'filed: bd-201'] },
      'close-split:bd-102': { id: 'bd-102', status: 'CLOSED' },
      'ledger-append:surface:1': { appended: true }, 'ledger-append:split-partial:bd-102': { appended: true } }) })
    assertNoThrow(out)
    check(out.counts['impl:bd-102'] === 1 && out.counts['close-split:bd-102'] === 1, 'the children are closed and bd-102 implements', JSON.stringify(out.counts))
    const cp = promptOf(out.trace, 'close-split:bd-102') ?? ''
    check(/bd close <child> --reason "Split partial: bd-102 — filed bd-201"/.test(cp) && cp.includes('bd-201'), 'the close prompt names the filed child and the reason', cp)
    check(allLedger(out).includes('Split partial: bd-102 — filed bd-201'), 'the partial outcome is on the ledger', JSON.stringify(allLedger(out)))
    check(out.trace.findIndex(t => t.label === 'close-split:bd-102') < out.trace.findIndex(t => t.label === 'impl:bd-102'), 'children are closed before the bead dispatches')
    record('oversized partial', out)
  }

  scenario('oversized: a null split dispatch proceeds unsplit with no Split line')
  {
    const out = await run({ args: liveArgs({ config: cfg({ earlyUnblock: false }) }), canned: manyTaskCanned(['bd-101', 'bd-102'], {
      'plan': oversizedPlan(), 'split:bd-102': null, 'ledger-append:surface:1': { appended: true } }) })
    assertNoThrow(out)
    check(out.counts['impl:bd-102'] === 1 && !allLedger(out).some(l => /^Split/.test(l)), 'bd-102 implements; no Split line', JSON.stringify(allLedger(out)))
    record('oversized null', out)
  }

  scenario('oversized: planner-prompt.md defines filesToRead, surfaceTokens, verbatim checklists and oversized as a judgment')
  {
    const pp = readFileSync(path.join(skillDir, 'planner-prompt.md'), 'utf8').replace(/\s+/g, ' ')
    for (const needle of ['filesToRead', 'surfaceTokens', '[task-surface]', 'oversized', 'never a gate', 'carried verbatim, item for item', 'keeps its write-only meaning'])
      check(pp.includes(needle), `planner-prompt.md contains "${needle}"`)
    const plan = promptOf((await run({ args: liveArgs(), canned: oneTaskCanned() })).trace, 'plan') ?? ''
    check(plan.includes(`[task-surface] = \`bash ${SKILLS}/super-code/scripts/task-surface\``) && /oversized for any bead you judge too large[^.]*never a gate/.test(plan), 'the plan prompt passes [task-surface] and asks for filesToRead, surfaceTokens and oversized', plan)
  }

  scenario('oversized: ledger-digest drops Surface: and Split lines')
  {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'surface-digest-'))
    const file = path.join(dir, 'progress.md')
    try {
      writeFileSync(file, ['Surface: bd-101 1200 tokens', 'Split: bd-102 → bd-201, bd-202', 'Split refused: bd-103 — no child carries checklist item "x"',
        'Split partial: bd-104 — filed bd-301', 'Task 1 (bd-101): complete (commits aaa..bbb, review clean)'].join('\n') + '\n')
      const text = execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), file], { encoding: 'utf8' })
      check(!/Surface|Split/.test(text) && /Task 1 \(bd-101\): complete/.test(text) && text.startsWith('# ledger-digest: 1 of 5 lines'), 'only the Task line survives', text)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }

  scenario('timeouts: a killed merge check is no result — the merge re-dispatches once, no fix or blocker; twice leaves it unsettled')
  {
    const CHK = 'cargo check --all-targets'
    const once = await run({ args: liveArgs({ config: cfg({ mergeCheck: CHK }) }), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: false, check: 'aborted', mergeExit: 0, mergeHead: true, checkOutput: 'killed by tool timeout after 120s' },
      'merge:bd-101:check-retry': { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, head: SHA('b'), mergeBase: SHA('a'), check: 'pass' } }) })
    assertNoThrow(once)
    check(JSON.stringify(once.result?.completed) === '["bd-101"]' && !once.trace.some(t => /^(fix:bd-101:check|missing-blocker|triage)/.test(t.label)), 'one abort: merged on the retry, never a fix or blocker', JSON.stringify(once.counts))
    check(/RUN TO COMPLETION[\s\S]*check aborted/.test(promptOf(once.trace, 'merge:bd-101') ?? ''), 'the merge prompt defines the aborted outcome and the run-to-completion rule')
    const twice = await run({ args: liveArgs({ config: cfg({ mergeCheck: CHK }) }), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: false, check: 'aborted', mergeExit: 0, mergeHead: true },
      'merge:bd-101:check-retry': { id: 'bd-101', merged: false, check: 'aborted', mergeExit: 0, mergeHead: true } }) })
    assertNoThrow(twice)
    check(!twice.result?.completed.length && !twice.result?.escalated.length && (twice.result?.slowness ?? []).some(x => x.includes('killed twice')), 'two aborts: unsettled, surfaced as slowness, never quarantined', JSON.stringify(twice.result))
  }

  scenario('sweep line validation: an interim status is no measurement; a non-test PASS line is one')
  {
    const prose = await run({ args: liveArgs(), canned: oneTaskCanned({ 'sweep': { summary: "I'll hold here until the Monitor notifies me" } }) })
    check(prose.result?.sweep?.startsWith('SWEEP UNAVAILABLE — the sweep returned no measurement line'), 'prose becomes SWEEP UNAVAILABLE', prose.result?.sweep)
    const lint = await run({ args: liveArgs(), canned: oneTaskCanned({ 'sweep': { summary: 'abc1234 — PASS — 0 warnings; command: cargo clippy -- -D warnings' } }) })
    check(lint.result?.sweep?.startsWith('abc1234 — PASS'), 'a non-test PASS line is accepted', lint.result?.sweep)
    check(/when the command is not a test runner[\s\S]*PASS\|FAIL/.test(promptOf(lint.trace, 'sweep') ?? '') && /never an interim status/.test(promptOf(lint.trace, 'sweep') ?? ''), 'the sweep prompt gives both forms and forbids interim status')
    const impl = promptOf(lint.trace, 'impl:bd-101') ?? ''
    check(/HOME and every XDG_\*_HOME pointed under/.test(impl) && /.until ! pgrep -f <pattern>. matches its own command line/.test(impl) && /absolute paths or an explicit .cd./.test(impl), 'task prompts carry the HOME/XDG, pgrep and absolute-cd rules')
  }

  scenario('ledger reads: a truncated or headerless echo is an unavailable read; Resume seeds recurrence counts from class tags')
  {
    const trunc = await run({ args: liveArgs(), canned: oneTaskCanned({ 'read-ledger': { text: '# ledger-digest: 5 of 9 lines\nTask 1 (bd-101): complete, review clean' }, 'read-ledger:retry': { text: '' } }) })
    assertNoThrow(trunc)
    check(trunc.logs.some(l => l.includes('truncated (1 of 5 lines)')), 'a truncated echo is caught and logged')
    const seeded = await run({ args: liveArgs(), canned: oneTaskCanned({
      'read-ledger': { text: ['Task 7 (bd-107): minor [suite-not-run]', 'Task 8 (bd-108): minor [suite-not-run]'].join('\n') },
      'review:bd-101': { id: 'bd-101', status: 'CLEAN', minors: ['[suite-not-run] Whole-suite tests not run (deferred)'] },
      'ledger-recurring:1': { appended: true } }) })
    assertNoThrow(seeded)
    check(seeded.logs.some(l => l.startsWith('RECURRING MINOR ×3 across 3 task(s)')), 'two tagged minors from an earlier launch plus one paraphrase in this one report a cluster', JSON.stringify(seeded.logs.filter(l => /RECURRING/.test(l))))
    check(/\[<class>\]|\[class\]/.test(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../skills/super-code/task-reviewer-prompt.md'), 'utf8')), 'the reviewer template asks for a class tag on every minor')
  }

  scenario('issue sweep: human-action note, unverified base, planner cwd, deferred minors, composed review, sweep baseline')
  {
    const ha = await run({ args: liveArgs(), canned: oneTaskCanned({ 'impl:bd-101': { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), files: [], humanAction: 'rm -rf ~/.config/product (refused): remove the probe state by hand' }, 'ledger-append:human-action:1': { appended: true } }) })
    assertNoThrow(ha)
    check(JSON.stringify(ha.result?.completed) === '["bd-101"]' && (ha.result?.humanActions ?? [])[0]?.startsWith('bd-101: rm -rf'), 'a refused cleanup lands the task and returns the human action', JSON.stringify(ha.result?.humanActions))
    check(/only cleanup your deliverable does not need[\s\S]*humanAction/.test(promptOf(ha.trace, 'impl:bd-101') ?? ''), 'the refusal rule offers humanAction for cleanup-only refusals')
    const ub = await run({ args: liveArgs(), canned: oneTaskCanned({ 'impl:bd-101': { id: 'bd-101', status: 'IMPLEMENTED', base: 'aaaa1111 (stack merge)', files: [] }, 'review:bd-101': { id: 'bd-101', status: 'CLEAN', base: SHA('9') } }) })
    check((promptOf(ub.trace, 'review:bd-101') ?? '').includes('[BASE] = UNVERIFIED') && ub.logs.some(l => l.includes('not a commit id')), 'a mangled base reaches the reviewer as UNVERIFIED, to be recomputed')
    check(/plan from there, not from a task worktree/.test(promptOf(ha.trace, 'plan') ?? ''), 'the planner plans from the integration worktree')
    const dm = await run({ args: liveArgs({ config: cfg({ earlyUnblock: false }) }), canned: manyTaskCanned(['bd-101', 'bd-102'], {
      'bd-ready': [{ ids: ['bd-101'] }, { ids: ['bd-102'] }, { ids: [] }],
      'plan': { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: ['src/a.js'] }, { n: 2, id: 'bd-102', files: ['src/a.js'] }] },
      'review:bd-101': { id: 'bd-101', status: 'CLEAN', minors: ['[edge-case] src/a.js:12 tread width ±inf not rejected'] } }) })
    assertNoThrow(dm)
    check(/DEFERRED MINORS[\s\S]*<minor task="bd-101">\[edge-case\] src\/a\.js:12/.test(promptOf(dm.trace, 'impl:bd-102') ?? ''), 'a later task touching the same file is handed the deferred minor')
    const dn = await run({ args: liveArgs({ config: cfg({ earlyUnblock: false }) }), canned: manyTaskCanned(['bd-101', 'bd-10', 'bd-1012'], {
      'bd-ready': [{ ids: ['bd-101'] }, { ids: ['bd-10', 'bd-1012'] }, { ids: [] }],
      'plan': { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: ['src/a.js'] }, { n: 2, id: 'bd-10', files: ['src/b.js'] }, { n: 3, id: 'bd-1012', files: ['src/c.js'] }] },
      'review:bd-101': { id: 'bd-101', status: 'CLEAN', minors: ['[deferred-gap] src/a.js:30 retry cap left for bd-10.'] } }) })
    assertNoThrow(dn)
    const dnPrompt = promptOf(dn.trace, 'impl:bd-10') ?? ''
    check(/DEFERRED TO THIS TASK[\s\S]*<minor task="bd-101">\[deferred-gap\]/.test(dnPrompt) && !dnPrompt.includes('rewrites those same lines'), 'a minor naming a later task\'s bead id reaches that task as an obligation, whatever files it touches')
    check(/You are the implementer/.test(promptOf(dn.trace, 'impl:bd-1012') ?? '') && !promptOf(dn.trace, 'impl:bd-1012').includes('DEFERRED'), 'a bead id is matched whole: bd-10 does not match bd-1012')
    // The interface dependency is discovered after both branches were admitted independently.
    const rows = [{ id: 'bd-101' }, { id: 'bd-102' }]
    const cr = await run({ args: liveArgs({ config: cfg({ earlyUnblock: false }) }), canned: graphCanned(rows, {
      'bd-ready': [{ ids: ['bd-101', 'bd-102'] }, { ids: [] }],
      'plan-rest': async ctx => { await ctx.waitFor('impl:bd-102'); return { planPath: PLANPATH, mapping: [], missingEdges: [{ dependent: 'bd-102', blocker: 'bd-101', reason: 'consumer interface discovered after branching' }] } },
      'edge-add:1': { added: true },
      'merge:bd-101': async ctx => { await ctx.waitFor('edge-add:1'); return { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, head: SHA('b'), mergeBase: SHA('a') } },
      'merge:bd-102': [{ id: 'bd-102', merged: false, seamOverlap: ['consumes bd-101'], head: SHA('d'), mergeBase: SHA('b') }],
      'seam-review:bd-102': { id: 'bd-102', status: 'CLEAN' },
      'merge:bd-102:seam-cleared': { id: 'bd-102', merged: true, mergeExit: 0, mergeHead: true, head: SHA('d'), mergeBase: SHA('b') } }) })
    assertNoThrow(cr)
    check(/consumes bd-101, which merged after it branched/.test(promptOf(cr.trace, 'merge:bd-102') ?? ''), 'a consumer whose producer landed after it branched is sent to the seam review', (promptOf(cr.trace, 'merge:bd-102') ?? '').slice(0, 0))
    check(/A .consumes <id>. entry names a task/.test(promptOf(cr.trace, 'seam-review:bd-102') ?? ''), 'the seam review checks the consumer against the producer interface')
    check(!/its notes on edits outside/.test(promptOf(cr.trace, 'seam-review:bd-102') ?? 'its notes on edits outside'), 'no merge notes, no notes clause in the seam review')
    const lateAt = label => cr.trace.findIndex(t => t.label === label)
    check(cr.result?.completed.length === 2 && lateAt('impl:bd-102') < lateAt('edge-add:1') && lateAt('edge-add:1') < lateAt('merge:bd-102') && !(promptOf(cr.trace, 'impl:bd-102') ?? '').includes('-m "stack:'), 'late dependency discovery preserves independent admission and composed-interface review')
    const bl = await run({ args: liveArgs({ config: cfg({ sweepBaseline: true }) }), canned: oneTaskCanned({
      'sweep:baseline': { summary: 'aaa1111 — 9 passed, 1 failed, 0 errors, 0 skipped; failing: t::old; command: cargo test' },
      'ledger-append:sweep-baseline': { appended: true },
      'sweep': { summary: 'bbb2222 — 8 passed, 2 failed, 0 errors, 0 skipped; failing: t::old, t::new; command: cargo test' } }) })
    assertNoThrow(bl)
    check(bl.result?.sweep?.includes('vs the baseline at the starting tip: new failing t::new; failing at the start already 1'), 'the Finish sweep reports what failed new against the baseline', bl.result?.sweep)
    const nb = await run({ args: liveArgs(), canned: oneTaskCanned() })
    check(!nb.counts['sweep:baseline'], 'no baseline unless config.sweepBaseline is set')
  }

  scenario('detector persistence: every completed round writes a Detector: ledger line')
  {
    const out = await run({ args: liveArgs(), canned: manyTaskCanned(['bd-101', 'bd-102'], {
      'bd-ready': [{ ids: ['bd-101'] }, { ids: ['bd-102'] }, { ids: [] }],
      // round 1's detector append completes only once round 2 is dispatching: awaiting it at the
      // round end would deadlock
      'ledger-append:detector': async ctx => { await ctx.waitFor('impl:bd-102'); return { appended: true } },
    }) })
    assertNoThrow(out)
    const d = out.trace.filter(t => t.label === 'ledger-append:detector').map(t => extractLedgerLine(t.prompt))
    check(d.length === 2 && d[0]?.startsWith('Detector: round 1 —') && d[1]?.startsWith('Detector: round 2 —') && d[1].includes('cap 4'), 'one round-stamped detector line per working round', JSON.stringify(d))
    assertBucketsDisjoint(out.result)
  }

  scenario('edge audit: armed by two below-cap rounds, report-only by default, bounded by edgeAuditCap; width computed in JS')
  {
    const ids = ['bd-101', 'bd-102', 'bd-103', 'bd-104']
    const canned = manyTaskCanned(ids, {
      'bd-ready': [{ ids: ['bd-101'] }, { ids: ['bd-102'] }, { ids: ['bd-103'] }, { ids: ['bd-104'] }, { ids: [] }],
      // the audit returns only once round 3 is dispatching: awaiting it at the round end would deadlock
      'edge-audit:1': async ctx => { await ctx.waitFor('impl:bd-103'); return { openLeaves: 5, depth: 2, changes: [{ dependent: 'bd-104', blocker: 'bd-103', kind: 'drop', safe: true, reason: 'consumer reads nothing the producer writes' }], summary: 'graph-bound' } },
    })
    const out = await run({ args: liveArgs({ config: cfg({ edgeAuditCap: 1 }) }), canned })
    assertNoThrow(out)
    check(out.counts['edge-audit:1'] === 1 && !out.counts['edge-audit:2'], 'one audit, bounded by the cap')
    const idx = label => out.trace.findIndex(t => t.label === label)
    check(idx('edge-audit:1') > idx('merge:bd-102') && idx('edge-audit:1') < idx('impl:bd-103'), 'audit dispatches at the end of round 2, before round 3 dispatches — and round 3 does not wait for it')
    const line = extractLedgerLine(promptOf(out.trace, 'ledger-append:edge-audit:1'))
    check(!!line && line.includes('achievable width 3 vs cap 4') && line.includes('bd-104 <- bd-103 · drop') && line.includes('safe yes'), 'ledger line carries ceil(5/2)=3 computed in JS and the proposed change', line)
    check(!out.trace.some(t => t.label.startsWith('edge-cuts')), 'report-only by default: no apply dispatch even for a safe change')
    check((out.result?.slowness ?? []).some(x => x.includes('edge audit 1: 1 edge change(s) left for an operator (report-only run)')), 'the unapplied change is returned as a slowness item', JSON.stringify(out.result?.slowness))
    const audit = promptOf(out.trace, 'edge-audit:1')
    check(!!audit && audit.includes('READ-ONLY') && audit.includes(`bash ${SKILLS}/super-code/scripts/tree-shape bd-100`) && audit.includes(`${SKILLS}/super-design/graph-pass-prompt.md`) && audit.includes('JQ_UNAVAILABLE:') && audit.includes('bd list --all --json') && !audit.includes('achievableWidth'), 'audit prompt is read-only, takes its numbers from tree-shape, judges by super-design\'s graph-pass rules, reads edges from the bulk dump, and does not ask for the width', audit)
    check(out.result?.completed.length === 4, 'all four still complete')
    assertBucketsDisjoint(out.result)
  }

  scenario('edge audit memory: an edge judged unsafe is carried into the next audit, not re-judged')
  {
    const ids = ['bd-101', 'bd-102', 'bd-103', 'bd-104', 'bd-105']
    const canned = manyTaskCanned(ids, {
      'bd-ready': [{ ids: ['bd-101'] }, { ids: ['bd-102'] }, { ids: ['bd-103'] }, { ids: ['bd-104'] }, { ids: ['bd-105'] }, { ids: [] }],
      'edge-audit:1': async ctx => { await ctx.waitFor('impl:bd-103'); return { openLeaves: 5, depth: 3, changes: [{ dependent: 'bd-105', blocker: 'bd-104', kind: 'drop', safe: false, reason: 'shares src/x.js' }], summary: 's' } },
      'edge-audit:2': { openLeaves: 2, depth: 2, changes: [], summary: 's' },
    })
    const out = await run({ args: liveArgs({ config: cfg({ edgeAuditCap: 2 }) }), canned })
    assertNoThrow(out)
    const a1 = promptOf(out.trace, 'edge-audit:1') ?? '', a2 = promptOf(out.trace, 'edge-audit:2') ?? ''
    check(/grep '\^Edge audit:'/.test(a1) && !a1.includes('bd-105 <- bd-104 (shares'), 'every audit reads earlier verdicts from the ledger; the first has no in-run list', a1.slice(-900))
    check(out.counts['edge-audit:2'] === 1 && a2.includes('bd-105 <- bd-104 (shares src/x.js)'), 'a later audit is handed the edge already judged unsafe', JSON.stringify(out.counts))
  }

  scenario('edge audit: edgeAuditCap 0 disables it; the default never fires on a cap-sized frontier')
  {
    const out = await run({ args: liveArgs({ config: cfg({ edgeAuditCap: 0 }) }), canned: manyTaskCanned(['bd-101', 'bd-102', 'bd-103'], { 'bd-ready': [{ ids: ['bd-101'] }, { ids: ['bd-102'] }, { ids: ['bd-103'] }, { ids: [] }] }) })
    assertNoThrow(out)
    check(!out.trace.some(t => t.label.startsWith('edge-audit')), 'no audit dispatched with cap 0')
    const out2 = await run({ args: liveArgs({ config: cfg({ concurrency: 1 }) }), canned: manyTaskCanned(['bd-101', 'bd-102'], { 'bd-ready': [{ ids: ['bd-101'] }, { ids: ['bd-102'] }, { ids: [] }] }) })
    assertNoThrow(out2)
    check(!out2.trace.some(t => t.label.startsWith('edge-audit')), 'frontier == cap every round: streak never arms')
  }

  // ===== 9. tests: none per merge; the mandatory full-suite sweep at Finish =====
  scenario('sweep: mandatory when work landed — declared command exactly, or the project\'s full suite; unswept leaves named')
  {
    const canned = oneTaskCanned({ 'sweep': 'abc1234 — 100 passed, 0 failed, 0 errors, 1 skipped; failing: none; command: nice -n 10 pytest -q' })
    const out = await run({ args: liveArgs({ config: cfg({ sweep: 'nice -n 10 pytest -q' }) }), canned })
    assertNoThrow(out)
    const sweep = promptOf(out.trace, 'sweep')
    check(!!sweep && sweep.includes('EXACTLY this command') && sweep.includes('nice -n 10 pytest -q') && sweep.includes('MEASUREMENT INVALID'), 'sweep prompt carries the exact command and the validity floor')
    const idx = label => out.trace.findIndex(t => t.label === label)
    check(idx('sweep') > idx('merge:bd-101') && idx('sweep') < idx('final-review'), 'sweep runs after the last merge and before the final review')
    check(extractLedgerLine(promptOf(out.trace, 'ledger-append:sweep'))?.startsWith('Sweep: abc1234 — 100 passed'), 'sweep summary lands on the ledger')
    check(promptOf(out.trace, 'final-review')?.includes('<sweep>\nabc1234'), 'final reviewer reads the sweep result, tagged')
    check(out.result?.sweep?.startsWith('abc1234') && !out.result.sweep.includes('not in this measurement'), 'summary returned; no unswept clause when nothing escalated')
    check(!out.trace.some(t => t.label.startsWith('merge:') && /pytest/.test(t.prompt)), 'no test command reaches any merge dispatch')

    const plain = await run({ args: liveArgs(), canned: oneTaskCanned() })
    assertNoThrow(plain)
    const psweep = promptOf(plain.trace, 'sweep')
    check(!!psweep && /FULL test suite/.test(psweep), 'undeclared: the sweep still runs, against the project\'s full test suite', psweep)

    const esc = oneTaskCanned({
      'bd-ready': [{ ids: ['bd-101', 'bd-104'] }, { ids: [] }],
      'plan': { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: ['src/a.js'] }, { n: 4, id: 'bd-104', files: ['src/c.js'] }] },
      'impl:bd-104': { id: 'bd-104', status: 'BLOCKED', files: ['src/c.js'], blockerBead: 'bd-109' },
      'triage:bd-104': { decision: 'ESCALATE', detail: 'needs a decision' },
      'notify:bd-104': { sent: true },
    })
    const eo = await run({ args: liveArgs(), canned: esc })
    assertNoThrow(eo)
    check(extractLedgerLine(promptOf(eo.trace, 'ledger-append:sweep'))?.includes('not in this measurement') && eo.result?.sweep?.includes('bd-104') && !eo.result.sweep.includes('bd-101'), 'escalated leaf named as unswept scope, only that id', eo.result?.sweep)
    check(promptOf(eo.trace, 'final-review')?.includes('bd-104'), 'final reviewer is told which leaves the sweep never covered')

    const none = await run({ args: liveArgs(), canned: oneTaskCanned({ 'impl:bd-101': { id: 'bd-101', status: 'BLOCKED', blockerBead: 'bd-109' }, 'triage:bd-101': { decision: 'ESCALATE', detail: 'x' }, 'notify:bd-101': { sent: true } }) })
    assertNoThrow(none)
    check(!none.trace.some(t => t.label === 'sweep') && none.result?.sweep === null, 'no sweep when no work landed')
  }

  scenario('caller-owned root acceptance: every closure prompt excludes root, empty frontier finishes normally')
  {
    const out = await run({ args: liveArgs({ rootAcceptance: 'caller', deferSweep: true }), canned: oneTaskCanned({
      'close-epics': [{ rootClosed: false, closedThisRun: ['bd-099'] }, { rootClosed: false, closedThisRun: [] }],
      'bd-ready-recheck': { ids: ['bd-101'] },
    }) })
    assertNoThrow(out)
    const closures = out.trace.filter(t => /close-in-tree-epics/.test(t.prompt))
    check(closures.length >= 2 && closures.every(t => t.prompt.includes('close-in-tree-epics bd-100 --exclude-root')), 'Close, Ready and refill/recheck closures preserve caller root ownership')
    check(['close-epics','bd-ready-topup'].every(label=>closures.some(t=>t.label===label)), 'ownership exercised through every actual closure caller')
    check(['bd-ready','bd-ready-recheck'].every(label=>promptOf(out.trace,label)?.includes('ready-in-tree')&&!promptOf(out.trace,label)?.includes('close-in-tree-epics')), 'Ready and recheck remain read-only queries')
    check(out.result?.stopReason === 'ready-drained' && out.result?.stalled === false && out.result?.completed.includes('bd-101'), 'finished leaves return normally with an open caller-owned root')
    check(extractLedgerLine(promptOf(out.trace, 'ledger-append:launch'))?.includes('"rootAcceptance":"caller"'), 'Launch durably records caller root ownership')
    const standalone = await run({ args: liveArgs({ deferSweep: true }), canned: oneTaskCanned() })
    check(!promptOf(standalone.trace, 'close-epics')?.includes('--exclude-root'), 'deferSweep alone preserves standalone root ownership')
  }

  scenario('deferSweep: no sweep dispatch, the final review is told, the return says SWEEP DEFERRED (caller-owned)')
  {
    const out = await run({ args: liveArgs({ deferSweep: true, config: cfg({ sweep: 'nice -n 10 pytest -q' }) }), canned: oneTaskCanned() })
    assertNoThrow(out)
    check(!out.trace.some(t => t.label === 'sweep' || t.label === 'ledger-append:sweep'), 'no sweep and no Sweep: ledger dispatch')
    check(out.result?.sweep === 'SWEEP DEFERRED (caller-owned)', 'return carries the deferred marker', out.result?.sweep)
    const fr = promptOf(out.trace, 'final-review')
    check(/deferred to the caller/.test(fr ?? '') && !/<sweep>/.test(fr ?? ''), 'final reviewer is told the sweep was deferred, not handed a measurement', fr)
    check(extractLedgerLine(promptOf(out.trace, 'ledger-append:launch'))?.includes('"deferSweep":true'), 'the Launch line records deferSweep')
    check(out.logs.some(l => l.includes('SWEEP DEFERRED (caller-owned)')), 'deferral is logged')
    check(JSON.stringify(out.result?.completed) === '["bd-101"]', 'the run otherwise completes normally')
    const plain = await run({ args: liveArgs({ deferSweep: false }), canned: oneTaskCanned() })
    assertNoThrow(plain)
    check(plain.counts['sweep'] === 1, 'deferSweep false keeps the mandatory sweep')
  }

  scenario('config.testPaths: a declared override replaces the defaults; an empty array keeps them')
  {
    const out = await run({ args: liveArgs({ config: cfg({ testPaths: ['pkg/**/*.spec.ts'] }) }), canned: oneTaskCanned() })
    assertNoThrow(out)
    const review = promptOf(out.trace, 'review:bd-101')
    check(review?.includes("[TEST_PATHSPECS] = 'pkg/**/*.spec.ts'") && !review?.includes("'tests/**'"), 'override replaces the defaults in the review dispatch', review)
    const empty = await run({ args: liveArgs({ config: cfg({ testPaths: [] }) }), canned: oneTaskCanned() })
    assertNoThrow(empty)
    check(promptOf(empty.trace, 'review:bd-101')?.includes("'tests/**'") && empty.logs.some(l => l.includes('config.testPaths is an empty array') && l.includes('rejected at pre-flight')), 'an empty array keeps the defaults and logs a rejection')
  }

  scenario('config.testPaths default pathspecs: a real git fixture proves the defaults actually match')
  {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'testpaths-fixture-'))
    try {
      const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x' } })
      git('init', '-q')
      mkdirSync(path.join(dir, 'tests', 'x'), { recursive: true })
      mkdirSync(path.join(dir, 'src'), { recursive: true })
      writeFileSync(path.join(dir, 'tests', 'x', 'y.sh'), '#!/bin/sh\ntrue\n')
      writeFileSync(path.join(dir, 'src', 'foo_test.go'), 'package src\n')
      writeFileSync(path.join(dir, 'main_test.go'), 'package main\n')
      writeFileSync(path.join(dir, 'README.md'), 'not a test\n')
      git('add', '-A'); git('commit', '-q', '-m', 'add files')
      git('rm', '-q', 'tests/x/y.sh', 'src/foo_test.go', 'main_test.go'); git('commit', '-q', '-m', 'delete files')
      const stat = execFileSync('git', ['diff', '--stat', 'HEAD~1..HEAD', '--', ...defaultTestPathspecsForFixtureTest], { cwd: dir, encoding: 'utf8' })
      check(stat.includes('tests/x/y.sh') && stat.includes('src/foo_test.go') && stat.includes('main_test.go'), 'defaults match nested, nested-suffix, and root-level test files', stat)
      check(!stat.includes('README.md'), 'defaults do not match a non-test file', stat)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  // ===== 10. post-rebase seam review (kept under D4: an integration check, not a task review) =====
  scenario('post-rebase seam: overlap → one scoped read-only review → merge re-dispatched seam-cleared')
  {
    const canned = oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: false, seamOverlap: ['src/a.js'], head: SHA('c'), mergeBase: SHA('b'), notes: 'src/b.js: renamed caller of parse()' },
      'seam-review:bd-101': { id: 'bd-101', status: 'CLEAN' },
      'merge:bd-101:seam-cleared': { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, head: SHA('c'), mergeBase: SHA('b') },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(out.counts['seam-review:bd-101'] === 1 && out.counts['merge:bd-101:seam-cleared'] === 1 && !out.counts['fix:bd-101:seam'], 'one seam review, no fix, one seam-cleared merge')
    const seam = promptOf(out.trace, 'seam-review:bd-101')
    check(!!seam && seam.includes('READ-ONLY') && seam.includes('src/a.js') && seam.includes('outside this review') && !seam.includes('already approved'), 'seam review is read-only, scoped, and not primed with the prior approval', seam)
    check(!!seam && seam.includes('TEST CHANGES') && seam.includes(`${SHA('b')}..${SHA('c')}`) && /deleted, skipped, loosened, or whose expected values were edited/.test(seam) && /A diff-command error is INVALID/.test(seam), 'seam review carries the Test changes rule over the post-rebase range')
    check(!!seam && seam.includes('src/b.js: renamed caller of parse()'), "seam review reads the merge agent's notes on edits outside the conflicted hunks", seam)
    check(promptOf(out.trace, 'merge:bd-101:seam-cleared')?.includes('ALREADY rebased') && promptOf(out.trace, 'merge:bd-101')?.includes('POST-REBASE SEAM CHECK'), 'first merge carries the seam check; the second skips it')
    check(/^Merge: bd-101 — rebase clean · seam-review cleared · check none$/.test(taskLedgerLine(out.trace, 'bd-101', /^Merge: /) ?? ''), 'Merge: line records seam-review cleared')
    check(JSON.stringify(out.result?.completed) === '["bd-101"]' && out.maxOpen.merge === 1, 'merged; single-flight held')
    assertBucketsDisjoint(out.result)
  }

  scenario('merge notes no seam review read reach a Merge-notes: ledger line')
  {
    const notesLines = o => taskLedgerLines(o.trace, 'bd-101').filter(l => /^Merge-notes: /.test(l))
    // Seam-reviewed notes stay off the ledger; the seam-cleared re-rebase conflicted again and its notes land.
    const reRebase = await run({ args: liveArgs(), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: false, seamOverlap: ['src/a.js'], head: SHA('c'), mergeBase: SHA('b'), notes: 'src/b.js: renamed caller of parse()' },
      'seam-review:bd-101': { id: 'bd-101', status: 'CLEAN' },
      'merge:bd-101:seam-cleared': { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, rebaseConflictFiles: 1, head: SHA('c'), mergeBase: SHA('b'), notes: 'src/c.js: updated an import' },
    }) })
    assertNoThrow(reRebase)
    check(JSON.stringify(notesLines(reRebase)) === '["Merge-notes: bd-101 — not seam-reviewed: src/c.js: updated an import"]', 'seam-cleared re-rebase notes reach the ledger; the seam-reviewed notes do not', JSON.stringify(notesLines(reRebase)))
    // Agent wrote its own success lines: the coordinator still adds the notes line.
    const selfAppended = await run({ args: liveArgs(), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, ledgerAppended: true, rebaseConflictFiles: 1, head: SHA('c'), mergeBase: SHA('b'), notes: 'tests/a.test.js:\n  pinned the new order' },
    }) })
    assertNoThrow(selfAppended)
    check(JSON.stringify(notesLines(selfAppended)) === '["Merge-notes: bd-101 — not seam-reviewed: tests/a.test.js: pinned the new order"]', 'notes line written when the agent appended its own success lines; whitespace collapsed', JSON.stringify(notesLines(selfAppended)))
    // Blocker path: the notes follow the failure-path Merge: line.
    const blocked = await run({ args: liveArgs(), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: false, rebaseConflictFiles: 2, blockerBead: 'bd-900', check: 'none', notes: 'src/d.js: tried a signature change' },
    }) })
    assertNoThrow(blocked)
    const bl = taskLedgerLines(blocked.trace, 'bd-101').filter(l => /^Merge/.test(l))
    check(bl.length === 2 && / → blocker$/.test(bl[0]) && bl[1] === 'Merge-notes: bd-101 — not seam-reviewed: src/d.js: tried a signature change', 'blocker path: notes line follows the → blocker Merge: line', JSON.stringify(bl))
    // No notes: no line.
    const plain = await run({ args: liveArgs(), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, head: SHA('c'), mergeBase: SHA('b') },
    }) })
    assertNoThrow(plain)
    check(notesLines(plain).length === 0, 'no notes, no Merge-notes: line')
  }

  scenario('post-rebase seam: NEEDS_FIX gets exactly one seam fix, then the merge — never a second seam round')
  {
    const canned = oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: false, seamOverlap: ['src/a.js'], head: SHA('c'), mergeBase: SHA('b') },
      'seam-review:bd-101': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'sibling renamed parse() to parseInput()' },
      'fix:bd-101:seam': { id: 'bd-101', status: 'FIXED' },
      'merge:bd-101:seam-cleared': { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, head: SHA('d'), mergeBase: SHA('b') },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(out.counts['fix:bd-101:seam'] === 1 && out.counts['seam-review:bd-101'] === 1, 'one fix, one review')
    const fix = promptOf(out.trace, 'fix:bd-101:seam')
    check(!!fix && fix.includes('parseInput()') && /post-rebase seam fix/.test(fix) && /Run the tests covering the overlapping files/.test(fix), 'seam fix carries the finding and runs the covering tests')
    check(/seam-review fixed · check none$/.test(taskLedgerLine(out.trace, 'bd-101', /^Merge: /) ?? ''), 'Merge: line records seam-review fixed')
    check(JSON.stringify(out.result?.completed) === '["bd-101"]', 'merged after the fix')
    assertBucketsDisjoint(out.result)
  }

  scenario('post-rebase seam: a seam fix that reports BLOCKED goes to the blocker path, never merged')
  {
    const canned = oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: false, seamOverlap: ['src/a.js'], head: SHA('c'), mergeBase: SHA('b') },
      'seam-review:bd-101': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'incompatible schema' },
      'fix:bd-101:seam': { id: 'bd-101', status: 'BLOCKED', blockerBead: 'bd-300' },
      'triage:bd-101': { decision: 'ESCALATE', detail: 'schema decision' },
      'notify:bd-101': { sent: true },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(!out.trace.some(t => t.label === 'merge:bd-101:seam-cleared') && JSON.stringify(out.result?.escalated) === '["bd-101"]', 'no seam-cleared merge; escalated', JSON.stringify(out.result))
    check(/bd-300/.test(promptOf(out.trace, 'triage:bd-101') ?? ''), 'triage reads the seam fixer\'s bead')
  }

  scenario('reviewer permission refusal: BLOCKED_AUTH from task, seam and check-fix reviews goes to the auth-refusal route — never a fix, a retry or triage')
  {
    const task = await run({ args: liveArgs(), canned: oneTaskCanned({ 'review:bd-101': { id: 'bd-101', status: 'BLOCKED_AUTH', finding: 'git diff refused' } }) })
    assertNoThrow(task)
    check(!task.trace.some(t => ['fix:bd-101', 'review:bd-101:retry', 'missing-blocker:bd-101', 'triage:bd-101', 'merge:bd-101'].includes(t.label)), 'task review: no fix, retry, bead, triage or merge')
    check((task.result?.authRefused ?? []).some(a => a.id === 'bd-101' && a.refused === 'git diff refused') && JSON.stringify(task.result?.escalated) === '["bd-101"]', 'task review: recorded as auth-refused and quarantined', JSON.stringify(task.result))
    const rv = promptOf(task.trace, 'review:bd-101') ?? ''
    check(/status \(CLEAN, NEEDS_FIX, INVALID, or BLOCKED_AUTH\)/.test(rv) && rv.includes('PERMISSION REFUSALS'), 'task review offers BLOCKED_AUTH with its refusal rule', rv.slice(-800))

    const seam = await run({ args: liveArgs(), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: false, seamOverlap: ['src/a.js'], head: SHA('c'), mergeBase: SHA('b') },
      'seam-review:bd-101': { id: 'bd-101', status: 'BLOCKED_AUTH', finding: 'git show refused' },
    }) })
    assertNoThrow(seam)
    check(!seam.trace.some(t => ['fix:bd-101:seam', 'merge:bd-101:seam-cleared', 'triage:bd-101'].includes(t.label)) && (seam.result?.authRefused ?? []).some(a => a.id === 'bd-101'), 'seam review: auth-refused, no seam fix or merge', JSON.stringify(seam.result))
    const cfr = await run({ args: liveArgs({ config: cfg({ mergeCheck: 'cargo check' }) }), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: false, mergeExit: 0, mergeHead: true, rebaseConflictFiles: 0, check: 'fail', head: SHA('c'), mergeBase: SHA('b'), checkOutput: 'error: arity' },
      'fix:bd-101:check': { id: 'bd-101', status: 'FIXED', head: SHA('e') },
      'seam-review:bd-101:check': { id: 'bd-101', status: 'BLOCKED_AUTH', finding: 'git diff refused' },
    }) })
    assertNoThrow(cfr)
    check(cfr.counts['seam-review:bd-101:check'] === 1 && !cfr.trace.some(t => ['merge:bd-101:check-fixed', 'missing-blocker:bd-101', 'triage:bd-101'].includes(t.label)) && (cfr.result?.authRefused ?? []).some(a => a.id === 'bd-101'), 'check-fix review: auth-refused, no re-merge, bead or triage', JSON.stringify(cfr.result))
  }

  scenario('post-rebase seam: INVALID is a review that did not happen — one retry, then unsettled; never a seam fix')
  {
    const inv = { id: 'bd-101', status: 'INVALID', finding: 'could not read the sibling diff' }
    const canned = oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: false, seamOverlap: ['src/a.js'], head: SHA('c'), mergeBase: SHA('b') },
      'seam-review:bd-101': inv, 'seam-review:bd-101:retry': inv,
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(out.counts['seam-review:bd-101:retry'] === 1 && !out.trace.some(t => ['fix:bd-101:seam', 'merge:bd-101:seam-cleared', 'missing-blocker:bd-101', 'triage:bd-101'].includes(t.label)), 'one retry, then no fix, merge, bead or triage')
    check(!(out.result?.completed ?? []).includes('bd-101') && !(out.result?.escalated ?? []).includes('bd-101'), 'left unsettled for the next round', JSON.stringify(out.result))
    check(/status \(CLEAN, NEEDS_FIX, INVALID, or BLOCKED_AUTH\)/.test(promptOf(out.trace, 'seam-review:bd-101') ?? ''), 'the seam review offers INVALID and BLOCKED_AUTH')
  }

  scenario('merge-check fix review: INVALID leaves the task unsettled — an unreviewed fix is not a rejection')
  {
    const CHECK = 'cargo check'
    const out = await run({ args: liveArgs({ config: cfg({ mergeCheck: CHECK }) }), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: false, mergeExit: 0, mergeHead: true, rebaseConflictFiles: 0, check: 'fail', head: SHA('c'), mergeBase: SHA('b'), checkOutput: 'error: arity' },
      'fix:bd-101:check': { id: 'bd-101', status: 'FIXED', head: SHA('e') },
      'seam-review:bd-101:check': { id: 'bd-101', status: 'INVALID', finding: 'fix diff unreadable' },
    }) })
    assertNoThrow(out)
    check(out.counts['seam-review:bd-101:check'] === 1 && !out.trace.some(t => ['merge:bd-101:check-fixed', 'missing-blocker:bd-101', 'triage:bd-101'].includes(t.label)), 'the fix review ran; no re-merge, bead or triage')
    check(!(out.result?.completed ?? []).includes('bd-101') && !(out.result?.escalated ?? []).includes('bd-101'), 'left unsettled for the next round', JSON.stringify(out.result))
  }

  scenario('mergeCheck: a build-only check on the merged tree at every merge — pass, fail → blocker, none')
  {
    const CHECK = 'nice -n 10 cargo check --all-targets'
    const ok = await run({ args: liveArgs({ config: cfg({ mergeCheck: CHECK }) }), canned: oneTaskCanned({ 'merge:bd-101': { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, head: SHA('b'), mergeBase: SHA('a'), rebaseConflictFiles: 0, check: 'pass' } }) })
    assertNoThrow(ok)
    const merge = promptOf(ok.trace, 'merge:bd-101')
    check(!!merge && merge.includes(`EXACTLY this command on the merged tree in .worktrees/${BRANCH}, unchanged: \`${CHECK}\``) && /build only, never tests/.test(merge) && /The merge seat runs no suite/.test(merge), 'merge dispatch runs the declared build-only check on the merged tree, and no tests', merge)
    check(!!merge && merge.indexOf('POST-REBASE SEAM CHECK') < merge.indexOf('MERGE CHECK') && /git merge --no-ff --no-commit task-bd-101/.test(merge), 'the check runs after the rebase and seam check, on an uncommitted merge')
    check(!!merge && /do not edit any code or test to make it pass/.test(merge) && /git merge --abort/.test(merge), 'a failing check is fenced: no in-place fixes, the merge is aborted')
    check(taskLedgerLine(ok.trace, 'bd-101', /^Merge: /) === 'Merge: bd-101 — rebase clean · seam-review none · check pass', 'Merge: line records check pass')
    check(extractLedgerLine(promptOf(ok.trace, 'ledger-append:launch'))?.includes(`"mergeCheck":"${CHECK}"`), 'the Launch line records the check command')

    const seamed = await run({ args: liveArgs({ config: cfg({ mergeCheck: CHECK }) }), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: false, seamOverlap: ['src/a.js'], head: SHA('c'), mergeBase: SHA('b') },
      'seam-review:bd-101': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'stale closure signature' },
      'fix:bd-101:seam': { id: 'bd-101', status: 'FIXED' },
      'merge:bd-101:seam-cleared': { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, head: SHA('d'), mergeBase: SHA('b'), check: 'pass' },
    }) })
    assertNoThrow(seamed)
    check(promptOf(seamed.trace, 'merge:bd-101:seam-cleared')?.includes(CHECK), 'the seam-cleared merge re-runs the check after the seam fix')
    check(seamed.result?.recovery?.fixHistory.some(r => r.data.phase === 'seam' && r.data.outcome === 'FIXED' && r.data.reviewPath.endsWith('review-seam.diff') && !('head' in r.data)), 'seam fix retains its source without inventing an unreported head')

    // A failing check routes to one merge-check fix + one scoped review, then the check re-runs.
    const ERR = "error[E0061]: this function takes 2 arguments but 1 argument was supplied\n  --> crates/other/tests/provider.rs:41:9"
    const failMerge = { id: 'bd-101', merged: false, mergeExit: 0, mergeHead: true, rebaseConflictFiles: 0, check: 'fail', head: SHA('c'), mergeBase: SHA('b'), checkOutput: `${CHECK}\n${ERR}` }
    const blockerTail = {
      'missing-blocker:bd-101': { id: 'bd-101', status: 'BLOCKED', blockerBead: 'bd-190' },
      'triage:bd-101': { decision: 'ESCALATE', detail: 'cross-lane compile seam' },
      'notify:bd-101': { sent: true },
    }

    const fixed = await run({ args: liveArgs({ config: cfg({ mergeCheck: CHECK }) }), canned: oneTaskCanned({
      'merge:bd-101': failMerge,
      'fix:bd-101:check': { id: 'bd-101', status: 'FIXED', head: SHA('e') },
      'seam-review:bd-101:check': { id: 'bd-101', status: 'CLEAN' },
      'merge:bd-101:check-fixed': { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, head: SHA('e'), mergeBase: SHA('b'), check: 'pass' },
    }) })
    assertNoThrow(fixed)
    const cfix = promptOf(fixed.trace, 'fix:bd-101:check')
    check(!!cfix && cfix.includes(ERR) && cfix.includes(CHECK) && cfix.includes(`[BRIEF_FILE] = ${PLANDIR}/task-1-brief.md`) && cfix.includes(`[REPORT_FILE] = ${PLANDIR}/task-1-report.md`), 'merge-check fix gets the command, the error output, and the brief/report paths', cfix)
    check(!!cfix && /edit whatever files the errors name/.test(cfix) && /smallest adaptation/.test(cfix) && /If an assertion must change[\s\S]*say why in the report; the check-fix review judges it/.test(cfix) && !/do not delete, skip, or loosen/.test(cfix), 'merge-check fix: any named file, smallest adaptation by default, a needed assertion change stated for the review')
    check(!!cfix && /may have moved since the check ran[\s\S]*rebasing \S+ onto it when it is not already an ancestor[\s\S]*still occur there/.test(cfix), 'merge-check fix works against the current tip and fixes only errors that persist there', cfix)
    const crev = promptOf(fixed.trace, 'seam-review:bd-101:check')
    check(!!crev && /READ-ONLY/.test(crev) && crev.includes(`${SHA('c')}..${SHA('e')}`) && crev.includes('<build-errors>'), 'one scoped read-only review of the fix diff')
    check(promptOf(fixed.trace, 'merge:bd-101:check-fixed')?.includes(CHECK), 'the check re-runs on the re-dispatched merge')
    check(taskLedgerLine(fixed.trace, 'bd-101', /^Merge: /) === 'Merge: bd-101 — rebase clean · seam-review none · check fail→fixed', 'Merge: line records check fail→fixed')
    check(fixed.result?.recovery?.fixHistory.some(r => r.data.phase === 'check' && r.data.outcome === 'FIXED' && r.data.head === SHA('e') && r.data.base === SHA('c') && !('reviewPath' in r.data) && r.evidence.includes('merge:bd-101')), 'merge-check fix retains its error source and range without inventing a review artifact')
    check(JSON.stringify(fixed.result?.completed) === '["bd-101"]' && !fixed.trace.some(t => t.label.startsWith('triage:')), 'merged without the blocker path', JSON.stringify(fixed.result))
    check(!/file a blocker bead \(as below\) whose body also carries the command/.test(promptOf(fixed.trace, 'merge:bd-101') ?? '') && /do not file a blocker bead/.test(promptOf(fixed.trace, 'merge:bd-101') ?? ''), 'the merge agent reports the failure instead of filing a bead')

    const fixBlocked = await run({ args: liveArgs({ config: cfg({ mergeCheck: CHECK }) }), canned: oneTaskCanned({
      'merge:bd-101': failMerge,
      'fix:bd-101:check': { id: 'bd-101', status: 'BLOCKED', blockerBead: 'bd-191' },
      ...blockerTail,
    }) })
    assertNoThrow(fixBlocked)
    check(taskLedgerLine(fixBlocked.trace, 'bd-101', /^Merge: .*→ blocker$/) === 'Merge: bd-101 — rebase clean · seam-review none · check fail → blocker', 'fix BLOCKED: Merge: line records check fail → blocker')
    check(/bd-191/.test(promptOf(fixBlocked.trace, 'triage:bd-101') ?? '') && !fixBlocked.trace.some(t => t.label === 'seam-review:bd-101:check'), 'fix BLOCKED: triage reads the fixer\'s bead; no review')
    check(JSON.stringify(fixBlocked.result?.escalated) === '["bd-101"]', 'fix BLOCKED: escalated')

    const still = await run({ args: liveArgs({ config: cfg({ mergeCheck: CHECK }) }), canned: oneTaskCanned({
      'merge:bd-101': failMerge,
      'fix:bd-101:check': { id: 'bd-101', status: 'FIXED', head: SHA('e') },
      'seam-review:bd-101:check': { id: 'bd-101', status: 'CLEAN' },
      'merge:bd-101:check-fixed': { ...failMerge, checkOutput: `${CHECK}\nerror: still broken` },
      ...blockerTail,
    }) })
    assertNoThrow(still)
    check(taskLedgerLine(still.trace, 'bd-101', /^Merge: .*→ blocker$/)?.endsWith('check fail → blocker'), 'still failing: check fail → blocker')
    check(/still fails after the merge-check fix/.test(promptOf(still.trace, 'missing-blocker:bd-101') ?? '') && still.counts['fix:bd-101:check'] === 1, 'still failing: blocker bead carries the diagnosis; no second fix')
    check(JSON.stringify(still.result?.escalated) === '["bd-101"]', 'still failing: escalated')

    const rejected = await run({ args: liveArgs({ config: cfg({ mergeCheck: CHECK }) }), canned: oneTaskCanned({
      'merge:bd-101': failMerge,
      'fix:bd-101:check': { id: 'bd-101', status: 'FIXED', head: SHA('e') },
      'seam-review:bd-101:check': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'loosened an assertion' },
      ...blockerTail,
    }) })
    assertNoThrow(rejected)
    check(!rejected.trace.some(t => t.label === 'merge:bd-101:check-fixed') && /rejected by its review: loosened an assertion/.test(promptOf(rejected.trace, 'missing-blocker:bd-101') ?? ''), 'review rejects: no re-merge; blocker path with the review finding')

    const spent = await run({ args: liveArgs({ config: cfg({ mergeCheck: CHECK }) }), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: false, seamOverlap: ['src/a.js'], head: SHA('c'), mergeBase: SHA('b') },
      'seam-review:bd-101': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'renamed parse()' },
      'fix:bd-101:seam': { id: 'bd-101', status: 'FIXED' },
      'merge:bd-101:seam-cleared': failMerge,
      ...blockerTail,
    }) })
    assertNoThrow(spent)
    check(!spent.trace.some(t => t.label === 'fix:bd-101:check'), 'same-file seam fix already used: no merge-check fix')
    check(taskLedgerLine(spent.trace, 'bd-101', /^Merge: .*→ blocker$/) === 'Merge: bd-101 — rebase clean · seam-review fixed · check fail → blocker', 'same-file seam fix already used: seam-review fixed · check fail → blocker')
    check(JSON.stringify(spent.result?.escalated) === '["bd-101"]' && /failed on the merged tree/.test(promptOf(spent.trace, 'missing-blocker:bd-101') ?? ''), 'same-file seam fix already used: straight to the blocker path with the check output')

    const none = await run({ args: liveArgs(), canned: oneTaskCanned({ 'merge:bd-101': { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, head: SHA('b'), mergeBase: SHA('a'), check: 'pass' } }) })
    assertNoThrow(none)
    check(/No merge check is declared/.test(promptOf(none.trace, 'merge:bd-101') ?? '') && !/MERGE CHECK/.test(promptOf(none.trace, 'merge:bd-101') ?? ''), 'undeclared: no check step in the merge dispatch')
    check(taskLedgerLine(none.trace, 'bd-101', /^Merge: /)?.endsWith('· check none'), 'undeclared: the Merge: line says check none, whatever the agent reported')
    check(extractLedgerLine(promptOf(none.trace, 'ledger-append:launch'))?.includes('"mergeCheck":"none (no build/typecheck step declared)"'), 'undeclared: the Launch line says no check runs')
    const explicitNone = await run({ args: liveArgs({ config: cfg({ mergeCheck: 'none' }) }), canned: oneTaskCanned() })
    assertNoThrow(explicitNone)
    check(/No merge check is declared/.test(promptOf(explicitNone.trace, 'merge:bd-101') ?? ''), 'pre-flight\'s explicit "none" (no build step in the project) runs no check')
  }

  scenario('merge evidence: a dirty integration worktree, a refused merge, or no MERGE_HEAD is a merge failure — never check pass')
  {
    const CHECK = 'cargo check --all-targets'
    const tail = {
      'missing-blocker:bd-101': { id: 'bd-101', status: 'BLOCKED', blockerBead: 'bd-190' },
      'triage:bd-101': { decision: 'ESCALATE', detail: 'merge failure' },
      'notify:bd-101': { sent: true },
    }
    const dirty = await run({ args: liveArgs({ config: cfg({ mergeCheck: CHECK }) }), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: false, check: 'none', dirty: ['?? evidence/host-recovery-validation/report.md'] }, ...tail }) })
    assertNoThrow(dirty)
    check(dirty.result?.stopReason === 'integration-blocked' && !dirty.result?.completed.length && !dirty.result?.escalated.length, 'dirty worktree: no merge, no quarantine; the run stops integration-blocked', JSON.stringify(dirty.result))
    check(!dirty.trace.some(t => /^(missing-blocker|triage|notify):/.test(t.label)), 'dirty worktree: no blocker bead, triage or notify')
    check(taskLedgerLine(dirty.trace, 'bd-101', /^Merge: /)?.endsWith('check none → held: integration worktree .worktrees/' + BRANCH + ' dirty: ?? evidence/host-recovery-validation/report.md') ?? false, 'dirty worktree: the Merge: line names the stray paths', taskLedgerLine(dirty.trace, 'bd-101', /^Merge: /))
    check(!dirty.trace.some(t => t.label === 'fix:bd-101:check'), 'dirty worktree: never routed to a merge-check fix')
    check((dirty.result?.slowness ?? []).some(x => /integration blocked/.test(x)), 'dirty worktree: surfaced once in slowness')

    const two = await run({ args: liveArgs({ config: cfg({ mergeCheck: CHECK }) }), canned: manyTaskCanned(['bd-101', 'bd-102'], {
      'merge:bd-101': { id: 'bd-101', merged: false, check: 'none', dirty: [' M friction.md'] },
      'merge:bd-102': { id: 'bd-102', merged: false, check: 'none', dirty: [' M friction.md'] } }) })
    assertNoThrow(two)
    check((two.counts['merge:bd-101'] ?? 0) + (two.counts['merge:bd-102'] ?? 0) === 1, 'one dirty report holds the lane: the second merge is never dispatched', JSON.stringify(two.counts))
    check(two.result?.stopReason === 'integration-blocked' && !two.trace.some(t => /^(missing-blocker|triage):/.test(t.label)), 'one stop for the whole run, no per-task triage', JSON.stringify(two.result?.stopReason))

    const detached = await run({ args: liveArgs({ config: cfg({ mergeCheck: CHECK }) }), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: false, check: 'none', detachedHead: 'detached at a4688e9' }, ...tail }) })
    assertNoThrow(detached)
    check(detached.result?.stopReason === 'integration-blocked' && !detached.result?.completed.length && !detached.result?.escalated.length, 'detached integration HEAD: no merge, run stops integration-blocked', JSON.stringify(detached.result))
    check(/not on .*detached at a4688e9/.test(taskLedgerLine(detached.trace, 'bd-101', /^Merge: /) ?? ''), 'detached integration HEAD: the Merge: line names the state')
    const mp = promptOf(detached.trace, 'merge:bd-101') ?? ''
    check(/BRANCH CHECK[\s\S]*symbolic-ref -q HEAD[\s\S]*PRE-MERGE CLEAN CHECK/.test(mp) && /git branch -f/.test(mp) && /git update-ref/.test(mp), 'the merge prompt checks the branch first and forbids ref repair')

    const refused = await run({ args: liveArgs({ config: cfg({ mergeCheck: CHECK }) }), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: false, mergeExit: 128, mergeHead: false, check: 'none' }, ...tail }) })
    assertNoThrow(refused)
    check(JSON.stringify(refused.result?.escalated) === '["bd-101"]' && /exit 128/.test(promptOf(refused.trace, 'missing-blocker:bd-101') ?? ''), 'merge exit non-zero: failure with the exit code in the diagnosis')

    const lying = await run({ args: liveArgs({ config: cfg({ mergeCheck: CHECK }) }), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: true, head: SHA('b'), mergeBase: SHA('a'), check: 'pass', mergeExit: 0, mergeHead: false }, ...tail }) })
    assertNoThrow(lying)
    check(!lying.result?.completed.length && JSON.stringify(lying.result?.escalated) === '["bd-101"]', 'no MERGE_HEAD: a reported merged/check pass is rejected (fail closed)', JSON.stringify(lying.result))
    check(/MERGE_HEAD absent/.test(promptOf(lying.trace, 'missing-blocker:bd-101') ?? '') && taskLedgerLine(lying.trace, 'bd-101', /^Merge: .*→ blocker$/)?.endsWith('check none → blocker'), 'no MERGE_HEAD: diagnosis names it; the check result is voided on the ledger')

    const unreported = await run({ args: liveArgs(), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: true, head: SHA('b'), mergeBase: SHA('a') }, ...tail }) })
    assertNoThrow(unreported)
    check(!unreported.result?.completed.length && /not reported/.test(promptOf(unreported.trace, 'missing-blocker:bd-101') ?? ''), 'merged without any merge evidence: rejected')

    const cleaned = await run({ args: liveArgs(), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: true, head: SHA('b'), mergeBase: SHA('a'), mergeExit: 0, mergeHead: true, check: 'none', removedIdentical: ['evidence/report.md'] } }) })
    assertNoThrow(cleaned)
    const lines = taskLedgerLines(cleaned.trace, 'bd-101').filter(l => /^Merge/.test(l))
    check(lines.length === 2 && lines[1] === 'Merge-cleanup: bd-101 — removed byte-identical untracked copies from the integration worktree before merging: evidence/report.md', 'identical-copy removals are listed on a Merge-cleanup line', JSON.stringify(lines))
    check(JSON.stringify(cleaned.result?.completed) === '["bd-101"]', 'merged after removing only identical copies')

    const merge = promptOf(cleaned.trace, 'merge:bd-101') ?? ''
    check(/git status --porcelain --untracked-files=all/.test(merge) && /cmp -s/.test(merge) && /Delete nothing else/.test(merge), 'merge prompt: strict clean check; only byte-identical copies may be removed')
    check(/git rev-parse -q --verify MERGE_HEAD/.test(merge) && /do NOT run any check and do NOT commit/.test(merge), 'merge prompt: exit code and MERGE_HEAD gate the check and the commit')
    check(merge.indexOf('PRE-MERGE CLEAN CHECK') < merge.indexOf('MERGE: in') && merge.indexOf('MERGE: in') < merge.indexOf('No merge check is declared'), 'merge prompt order: clean check → merge → check')
    check(/HISTORY SIZE, only after MERGE succeeded/.test(merge) && /scripts\/added-bytes \$\(git merge-base /.test(merge) && /as addedBytes/.test(merge) && /it does not gate/.test(merge) && merge.indexOf('HISTORY SIZE') < merge.indexOf('No merge check is declared'), 'merge prompt: history size is measured on the staged merge and reported, not gated')
    check(!cleaned.result?.humanActions?.length, 'no addedBytes: no human action')

    const over = ['added: 91226112 of 5242880 (over)', 'blob: 90177536 evidence/bd-101/pane.log']
    const big = await run({ args: liveArgs(), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: true, head: SHA('b'), mergeBase: SHA('a'), mergeExit: 0, mergeHead: true, check: 'none', addedBytes: over } }) })
    assertNoThrow(big)
    check(JSON.stringify(big.result?.completed) === '["bd-101"]', 'history over the size limit: still merges')
    const ha = big.result?.humanActions ?? []
    check(ha.length === 1 && ha[0].startsWith('bd-101: its branch added added: 91226112 of 5242880 (over); blob: 90177536 evidence/bd-101/pane.log') && /squash or rewrite before publishing/.test(ha[0]), 'history over the size limit: one human action naming the size and the largest blob', JSON.stringify(ha))
    const small = await run({ args: liveArgs(), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: true, head: SHA('b'), mergeBase: SHA('a'), mergeExit: 0, mergeHead: true, check: 'none', addedBytes: ['added: 300 of 5242880 (ok)'] } }) })
    check(!small.result?.humanActions?.length, 'history within the size limit: no human action')
  }

  scenario('write fence: task agents write only inside their task worktree (plus named plan-workspace files)')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({
      'review:bd-101': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'f' },
      'merge:bd-101': { id: 'bd-101', merged: false, seamOverlap: ['src/a.js'], head: SHA('c'), mergeBase: SHA('b') },
      'seam-review:bd-101': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'g' },
      'fix:bd-101:seam': { id: 'bd-101', status: 'FIXED' },
      'merge:bd-101:seam-cleared': { id: 'bd-101', merged: true, head: SHA('d'), mergeBase: SHA('b'), mergeExit: 0, mergeHead: true },
    }) })
    assertNoThrow(out)
    const TW = `.worktrees/${BRANCH}/.worktrees/${BRANCH}--task-bd-101`
    for (const label of ['impl:bd-101', 'fix:bd-101', 'fix:bd-101:seam']) {
      const p = promptOf(out.trace, label) ?? ''
      check(p.includes(`WRITE TARGETS: don't write in the integration worktree .worktrees/${BRANCH} or the user's checkout`) && p.includes(`Your writes go in ${TW}, the task temp root`), `${label}: write fence names the task worktree and temp root, and keeps writes out of the integration worktree`, p.slice(-500))
    }
    check(/## Where you write/.test(implementerTemplate) && /Never write into the integration worktree or the user's checkout/.test(implementerTemplate) && /This applies to the fix pass too/.test(implementerTemplate), 'implementer template carries the write fence, fix pass included')
    check(/The only files you write are \[DIFF_FILE\]/.test(reviewerTemplate), 'reviewer template limits its writes to the package and review files')
  }

  scenario('Merge: ledger line renders the gate-less shape on both the success and blocker paths')
  {
    const ok = await run({ args: liveArgs(), canned: oneTaskCanned({ 'merge:bd-101': { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, head: SHA('b'), mergeBase: SHA('a'), rebaseConflictFiles: 2 } }) })
    assertNoThrow(ok)
    const okLine = taskLedgerLine(ok.trace, 'bd-101', /^Merge: /)
    check(okLine === 'Merge: bd-101 — rebase conflict: 2 files · seam-review none · check none', 'success line: id, conflict count, no seam review, no gate field', okLine)
    const fail = await run({ args: liveArgs(), canned: oneTaskCanned({
      'merge:bd-101': { id: 'bd-101', merged: false, blockerBead: 'bd-108', rebaseConflictFiles: 3 },
      'triage:bd-101': { decision: 'ESCALATE', detail: 'conflict resolution failed' },
      'notify:bd-101': { sent: true },
    }) })
    assertNoThrow(fail)
    const failLine = taskLedgerLine(fail.trace, 'bd-101', /^Merge: .*→ blocker$/)
    check(failLine === 'Merge: bd-101 — rebase conflict: 3 files · seam-review none · check none → blocker', 'failure line ends in → blocker, no gate field', failLine)
    check(JSON.stringify(fail.result?.escalated) === '["bd-101"]', 'the blocked task reaches the ordinary ESCALATE bucket')
  }

  scenario('metrics transport: empty after confirmed appends, malformed counts and unavailable Git stay qualified')
  {
    for (const text of ['', '# ledger-digest: 1 of 0 lines\nTask 1 (bd-101): complete, review clean', '# ledger-digest: 0 of 0 lines\nextra']) {
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({
        'read-ledger:finish': { text, reviewBase: SHA('a'), reviewHead: SHA('b') },
        'read-ledger:finish:retry': { text, reviewBase: SHA('a'), reviewHead: SHA('b') },
      }) })
      assertNoThrow(out)
      check(out.result?.metrics?.every(l => l.startsWith('Metrics: UNAVAILABLE') && l.includes('this invocation only: completed 1')), 'lost or invalid transport never supplies zero run totals', JSON.stringify(out.result?.metrics))
      check(['empty-unexplained','malformed','truncated'].includes(out.result?.metricsEvidence?.ledger?.status), 'ledger availability is an explicit source fact')
      check(out.result?.reviewPath?.endsWith('.md'), 'independent review capture survives unavailable ledger transport')
    }
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'read-ledger:finish': {
      text: 'Merge: bd-101 — rebase clean · seam-review none · check none', landed: [], landedError: 'git lookup failed', reviewBase: SHA('a'), reviewHead: SHA('b'),
    } }) })
    check(out.result?.metrics?.[0].includes('merges 1') && out.result?.metricsEvidence?.gaps.some(g => g.includes('git lookup failed')), 'failed Git lookup preserves supported ledger count and adds independent gap', JSON.stringify(out.result?.metricsEvidence))
  }

  scenario('ledger retries retain independent Git and coherent review observations')
  {
    // Catches whole-response replacement, an error masking retained success, and
    // combining reviewBase/reviewHead from separate failed captures.
    const goodLedger = '# ledger-digest: 1 of 1 lines\nTask 1 (bd-101): complete, review clean'
    const badLedger = '# ledger-status: unreadable'
    const gitOK = {landed:['task-bd-999 '+SHA('c')+' '+SHA('d')]}
    const gitFail = {landedError:'Git attempt failed'}
    const reviewOK = {reviewBase:SHA('c'),reviewHead:SHA('d')}
    const reviewFail = {reviewError:'review capture attempt failed'}
    for (const [name, retryText, firstGit, retryGit, firstReview, retryReview] of [
      ['ledger recovers; first Git and review succeed', goodLedger, gitOK, gitFail, reviewOK, reviewFail],
      ['ledger stays unavailable; first Git and review succeed', badLedger, gitOK, gitFail, reviewOK, reviewFail],
      ['Git recovers while review fails on retry', goodLedger, gitFail, gitOK, reviewOK, reviewFail],
      ['review recovers while Git fails on retry', goodLedger, gitOK, gitFail, reviewFail, reviewOK],
      ['both independent sources recover with unavailable ledger', badLedger, gitFail, gitOK, reviewFail, reviewOK],
    ]) {
      const out = await run({args:liveArgs(),canned:oneTaskCanned({
        'read-ledger:finish':{text:badLedger,...firstGit,...firstReview},
        'read-ledger:finish:retry':{text:retryText,...retryGit,...retryReview},
      })})
      assertNoThrow(out)
      const ev = out.result?.metricsEvidence
      check(ev?.git?.status === 'observed' && JSON.stringify(ev.git.ids) === '["bd-999"]', name+': successful Git source survives without a failed attempt error', JSON.stringify(ev))
      const review = promptOf(out.trace, 'final-review') || ''
      check(review.includes('Captured source: base '+SHA('c')+', head '+SHA('d')), name+': final review uses the complete successful capture')
      check(ev?.gaps.some(g=>g.includes('Git attempt failed')) && ev?.gaps.some(g=>g.includes('review capture attempt failed')) && ev?.gaps.some(g=>g.includes('read-ledger:finish') && g.includes('unreadable')), name+': failed source attempts remain qualified gaps', JSON.stringify(ev?.gaps))
      check(ev?.ledger?.status === (retryText === goodLedger ? 'valid' : 'unreadable'), name+': ledger status remains independent')
      check(out.counts['read-ledger:finish'] === 1 && out.counts['read-ledger:finish:retry'] === 1, name+': retry remains bounded')
    }
    for (const [name, firstReview, retryReview, wantReview] of [
      ['opposite half pairs', {reviewBase:SHA('a')}, {reviewHead:SHA('b')}, false],
      ['partial retry after complete capture', reviewOK, {reviewHead:SHA('b')}, true],
      ['complete retry after partial capture', {reviewBase:SHA('a')}, reviewOK, true],
    ]) {
      const out = await run({args:liveArgs(),canned:oneTaskCanned({
        'read-ledger:finish':{text:badLedger,...gitOK,...firstReview},
        'read-ledger:finish:retry':{text:badLedger,...gitOK,...retryReview},
      })})
      assertNoThrow(out)
      const review = promptOf(out.trace, 'final-review')
      check(wantReview ? review?.includes('Captured source: base '+SHA('c')+', head '+SHA('d')) : !review && out.result?.review.includes('captured source commits unavailable'), name+': no mixed-attempt review pair', review)
    }
    const empty = await run({args:liveArgs(),canned:oneTaskCanned({
      'read-ledger:finish':{text:badLedger,landed:[],...reviewOK},
      'read-ledger:finish:retry':null,
    })})
    assertNoThrow(empty)
    check(empty.result?.metricsEvidence?.git?.status === 'observed' && JSON.stringify(empty.result.metricsEvidence.git.ids) === '[]', 'null retry retains successful empty Git observation')
    check((promptOf(empty.trace, 'final-review') || '').includes('Captured source: base '+SHA('c')+', head '+SHA('d')), 'null retry retains coherent review capture')
  }

  scenario('metrics partial sources retain known durable fix history and source gaps')
  {
    const fix = {version:1,id:'bd-101',kind:'fix',operation:'record',reason:'review fix result',evidence:['review.md','fix.md'],data:{phase:'review',outcome:'FIXED',base:SHA('a'),head:SHA('b')}}
    const out = await run({args:liveArgs(),canned:oneTaskCanned({
      'read-ledger':{text:'Recovery: '+JSON.stringify(fix)},
      'read-ledger:finish':{text:'# ledger-status: unreadable',landed:['task-bd-101 '+SHA('b')+' '+SHA('c')],reviewBase:SHA('a'),reviewHead:SHA('b')},
      'read-ledger:finish:retry':{text:'# ledger-status: unreadable',landed:['task-bd-101 '+SHA('b')+' '+SHA('c')],reviewBase:SHA('a'),reviewHead:SHA('b')},
    })})
    assertNoThrow(out)
    check(out.result?.metricsEvidence?.fixHistory?.fixed === 1 && out.result?.metricsEvidence?.fixHistory?.scope.includes('partial'), 'known durable fix history survives unavailable Finish ledger', JSON.stringify(out.result?.metricsEvidence))
    check(out.result?.metricsEvidence?.git?.ids.includes('bd-101') && out.result?.metricsEvidence?.gaps.some(g=>g.includes('run-wide ledger')), 'independent Git result survives with run-total gap')
    console.log('  partial metrics fixture: '+JSON.stringify({metrics:out.result?.metrics,evidence:out.result?.metricsEvidence}))
  }

  scenario('metrics identities: latest completions, historical fixes, unique landings and concrete set differences')
  {
    const fix = { version:1, id:'bd-101', kind:'fix', operation:'record', reason:'review fix result', evidence:['review.md','task.md'], data:{phase:'review',outcome:'FIXED',base:SHA('a'),head:SHA('b')} }
    const text = [
      'Merge: bd-101 — rebase clean · seam-review none · check none',
      'Merge: bd-101 — rebase clean · seam-review none · check none',
      'baseAbsorbed: merge-base-123',
      'Launch: execution-mechanism Workflow (normal selection)',
      'Task 1 (bd-101): complete, fix pass',
      'Recovery: ' + JSON.stringify(fix), 'Recovery: ' + JSON.stringify(fix),
      'Recovery: ' + JSON.stringify({...fix,version:2}),
      'Recovery gap: 99 progress.md',
      'Task 1 (bd-101): complete, review clean',
    ].join('\n')
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'read-ledger:finish': {text, landed:['task-bd-999 '+SHA('c')+' '+SHA('d')], reviewBase:SHA('a'),reviewHead:SHA('b')} }) })
    assertNoThrow(out)
    check(out.result?.metrics?.[0].startsWith('Metrics: merges 1 '), 'duplicate ledger lines and base absorption supply one task landing', JSON.stringify(out.result?.metrics))
    check(out.result?.metrics?.[1].includes('review clean 1 · after fix pass 0'), 'latest clean attempt is classified once')
    check(out.result?.metricsEvidence?.fixHistory?.fixed === 1, 'duplicate durable fix records retain one supported historical attempt')
    check(out.result?.metricsEvidence?.gaps.some(g=>g.includes('unsupported recovery version')) && out.result?.metricsEvidence?.gaps.some(g=>g.includes('Recovery gap: 99')), 'Finish-only unsupported and oversized recovery facts remain explicit gaps')
    check(out.result?.metricsEvidence?.discrepancies?.gitOnly?.includes('bd-999') && out.result?.metricsEvidence?.discrepancies?.ledgerOnlyGit?.includes('bd-101'), 'equal-sized ledger/Git sets expose actual distinct IDs', JSON.stringify(out.result?.metricsEvidence))
    check(out.result?.metrics?.[3].includes('git-only [bd-999]') && out.result?.metrics?.[3].includes('ledger-only-git [bd-101]'), 'human Metrics carries discrepant IDs before interpretation')
    console.log('  discrepant metrics fixture: '+JSON.stringify({metrics:out.result?.metrics,evidence:out.result?.metricsEvidence}))
  }

  // ===== 11. Finish Metrics =====
  scenario('Metrics: one read-ledger:finish and ONE ledger-append:metrics carrying four lines, before final-review')
  {
    const out = await run({ args: liveArgs(), canned: manyTaskCanned(['bd-101', 'bd-102']) })
    assertNoThrow(out)
    check(out.counts['read-ledger:finish'] === 1 && out.counts['ledger-append:metrics'] === 1, 'exactly one re-read and one Metrics append')
    const idx = label => out.trace.findIndex(t => t.label === label)
    check(idx('ledger-append:metrics') !== -1 && idx('ledger-append:metrics') < idx('final-review'), 'Metrics precede the final review')
    check(extractLedgerLines(promptOf(out.trace, 'ledger-append:metrics')).length === 5, 'four Metrics lines and the Final review: line in the one dispatch')
    assertBucketsDisjoint(out.result)
  }

  scenario('Metrics arithmetic against a known ledger: merges, completion kinds, fix-pass outcomes, ledger-check')
  {
    const knownLedger = [
      `# SDD ledger — plan: ${EPIC}-plan.md`,
      'Merge: bd-101 — rebase clean · seam-review none · check fail→fixed',
      'Merge: bd-102 — rebase conflict: 3 files · seam-review fixed · check pass',
      'Merge: bd-103 — rebase conflict: 2 files · seam-review cleared · check fail → blocker',
      'Merge: bd-104 — rebase conflict: 1 files · seam-review none · check none → auth-refused',
      'Task 1 (bd-101): complete (commits aaaaaaa..bbbbbbb, review clean)',
      'Task 2 (bd-102): fix pass FIXED (finding A; commits ccccccc..ddddddd)',
      'Task 2 (bd-102): complete (commits aaaaaaa..eeeeeee, fix pass)',
      'Task 5 (bd-105): fix pass FIXED (finding B; commits ccccccc..ddddddd)',
      'Task 5 (bd-105): complete (commits aaaaaaa..fffffff, fix pass, 1 parked — reason: plan-mandated — finding: B)',
      'Task 6 (bd-106): fix pass BLOCKED (finding C)',
      'Task 6 (bd-106): fix pass FIXED (finding C; commits ccccccc..ddddddd)',
      'Task 7 (bd-107): complete (already merged into epic-bd-100-integration before this re-entry — bead closed, no new review)',
      'Task 8 (bd-108): minor (deferred): naming',
      'Task 9 (bd-109): stacked on bd-101 (dispatched at implementation-done)',
      'Task 10 (bd-110): cancelled (parent bd-106 blocked)',
      'Detector: round 1 — 2 ready · topped-up 0 · cap 4 · peak in-flight 2 · top-up queries 0/40',
    ].join('\n')
    const out = await run({ args: liveArgs(), canned: manyTaskCanned(['bd-101', 'bd-102'], { 'read-ledger:finish': { reviewBase: SHA('a'), reviewHead: SHA('b'), text: knownLedger } }) })
    assertNoThrow(out)
    const lines = extractLedgerLines(promptOf(out.trace, 'ledger-append:metrics')).filter(l => l.startsWith('Metrics:'))
    check(lines[0] === 'Metrics: merges 2 · merge-failed 2 · rebase-conflicts 3 · seam-reviews 2 (fixed 1) · check-fails 2 (fixed 1)', 'line 1: success-path merges only; conflicts, seam reviews and check failures on both paths', lines[0])
    check(lines[1] === 'Metrics: completions — review clean 1 · after fix pass 2 · parked 1 · re-entry closes 1 · dispatched early 1 · cancelled 1', 'line 2: completion kinds (parked counted within fix pass), early dispatches and cancellations', lines[1])
    check(lines[2].startsWith('Metrics: fix-pass — entered 4 · FIXED 3 · BLOCKED 1 (legacy event lines); durable attempts 0 · historical FIXED 0'), 'line 3: every fix-pass line counted, a retried task twice', lines[2])
    check(lines[3].startsWith('Metrics: ledger-check landed≠completed: 3 vs 2 — ledger-only [bd-107] · completed-only []'), "line 4: landed ids (2 merges + 1 re-entry close) vs this run's completed.size (2), with the actual differing IDs", lines[3])
    const reentryLedger = ['Merge: bd-101 — rebase clean · seam-review none · check none', 'Task 2 (bd-102): complete (already merged into epic-bd-100-integration before this re-entry — bead closed, no new review)'].join('\n')
    const ok = await run({ args: liveArgs(), canned: manyTaskCanned(['bd-101', 'bd-102'], { 'read-ledger:finish': { reviewBase: SHA('a'), reviewHead: SHA('b'), text: reentryLedger } }) })
    check(extractLedgerLines(promptOf(ok.trace, 'ledger-append:metrics'))[3].startsWith('Metrics: ledger-check ok · append-failed 0 · append-retried 0'), 'a re-entry close (no Merge: line) counts as landed: no false mismatch')
    const empty = await run({ args: liveArgs(), canned: manyTaskCanned(['bd-101', 'bd-102'], { 'read-ledger:finish': { reviewBase: SHA('a'), reviewHead: SHA('b'), text: '# ledger-digest: 0 of 5 lines' } }) })
    check(extractLedgerLines(promptOf(empty.trace, 'ledger-append:metrics'))[3].includes('METRICS INVALID'), 'a read with no landing lines while tasks completed is flagged METRICS INVALID')
    check(JSON.stringify(out.result?.metrics) === JSON.stringify(lines), 'the return carries exactly those four lines, in order', JSON.stringify(out.result?.metrics))
  }

  // ===== 12. early unblock and graph readiness =====
  // `graphCanned(rows)`: manyTaskCanned over the given rows, with the planner's deps/opaque columns
  // on the mapping and NO bd-ready-topup answer — in graph mode the top-up must not run.
  function graphCanned(rows, overrides = {}) {
    const ids = rows.map(r => r.id)
    const c = manyTaskCanned(ids, {
      'plan': { planPath: PLANPATH, mapping: rows.map((r, i) => ({ n: i + 1, id: r.id, files: [`src/f${i}.js`], deps: r.deps ?? [], opaque: r.opaque ?? false })) },
      ...overrides,
    })
    if (!('bd-ready-topup' in overrides)) delete c['bd-ready-topup']
    for (const id of ids) {
      if (!(`review-bead:${id}` in c)) c[`review-bead:${id}`] = { reviewBead: `${id}-rv`, implClosed: true, created: true }
      c[`impl:${id}`] = c[`impl:${id}`] ?? tick({ id, status: 'IMPLEMENTED', base: SHA('a'), files: [], head: SHA('c') })
    }
    return c
  }
  const at = (out, label) => out.trace.findIndex(t => t.label === label)
  const lastAt = (out, label) => out.trace.map(t => t.label).lastIndexOf(label)

  scenario('admission: a merge hold established during a capacity wait rejects queued work')
  {
    const canned = graphCanned([{ id: 'bd-101' }, { id: 'bd-102' }, { id: 'bd-103' }], {
      'plan': { planPath: PLANPATH, mapping: [
        { n: 1, id: 'bd-101', files: ['a'], deps: [] },
        { n: 2, id: 'bd-102', files: ['hot'], deps: [] },
        { n: 3, id: 'bd-103', files: ['hot'], deps: [] },
      ] },
      'impl:bd-102': async ctx => { await ctx.waitFor('merge:bd-101'); return await tick({ status: 'IMPLEMENTED', base: SHA('a'), head: SHA('c') })() },
      'merge:bd-101': { merged: false, dirty: ['M caller-file'] },
    })
    const out = await run({ args: liveArgs({ config: cfg({ concurrency: 2, hotFileCap: 1 }) }), canned })
    assertNoThrow(out)
    check(out.result?.stopReason === 'integration-blocked' && !out.counts['impl:bd-103'], 'queued consumer is not implemented after the hold', JSON.stringify(out.counts))
    check(!out.counts['review:bd-103'] && !out.counts['fix:bd-103'] && !out.counts['merge:bd-103'] && !taskLedgerLines(out.trace, 'bd-103').length, 'rejected reservation creates no attempt outcome')
    check(out.logs.some(l => l.includes('bd-103: admission held')), 'rejection records its admission reason')
  }

  scenario('admission: fresh external hold rejects a queued consumer and releases capacity to unrelated work')
  {
    let readyToRelease
    const released = new Promise(resolve => { readyToRelease = resolve })
    const canned = graphCanned([{ id: 'bd-101' }, { id: 'bd-102', deps: ['external-review'] }, { id: 'bd-103' }], {
      'bd-ready': [{ ids: ['bd-101', 'bd-102', 'bd-103'] }, { ids: [] }],
      'impl:bd-101': async () => { readyToRelease(); return { status: 'IMPLEMENTED', base: SHA('a'), head: SHA('c') } },
      'bd-ready-topup': async () => { await released; return { ids: ['bd-103'], observations: [{ id: 'external-review', status: 'open', kind: 'review' }] } },
    })
    const out = await run({ args: liveArgs({ config: cfg({ concurrency: 1 }) }), canned })
    assertNoThrow(out)
    check(!out.counts['impl:bd-102'] && out.counts['impl:bd-103'] === 1 && out.result?.completed.includes('bd-103'), 'post-wait tracker hold prevents implementation and the next reservation acquires its released slot', JSON.stringify(out.counts))
    check(out.logs.some(l => l.includes('bd-102: admission held') && l.includes('external-review: open')), 'fresh external hold identifies the affected dependency')
    check(!taskLedgerLines(out.trace, 'bd-102').length, 'a rejected external admission leaves no implementation attempt ledger entry')
  }

  scenario('external readiness: closed reviews release consumers during an unrelated long implementation')
  {
    let ticks = 0
    const pendingTimers = new Set()
    const readinessTimers = {
      setTimeout(fn) { const token = { cancelled: false }; pendingTimers.add(token); setImmediate(() => { pendingTimers.delete(token); if (!token.cancelled) { ticks++; fn() } }); return token },
      clearTimeout(token) { token.cancelled = true; pendingTimers.delete(token) },
    }
    const canned = graphCanned([{ id: 'bd-101' }, { id: 'bd-102', deps: ['review-external'] }, { id: 'bd-103', deps: ['human-gate'] }, { id: 'bd-104', deps: ['blocker-external'] }, { id: 'bd-105', deps: ['missing-review'] }], {
      'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }],
      'impl:bd-101': async ctx => { await ctx.waitFor('impl:bd-102'); return { status: 'IMPLEMENTED', base: SHA('a'), head: SHA('c') } },
      'bd-ready-topup': [
        { ids: [], observations: [{ id: 'review-external', status: 'open', kind: 'review' }, { id: 'human-gate', status: 'open', kind: 'gate' }, { id: 'blocker-external', status: 'open', kind: 'blocker' }, { id: 'missing-review', error: 'tracker unavailable' }] },
        { ids: [], observations: [{ id: 'review-external', status: 'closed', kind: 'review' }, { id: 'human-gate', status: 'open', kind: 'gate' }, { id: 'blocker-external', status: 'open', kind: 'blocker' }, { id: 'missing-review', error: 'tracker unavailable' }] },
      ],
    })
    const out = await run({ args: liveArgs({ config: cfg({ concurrency: 2, topUpQueryCap: 4 }) }), canned, readinessTimers, timeoutMs: 1000 })
    assertNoThrow(out)
    check(out.counts['impl:bd-102'] === 1 && at(out, 'impl:bd-102') < at(out, 'review:bd-101'), 'external review closure releases its consumer before the long task finishes', JSON.stringify(out.counts))
    check(!out.counts['impl:bd-103'] && !out.counts['impl:bd-104'] && !out.counts['impl:bd-105'], 'open human gate, open blocker and failed lookup keep only their consumers held')
    check(out.logs.some(l => l.includes('missing-review') && l.includes('tracker unavailable')), 'lookup failure retains an explicit per-task reason')
    check(out.counts['bd-ready-topup'] <= 4 && ticks > 0 && pendingTimers.size === 0, 'in-flight refresh is bounded and its timer is cancelled at quiescence')
    const prompt = promptOf(out.trace, 'bd-ready-topup') ?? ''
    check(prompt.includes('bd show') && prompt.includes('observations') && prompt.includes('relationship'), 'mechanical refresh asks for authoritative dependency status and meaning')
    check(!out.result?.completed.includes('review-external'), 'external closure is independent of the local implementation-completion set')
  }

  scenario('early unblock: a dependent dispatches at its parent\'s implementation, cut on the parent\'s branch, and merges after it')
  {
    const canned = graphCanned([{ id: 'bd-101' }, { id: 'bd-102', deps: ['bd-101'] }], {
      'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }],
      // the parent's review finishes only once the dependent is already implementing
      'review:bd-101': async ctx => { await ctx.waitFor('impl:bd-102'); return { id: 'bd-101', status: 'CLEAN' } },
      'review-bead:bd-101': { reviewBead: 'bd-150', implClosed: true, created: true },
      'impl:bd-102': tick({ id: 'bd-102', status: 'IMPLEMENTED', base: SHA('e'), files: [], head: SHA('c'), stacked: true }),
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(JSON.stringify([...(out.result?.completed ?? [])].sort()) === '["bd-101","bd-102"]', 'both completed in one working round', JSON.stringify(out.result))
    check(out.counts['bd-ready'] === 2 && !out.counts['bd-ready-topup'], 'no bd-ready-topup: the dependent came from the graph', JSON.stringify(out.counts))
    check(!out.counts['edge-audit:1'] && !(out.result?.slowness ?? []).some(x => x.includes('graph-bound')), 'a two-deep graph under a cap of 4 is not graph-bound: no early audit')
    check(out.counts['review-bead:bd-101'] === 1 && !out.counts['review-bead:bd-102'], 'the parent (it has a dependent) is split once; the leaf dependent is not')
    check(promptOf(out.trace, 'review-bead:bd-101')?.includes(`bash ${SKILLS}/super-code/scripts/review-bead split bd-101`), 'the split is a script echo of review-bead split', promptOf(out.trace, 'review-bead:bd-101'))
    check(at(out, 'impl:bd-102') > at(out, 'impl:bd-101') && at(out, 'impl:bd-102') < at(out, 'merge:bd-101'), 'the dependent is briefed after the parent\'s implementation and before its merge')
    const brief = promptOf(out.trace, 'impl:bd-102') ?? ''
    check(brief.includes('git merge --no-ff -m "stack: bd-101" task-bd-101') && /STACK_CONFLICT/.test(brief), 'the dependent\'s brief merges the parent\'s branch into its fresh worktree, with a stack-conflict exit', brief)
    check((promptOf(out.trace, 'impl:bd-102') ?? '').includes('cut with the branches of bd-101 merged in'), 'the dependent\'s implementer is told it builds on the unmerged parent')
    check(at(out, 'merge:bd-102') > at(out, 'merge:bd-101') && out.maxOpen.merge === 1, 'the dependent merges only after its parent merged; single-flight held')
    const mergeChild = promptOf(out.trace, 'merge:bd-102') ?? ''
    check(mergeChild.includes(`git rebase --onto ${BRANCH} ${SHA('e')} task-bd-102`) && /fix passes changed/.test(mergeChild), 'the dependent rebases only its own commits (--onto from its stacked base), and its seam list covers the parent\'s fix pass', mergeChild)
    check((promptOf(out.trace, 'merge:bd-101') ?? '').includes('`bd close bd-101` (a no-op if it is already closed), then `bd close bd-150`'), 'the parent\'s merge closes its task bead, then its review bead')
    const parentMerge = promptOf(out.trace, 'merge:bd-101') ?? '', childMerge = promptOf(out.trace, 'merge:bd-102') ?? ''
    check(parentMerge.includes(`bash ${SKILLS}/super-code/scripts/remove-task-worktree --keep-branch `) && parentMerge.includes(' task-bd-101 ' + BRANCH) && /CLEANUP, only after the merge is committed/.test(parentMerge), 'the stack parent\'s merge removes its worktree but keeps its branch (a dependent may still merge it by name)', parentMerge)
    check(childMerge.includes(`bash ${SKILLS}/super-code/scripts/remove-task-worktree `) && !childMerge.includes('--keep-branch') && childMerge.includes('`Cleanup: bd-102 — '), 'the leaf dependent\'s merge removes its worktree and branch, and records a Cleanup: ledger line', childMerge)
    check((promptOf(out.trace, 'worktree-sweep') ?? '').includes('remove-task-worktree --sweep ') && (promptOf(out.trace, 'worktree-sweep') ?? '').endsWith && /--sweep --tmp \/tmp\/sp-[0-9a-f]{8} \S+ \S+ task-bd-101/.test(promptOf(out.trace, 'worktree-sweep') ?? ''), 'the Finish sweep is handed the split parent\'s kept branch to delete with -d', promptOf(out.trace, 'worktree-sweep'))
    check(taskLedgerLines(out.trace, 'bd-102').includes('Task 2 (bd-102): stacked on bd-101 (dispatched at implementation-done)'), 'the dependent\'s ledger flush carries its stacked-on line', JSON.stringify(taskLedgerLines(out.trace, 'bd-102')))
    check(out.logs.some(l => /parallelism: 1 ready · topped-up 1 · .* · stacked 1/.test(l)), 'the detector counts the graph dispatch and names the stacked one')
    assertBucketsDisjoint(out.result)
  }

  scenario('process cleanup: task dispatches carry the temp-state rule and leak check, processes stop before a bead closes, and Finish sweeps and reports them')
  {
    const WTR = `.worktrees/${BRANCH}/.worktrees`
    const STOP = `bash ${SKILLS}/super-code/scripts/stop-run-processes`
    const RUN = '/abs/run-dir'
    const out = await run({ args: liveArgs({ processRoots: [RUN, 'relative/ignored'] }), canned: oneTaskCanned({ 'worktree-sweep': { lines: [], processLines: [`stopped: 4242 herdr server — env HOME=${WTR}/x--task-bd-101/.tmp/home`, `survived: 4343 stuck-daemon — args/env`] } }) })
    assertNoThrow(out)
    const impl = promptOf(out.trace, 'impl:bd-101') ?? ''
    check(/TMPDIR=\/tmp\/sp-[0-9a-f]{8}\/bd-101;/.test(impl) && /keep test temp state under the task temp root/.test(impl) && new RegExp(`${STOP} --check \\S+ /tmp/sp-[0-9a-f]{8}/bd-101`).test(impl) && /Test hygiene/.test(impl) && /tail -f/.test(impl), 'the implementer is given the short per-task temp root, the post-test leak check, and the stop-before-return rule', impl)
    const m = promptOf(out.trace, 'merge:bd-101') ?? ''
    const stopAt = m.indexOf(`${STOP} `), closeAt = m.indexOf('`bd close bd-101`'), cleanAt = m.indexOf('CLEANUP')
    check(/remove-task-worktree --tmp \/tmp\/sp-[0-9a-f]{8}\/bd-101 /.test(m), 'the merge cleanup removes the task\'s temp root with its worktree', m)
    check(stopAt !== -1 && closeAt !== -1 && stopAt < closeAt && closeAt < cleanAt, 'the merge agent stops the task\'s processes before closing its bead, and removes the worktree after', m)
    const sw = promptOf(out.trace, 'worktree-sweep') ?? ''
    check(new RegExp(`${STOP} ${WTR} \\.worktrees/${BRANCH}/\\.superpowers/sdd/${EPIC}-plan/tmp /tmp/sp-[0-9a-f]{8} ${RUN}`).test(sw) && !sw.includes('relative/ignored') && /Process sweep: <N> stopped · <M> survived/.test(sw), 'the Finish sweep stops processes under the task worktrees, the run temp roots and the caller\'s absolute processRoots, and writes the Process sweep ledger line', sw)
    check(JSON.stringify(out.result?.processSweep) === JSON.stringify({ stopped: [`4242 herdr server — env HOME=${WTR}/x--task-bd-101/.tmp/home`], survived: ['4343 stuck-daemon — args/env'], unknown: [], kept: [] }), 'processSweep returns what was stopped and what survived', JSON.stringify(out.result?.processSweep))
    const out2 = await run({ args: liveArgs(), canned: oneTaskCanned({ 'worktree-sweep': null }) })
    check(/^PROCESS SWEEP UNAVAILABLE/.test(out2.result?.processSweep?.unknown?.[0] ?? ''), 'a null sweep reports the process sweep as unavailable, never as nothing left', JSON.stringify(out2.result?.processSweep))
  }

  scenario('cleanup result propagation: landed code coexists with survivors, unknowns and deliberately retained resources')
  {
    const resource = '/abs/task-worktree', tmp = '/tmp/sp-aabbccdd/task'
    for (const [name, sweep, expected] of [
      ['verified', { lines: [`removed: ${resource}`, `removed: ${tmp}`], processLines: ['stopped: 990001 fixture — cwd /abs/task-worktree'] }, 'stopped'],
      ['survivor', { lines: [`kept: ${resource} — process cleanup incomplete (exit 3)`, `kept: ${tmp} — process cleanup incomplete (exit 3)`], processLines: ['survived: 990001 fixture — cwd /abs/task-worktree'] }, 'survived'],
      ['unknown', { lines: [`unknown: ${resource} — lsof discovery denied`, `kept: ${resource} — process cleanup incomplete (exit 4)`, `kept: ${tmp} — process cleanup incomplete (exit 4)`], processLines: [`unknown: ${resource} — lsof discovery denied`] }, 'unknown'],
      ['interactive', { lines: [`kept: ${resource} — process cleanup incomplete (exit 3)`, `kept: ${tmp} — process cleanup incomplete (exit 3)`], processLines: ['kept: 990001 fixture — interactive terminal'] }, 'kept'],
      ['missing-process-lines', { lines: [] }, 'unknown'],
      ['script-error', { lines: [], processLines: [], scriptError: 'stop-run-processes exit 9: unavailable' }, 'unknown'],
      ['unavailable', null, 'unknown'],
    ]) {
      const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'worktree-sweep': sweep }) })
      assertNoThrow(out)
      check(out.result?.completed.includes('bd-101') && !out.result?.stalled, `${name}: completed code delivery remains independent of cleanup`, JSON.stringify(out.result))
      check(out.result?.processSweep?.[expected]?.length > 0, `${name}: the cleanup outcome reaches its own result array`, JSON.stringify(out.result?.processSweep))
      if (['survivor', 'unknown', 'interactive'].includes(name)) check(out.result?.worktreesKept.some(l => l.startsWith(resource)) && out.result?.worktreesKept.some(l => l.startsWith(tmp)), `${name}: worktree and temp paths reach Remaining sources`, JSON.stringify(out.result?.worktreesKept))
      if (name === 'verified') check(out.result?.worktreesKept.length === 0 && ['survived', 'unknown', 'kept'].every(k => out.result?.processSweep?.[k]?.length === 0), 'verified cleanup has no outstanding process or resource obligations', JSON.stringify(out.result?.processSweep))
      if (['script-error', 'unavailable'].includes(name)) check(out.result?.processSweep?.survived?.length === 0 && out.result?.worktreesKept.length > 0, `${name}: unavailable inspection is unknown rather than an invented survivor`, JSON.stringify(out.result))
    }
  }

  scenario('worktree cleanup: the Finish sweep runs remove-task-worktree --sweep, never forces, and returns what it kept')
  {
    const WTR = `.worktrees/${BRANCH}/.worktrees`  // the derived task-worktree root (no integrationWorktree passed)
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'worktree-sweep': { lines: [`removed: ${WTR}/x--task-bd-9`, `kept: ${WTR}/x--task-bd-7 — uncommitted or untracked changes`] } }) })
    assertNoThrow(out)
    const p = promptOf(out.trace, 'worktree-sweep') ?? ''
    check(out.counts['worktree-sweep'] === 1 && new RegExp(`bash ${SKILLS}/super-code/scripts/remove-task-worktree --sweep --tmp /tmp/sp-[0-9a-f]{8} ${WTR} ${BRANCH}`).test(p), 'one Finish sweep over the task-worktree root', p)
    check(/never remove anything yourself or force/.test(p) && /Exit 0 and exit 3 are both normal/.test(p), 'the sweep agent is told never to force, and that exit 3 (kept) is normal', p)
    check(JSON.stringify(out.result?.worktreesKept) === JSON.stringify([`${WTR}/x--task-bd-7 — uncommitted or untracked changes`]), 'the dirty worktree is kept and returned in worktreesKept', JSON.stringify(out.result?.worktreesKept))
    const out2 = await run({ args: liveArgs(), canned: oneTaskCanned({ 'worktree-sweep': null }) })
    check(/^WORKTREE SWEEP UNAVAILABLE/.test(out2.result?.worktreesKept?.[0] ?? ''), 'a null sweep is reported as unavailable, never as nothing kept', JSON.stringify(out2.result?.worktreesKept))
    const m = promptOf(out.trace, 'merge:bd-101') ?? ''
    check(m.indexOf('CLEANUP') > m.indexOf('Once the merge is committed') && /never force it/.test(m), 'the merge agent cleans up only after the merge and bead close, never forcing', m)
  }

  scenario('round-1 planning split: the ready ids are planned first and start at once; the rest of the tree is mapped beside them and its rows dispatch from the graph')
  {
    const canned = graphCanned([{ id: 'bd-101' }, { id: 'bd-102', deps: ['bd-101'] }], {
      'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }],
      'plan': { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: ['src/f0.js'], deps: [], opaque: false }] },
      // the second planner returns only once the first task is already implementing
      'plan-rest': async ctx => { await ctx.waitFor('impl:bd-101'); return { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: ['src/f0.js'], deps: [], opaque: false }, { n: 2, id: 'bd-102', files: ['src/f1.js'], deps: ['bd-101'], opaque: false }] } },
      'review:bd-101': async ctx => { await ctx.waitFor('impl:bd-102'); return { id: 'bd-101', status: 'CLEAN' } },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(out.counts['plan'] === 1 && out.counts['plan-rest'] === 1, 'one ready-only planner, one rest-of-tree planner', JSON.stringify(out.counts))
    check(/plan ONLY the confirmed-ready ids/.test(promptOf(out.trace, 'plan') ?? ''), 'the first planner plans only the ready ids', promptOf(out.trace, 'plan'))
    const rest = promptOf(out.trace, 'plan-rest') ?? ''
    check(/READY AND BLOCKED descendant/.test(rest) && /APPENDING only/.test(rest) && /Never rewrite, reorder or renumber/.test(rest), 'the second planner walks the whole tree and only appends', rest)
    check(at(out, 'plan-rest') < at(out, 'review:bd-101'), 'the second planner runs beside the first task, not before it')
    check(JSON.stringify([...(out.result?.completed ?? [])].sort()) === '["bd-101","bd-102"]', 'the row the second planner mapped completes in the same round', JSON.stringify(out.result))
    check(out.counts['review-bead:bd-101'] === 1 && at(out, 'impl:bd-102') < at(out, 'merge:bd-101'), 'bd-101 is split once its dependent is mapped, and the dependent starts before bd-101 merges')
    check(out.logs.some(l => l.includes('plan-rest: 1 more bead(s) mapped')), 'the merge is logged')
    assertBucketsDisjoint(out.result)
  }

  const R1 = { n: 1, id: 'bd-101', files: ['src/f0.js'], deps: [], opaque: false }
  const R2 = { n: 2, id: 'bd-102', files: ['src/f1.js'], deps: ['bd-101'], opaque: false }
  scenario('oversized: a plan-rest proposal cannot race a graph dispatch')
  {
    const canned = graphCanned([{ id: 'bd-101' }, { id: 'bd-102', deps: ['bd-101'] }, { id: 'bd-201' }, { id: 'bd-202' }], {
      'bd-ready': [{ ids: ['bd-101'] }, { ids: ['bd-201', 'bd-202'] }, { ids: [] }],
      'plan': [{ planPath: PLANPATH, mapping: [R1] },
        { planPath: PLANPATH, mapping: [R1, { n: 3, id: 'bd-201', files: ['src/b.js'], deps: [] }, { n: 4, id: 'bd-202', files: ['src/c.js'], deps: [] }] }],
      'plan-rest': { planPath: PLANPATH, mapping: [R1, R2], oversized: [OVERSIZED] },
      'split:bd-102': async ctx => { await ctx.waitFor('ledger:bd-101'); return { exit: 0, lines: ['split: bd-102 -> bd-201,bd-202'] } },
      'ledger-append:split:bd-102': { appended: true },
    })
    const out = await run({ args: liveArgs({ config: cfg({ earlyUnblock: false }) }), canned })
    assertNoThrow(out)
    check(!out.counts['impl:bd-102'] && out.counts['split:bd-102'] === 1, 'bd-102 is never dispatched while its split is pending; the split runs once', JSON.stringify(out.counts))
    check(JSON.stringify([...(out.result?.completed ?? [])].sort()) === '["bd-101","bd-201","bd-202"]', 'the sibling and both children land', JSON.stringify(out.result))
    record('oversized race guard', out)
  }

  scenario('oversized: a plan-rest proposal for an already-dispatched bead is ignored')
  {
    const canned = graphCanned([{ id: 'bd-101' }], {
      'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }],
      'plan': { planPath: PLANPATH, mapping: [R1] },
      'plan-rest': async ctx => { await ctx.waitFor('impl:bd-101'); return { planPath: PLANPATH, mapping: [R1], oversized: [{ ...OVERSIZED, id: 'bd-101' }] } },
      'review:bd-101': async ctx => { await ctx.waitFor('plan-rest'); await ctx.waitFor('plan-rest'); return { id: 'bd-101', status: 'CLEAN' } },
    })
    const out = await run({ args: liveArgs({ config: cfg({ earlyUnblock: false }) }), canned })
    assertNoThrow(out)
    check(!out.counts['split:bd-101'], 'no split dispatch for a bead already in this round', JSON.stringify(out.counts))
    check(out.logs.some(l => l.includes('oversized: bd-101 is already dispatched — proposal ignored; it proceeds unsplit')), 'the skip is logged', JSON.stringify(out.logs.filter(l => /oversized/.test(l))))
    check(JSON.stringify([...(out.result?.completed ?? [])]) === '["bd-101"]', 'bd-101 lands', JSON.stringify(out.result))
    record('oversized already dispatched', out)
  }

  scenario('oversized: exit 4 drops the row; bd readiness decides')
  {
    const mk = readyAfter => manyTaskCanned(['bd-101', 'bd-102'], {
      'bd-ready': [{ ids: ['bd-101', 'bd-102'] }, { ids: readyAfter }, { ids: [] }],
      'plan': [oversizedPlan(), { planPath: PLANPATH, mapping: [
        { n: 1, id: 'bd-101', files: ['src/a.js'], deps: [] }, { n: 2, id: 'bd-102', files: ['src/b.js', 'src/c.js'], deps: [] }] }],
      'split:bd-102': { exit: 4, lines: ['JQ_UNAVAILABLE: jq is not installed'] },
      'ledger-append:surface:1': { appended: true }, 'ledger-append:split-unconfirmed:bd-102': { appended: true } })
    const out = await run({ args: liveArgs({ config: cfg({ earlyUnblock: false }) }), canned: mk([]) })
    assertNoThrow(out)
    check(!out.counts['impl:bd-102'] && !out.counts['unplanned-blocker:bd-102'], 'a possibly-superseded original is never dispatched', JSON.stringify(out.counts))
    check(allLedger(out).includes('Split unconfirmed: bd-102 — exit 4 (by-hand path); bd readiness decides'), 'the ledger records the unconfirmed split', JSON.stringify(allLedger(out)))
    check(!(out.result?.escalated ?? []).includes('bd-102') && JSON.stringify([...(out.result?.completed ?? [])]) === '["bd-101"]', 'the run ends without escalating bd-102', JSON.stringify(out.result))
    check((promptOf(out.trace, 'split:bd-102') ?? '').includes('never report 4'), 'the split prompt tells the by-hand path to report a real outcome')
    record('oversized exit 4 empty', out)
    const out2 = await run({ args: liveArgs({ config: cfg({ earlyUnblock: false }) }), canned: mk(['bd-102']) })
    assertNoThrow(out2)
    check(out2.counts['split:bd-102'] === 1 && out2.counts['impl:bd-102'] === 1, 'bd ready returning it again: planned by the refill, no second split, implemented once', JSON.stringify(out2.counts))
    check(JSON.stringify([...(out2.result?.completed ?? [])].sort()) === '["bd-101","bd-102"]', 'it lands', JSON.stringify(out2.result))
    record('oversized exit 4 returns', out2)
  }

  scenario('round-1 planning split: a null second planner leaves the rest to later rounds; an ordinal clash drops the row')
  {
    const canned = graphCanned([{ id: 'bd-101' }, { id: 'bd-102', deps: ['bd-101'] }], {
      'bd-ready': [{ ids: ['bd-101'] }, { ids: ['bd-102'] }, { ids: [] }],
      'plan': [
        { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: ['src/f0.js'], deps: [], opaque: false }] },
        { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: ['src/f0.js'] }, { n: 2, id: 'bd-102', files: ['src/f1.js'] }] },
      ],
      'plan-rest': null,
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(out.logs.some(l => l.includes('plan-rest: the second planner returned null')), 'a null second planner is logged, not fatal')
    check(out.counts['plan'] === 2 && out.counts['plan-rest'] === 1 && /REFILL round/.test(out.trace.filter(t => t.label === 'plan')[1]?.prompt ?? ''), 'round 2 plans the newly-ready id as a refill; no second rest planner')
    check(JSON.stringify([...(out.result?.completed ?? [])].sort()) === '["bd-101","bd-102"]', 'both complete anyway', JSON.stringify(out.result))

    const clash = graphCanned([{ id: 'bd-101' }, { id: 'bd-102', deps: ['bd-101'] }], {
      'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }],
      'plan': { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: ['src/f0.js'], deps: [], opaque: false }] },
      'plan-rest': { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-102', files: ['src/f1.js'], deps: ['bd-101'], opaque: false }] },
    })
    const out2 = await run({ args: liveArgs(), canned: clash })
    assertNoThrow(out2)
    check(out2.logs.some(l => l.includes('bd-102 came back with ordinal 1, already bound to bd-101')) && !out2.counts['impl:bd-102'], 'a row whose ordinal is taken is dropped, never dispatched against another task\'s section')
  }

  scenario('early unblock: a parent BLOCKED at its fix pass cancels its stacked dependent, discards its worktree, and reopens the parent\'s task bead')
  {
    const canned = graphCanned([{ id: 'bd-101' }, { id: 'bd-102', deps: ['bd-101'] }], {
      'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }],
      'review:bd-101': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'wrong cache key' },
      'fix:bd-101': async ctx => { await ctx.waitFor('impl:bd-102'); return { id: 'bd-101', status: 'BLOCKED', blockerBead: 'bd-109', finding: 'needs a decision' } },
      // the dependent finishes implementing only after the parent's failure was handled
      'impl:bd-102': async ctx => { await ctx.waitFor('reopen:bd-101'); return { id: 'bd-102', status: 'IMPLEMENTED', base: SHA('a'), files: [], head: SHA('d') } },
      'reopen:bd-101': { reopened: ['bd-101'] },
      'discard:bd-102': { discarded: true, reopened: [] },
      'triage:bd-101': { decision: 'ESCALATE', detail: 'a human picks the cache key' },
      'notify:bd-101': { sent: true },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    const r = out.result
    check(JSON.stringify(r?.escalated) === '["bd-101"]' && r?.completed.length === 0 && !JSON.stringify(r).includes('bd-102'), 'the parent is escalated; the cancelled dependent is in no bucket (it re-enters when the parent resolves)', JSON.stringify(r))
    check(!out.trace.some(t => ['review:bd-102', 'merge:bd-102', 'triage:bd-102', 'notify:bd-102'].includes(t.label)), 'the dependent is never reviewed, merged, or escalated')
    check(out.counts['reopen:bd-101'] === 1 && (promptOf(out.trace, 'reopen:bd-101') ?? '').includes(`scripts/review-bead reopen bd-101`), 'the parent\'s task bead is reopened (review-bead reopen) so bd blocks its dependents again')
    check(at(out, 'reopen:bd-101') < at(out, 'triage:bd-101'), 'the reopen lands before the parent\'s triage, so a RESOLVE retry starts from a settled attempt')
    const discard = promptOf(out.trace, 'discard:bd-102') ?? ''
    check(out.counts['discard:bd-102'] === 1 && discard.includes('remove-task-worktree --discard') && discard.includes('task-bd-102'), 'the dependent\'s worktree and branch are discarded through remove-task-worktree --discard (processes stopped first)', discard)
    check(taskLedgerLines(out.trace, 'bd-102').includes('Task 2 (bd-102): cancelled (parent bd-101 blocked)'), 'the dependent\'s cancelled line names its parent', JSON.stringify(taskLedgerLines(out.trace, 'bd-102')))
    check(out.counts['impl:bd-102'] === 1, 'not re-dispatched while its parent is quarantined')
    assertBucketsDisjoint(r)
  }

  scenario('early unblock: when the parent\'s RESOLVE retry is implemented again, the cancelled dependent is re-dispatched on it and both land')
  {
    const canned = graphCanned([{ id: 'bd-101' }, { id: 'bd-102', deps: ['bd-101'] }], {
      'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }],
      'review:bd-101': [{ id: 'bd-101', status: 'NEEDS_FIX', finding: 'wrong cache key' }, { id: 'bd-101', status: 'CLEAN' }],
      'fix:bd-101': async ctx => { await ctx.waitFor('impl:bd-102'); return { id: 'bd-101', status: 'BLOCKED', blockerBead: 'bd-109', finding: 'needs a decision' } },
      'impl:bd-102': [async ctx => { await ctx.waitFor('reopen:bd-101'); return { id: 'bd-102', status: 'IMPLEMENTED', base: SHA('a'), files: [], head: SHA('d') } }, tick({ id: 'bd-102', status: 'IMPLEMENTED', base: SHA('a'), files: [], head: SHA('d') })],
      'reopen:bd-101': { reopened: ['bd-101'] },
      'discard:bd-102': { discarded: true, reopened: [] },
      'triage:bd-101': { decision: 'RESOLVE', detail: 'use the tenant id as the key' },
      'clarify:bd-101': { recorded: true },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(JSON.stringify([...(out.result?.completed ?? [])].sort()) === '["bd-101","bd-102"]' && out.result?.pendingRetry.length === 0, 'both land in the same round', JSON.stringify(out.result))
    check(out.counts['impl:bd-102'] === 2 && out.counts['discard:bd-102'] === 1 && out.counts['review-bead:bd-101'] === 2, 'the dependent ran twice (cancelled, then re-dispatched); the parent was split again on its retry', JSON.stringify(out.counts))
    check(lastAt(out, 'impl:bd-102') > lastAt(out, 'impl:bd-101') && at(out, 'merge:bd-102') > at(out, 'merge:bd-101'), 'the re-dispatch follows the parent\'s second implementation, and merges after it')
    assertBucketsDisjoint(out.result)
  }

  scenario('resume: an open review bead re-enters its task at the review stage, and a dependent bd reports ready stacks on it')
  {
    const canned = graphCanned([{ id: 'bd-101' }, { id: 'bd-102', deps: ['bd-101'] }], {
      'bd-ready': [{ ids: ['bd-102'], reviews: [{ id: 'bd-150', task: 'bd-101' }] }, { ids: [] }],
      'impl:bd-101': { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), files: [], head: SHA('c') },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(JSON.stringify([...(out.result?.completed ?? [])].sort()) === '["bd-101","bd-102"]', 'the re-entered task and its dependent both land', JSON.stringify(out.result))
    check(out.counts['impl:bd-101'] === 1 && out.counts['review:bd-101'] === 1, 'the re-entered task runs setup once, then its review')
    check(/review re-entry/.test(promptOf(out.trace, 'impl:bd-101') ?? '') && /Do NOT implement anything/.test(promptOf(out.trace, 'impl:bd-101') ?? '') && (promptOf(out.trace, 'impl:bd-101') ?? '').includes('bd reopen bd-101'), 'its setup knows it is a re-entry: no re-implementation on an existing branch, the reopen path when the branch is gone')
    check(out.logs.some(l => l.includes('bd-101: review re-entry') && l.includes('nothing re-implemented')), 'the re-entry is logged as reviewed, not re-implemented')
    check(/merge-base and equals head[\s\S]*never return IMPLEMENTED with an empty range[\s\S]*if it prints true, return ALREADY_MERGED[\s\S]*SETUP_FAILED/.test(promptOf(out.trace, 'impl:bd-101') ?? ''), 'a re-entry whose merge-base is the branch tip trusts only the already-merged script, else fails closed')
    check((promptOf(out.trace, 'review:bd-101') ?? '').includes(`[BASE] = ${SHA('a')}`), 'the review uses the base the brief found')
    check((promptOf(out.trace, 'plan') ?? '').includes('Review re-entries this round') && (promptOf(out.trace, 'plan') ?? '').includes('"bd-101"'), 'the planner is told to keep the re-entry\'s row')
    check((promptOf(out.trace, 'merge:bd-101') ?? '').includes('then `bd close bd-150`'), 'its merge closes the review bead from the ready set')
    check((promptOf(out.trace, 'impl:bd-102') ?? '').includes('stack: bd-101') && at(out, 'merge:bd-102') > at(out, 'merge:bd-101'), 'the dependent stacks on the re-entry and merges after it')
    check(!out.counts['review-bead:bd-101'], 'the re-entry is not split again (its review bead exists)')
    assertBucketsDisjoint(out.result)
  }

  scenario('earlyUnblock false: the dependent waits for the merge — no review beads, no stacking, still no top-up agent')
  {
    const canned = graphCanned([{ id: 'bd-101' }, { id: 'bd-102', deps: ['bd-101'] }], { 'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }] })
    const out = await run({ args: liveArgs({ config: cfg({ earlyUnblock: false }) }), canned })
    assertNoThrow(out)
    check(JSON.stringify([...(out.result?.completed ?? [])].sort()) === '["bd-101","bd-102"]', 'both completed in one working round', JSON.stringify(out.result))
    check(!out.trace.some(t => /^(review-bead|reopen|discard):/.test(t.label)), 'no split, reopen or discard dispatch')
    check(at(out, 'impl:bd-102') > at(out, 'merge:bd-101'), 'the dependent is briefed only after its parent merged')
    check(!(promptOf(out.trace, 'impl:bd-102') ?? '').includes('-m "stack:') && !(promptOf(out.trace, 'merge:bd-102') ?? '').includes('--onto'), 'no stack merge in the brief, plain rebase at the merge')
    check(!out.counts['bd-ready-topup'], 'the graph still finds the dependent with no top-up agent')
    assertBucketsDisjoint(out.result)
  }

  scenario('graph readiness: a three-link chain drains in one round with no top-up agent; an opaque row keeps the bd top-up')
  {
    const rows = [{ id: 'bd-101' }, { id: 'bd-102', deps: ['bd-101'] }, { id: 'bd-103', deps: ['bd-102'] }]
    // the first link's review completes only once the third link is briefed: each link stacks on the one before
    const out = await run({ args: liveArgs(), canned: graphCanned(rows, { 'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }], 'review:bd-101': async ctx => { await ctx.waitFor('impl:bd-103'); return { id: 'bd-101', status: 'CLEAN' } } }) })
    assertNoThrow(out)
    check(out.result?.completed.length === 3 && out.counts['bd-ready'] === 2 && !out.counts['bd-ready-topup'], 'the whole chain in one round, zero top-up dispatches', JSON.stringify(out.counts))
    check(at(out, 'merge:bd-101') < at(out, 'merge:bd-102') && at(out, 'merge:bd-102') < at(out, 'merge:bd-103'), 'merges land in dependency order')
    check(at(out, 'impl:bd-103') < at(out, 'merge:bd-101'), 'the third link starts before the first one merges (each stacks on the one before)')
    check(out.counts['review-bead:bd-101'] === 1 && out.counts['review-bead:bd-102'] === 1 && !out.counts['review-bead:bd-103'], 'each task with a dependent is split once; the last link is not')
    assertBucketsDisjoint(out.result)

    // bd-104 waits on an epic-level edge JS cannot see: every landing re-queries bd for it
    const opaque = graphCanned([{ id: 'bd-101' }, { id: 'bd-104', opaque: true }], { 'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }], 'bd-ready-topup': { ids: ['bd-104'] } })
    const o2 = await run({ args: liveArgs(), canned: opaque })
    assertNoThrow(o2)
    check(o2.counts['bd-ready-topup'] === 1 && JSON.stringify([...(o2.result?.completed ?? [])].sort()) === '["bd-101","bd-104"]', 'the opaque row is found by the bd top-up after the landing, then nothing is left waiting', JSON.stringify(o2.counts))
    assertBucketsDisjoint(o2.result)
  }

  scenario('early unblock: stack parents whose branches conflict — the dependent waits for both merges, then cuts fresh')
  {
    const canned = graphCanned([{ id: 'bd-101' }, { id: 'bd-102' }, { id: 'bd-103', deps: ['bd-101', 'bd-102'] }], {
      'bd-ready': [{ ids: ['bd-101', 'bd-102'] }, { ids: [] }],
      'impl:bd-103': [{ id: 'bd-103', status: 'STACK_CONFLICT', finding: 'task-bd-101 and task-bd-102 both rewrite src/x.js' }, tick({ id: 'bd-103', status: 'IMPLEMENTED', base: SHA('a'), files: [], head: SHA('c') })],
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(out.result?.completed.length === 3, 'all three land', JSON.stringify(out.result))
    check(out.counts['impl:bd-103'] === 2 && lastAt(out, 'impl:bd-103') > at(out, 'merge:bd-101') && lastAt(out, 'impl:bd-103') > at(out, 'merge:bd-102'), 'the second brief comes after both parents merged')
    const second = out.trace.filter(t => t.label === 'impl:bd-103')[1]?.prompt ?? ''
    check(!second.includes('-m "stack:') && (promptOf(out.trace, 'impl:bd-103') ?? '').includes('-m "stack: bd-101"') && (promptOf(out.trace, 'impl:bd-103') ?? '').includes('-m "stack: bd-102"'), 'the first brief stacked both parents; the fresh one stacks none')
    check(!out.counts['discard:bd-103'] && !taskLedgerLines(out.trace, 'bd-103').some(l => /cancelled/.test(l)), 'a stack conflict is a wait, not a cancellation')
    assertBucketsDisjoint(out.result)
  }

  scenario('merge-lane priority: a queued task its stacked or bounced dependents wait on merges ahead of earlier-queued tasks')
  {
    const pause = ms => new Promise(r => setTimeout(r, ms))
    const mergeOrder = out => out.trace.map(t => t.label).filter(l => /^merge:bd-\d+$/.test(l))
    // bd-101's merge holds the lane until bd-102, then bd-103, have queued and bd-104 is stacked on bd-103.
    const stackedCanned = () => graphCanned([{ id: 'bd-101' }, { id: 'bd-102' }, { id: 'bd-103' }, { id: 'bd-104', deps: ['bd-103'] }], {
      'bd-ready': [{ ids: ['bd-101', 'bd-102', 'bd-103'] }, { ids: [] }],
      'review:bd-103': async ctx => { await ctx.waitFor('review:bd-102'); await pause(20); return { id: 'bd-103', status: 'CLEAN' } },
      'impl:bd-104': async ctx => { await ctx.waitFor('merge:bd-103'); return { id: 'bd-104', status: 'IMPLEMENTED', base: SHA('e'), files: [], head: SHA('c'), stacked: true } },
      'merge:bd-101': async ctx => { await ctx.waitFor('impl:bd-104'); await pause(60); return { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, head: SHA('b'), mergeBase: SHA('a') } },
    })
    const out = await run({ args: liveArgs(), canned: stackedCanned() })
    assertNoThrow(out)
    check(out.result?.completed.length === 4, 'all four land', JSON.stringify(out.result))
    check(JSON.stringify(mergeOrder(out)) === '["merge:bd-101","merge:bd-103","merge:bd-102","merge:bd-104"]', 'bd-103, which a stacked dependent waits on, merges ahead of the earlier-queued bd-102', JSON.stringify(mergeOrder(out)))
    check(out.logs.some(l => l === 'merge lane: bd-103 goes ahead of 1 earlier-queued task(s) — 1 stacked or bounced dependent(s) wait on its landing'), 'the jump is logged')
    check(out.maxOpen.merge === 1, 'single-flight held')

    // bd-104 bounced on a stack conflict between bd-103 and bd-105 and waits for both; bd-102 has no waiter.
    const bounced = graphCanned([{ id: 'bd-101' }, { id: 'bd-102' }, { id: 'bd-103' }, { id: 'bd-105' }, { id: 'bd-104', deps: ['bd-103', 'bd-105'] }], {
      'bd-ready': [{ ids: ['bd-101', 'bd-102', 'bd-103', 'bd-105'] }, { ids: [] }],
      'review:bd-103': async ctx => { await ctx.waitFor('review:bd-102'); await pause(20); return { id: 'bd-103', status: 'CLEAN' } },
      'review:bd-105': async ctx => { await ctx.waitFor('review:bd-103'); await pause(20); return { id: 'bd-105', status: 'CLEAN' } },
      'impl:bd-104': [{ id: 'bd-104', status: 'STACK_CONFLICT', finding: 'task-bd-103 and task-bd-105 both rewrite src/x.js' }, tick({ id: 'bd-104', status: 'IMPLEMENTED', base: SHA('a'), files: [], head: SHA('c') })],
      'merge:bd-101': async ctx => { await ctx.waitFor('impl:bd-104'); await ctx.waitFor('review:bd-105'); await pause(60); return { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, head: SHA('b'), mergeBase: SHA('a') } },
    })
    const o2 = await run({ args: liveArgs(), canned: bounced })
    assertNoThrow(o2)
    check(o2.result?.completed.length === 5, 'all five land', JSON.stringify(o2.result))
    const order = mergeOrder(o2)
    check(order.indexOf('merge:bd-102') > order.indexOf('merge:bd-103') && order.indexOf('merge:bd-102') > order.indexOf('merge:bd-105'), 'both parents the bounced dependent waits on merge ahead of the earlier-queued bd-102', JSON.stringify(order))
    check(order.indexOf('merge:bd-103') < order.indexOf('merge:bd-105'), 'equal waiters keep first-come order', JSON.stringify(order))

    // No waiters anywhere: completion order, as before.
    const fifo = await run({ args: liveArgs(), canned: graphCanned([{ id: 'bd-101' }, { id: 'bd-102' }, { id: 'bd-103' }], {
      'review:bd-103': async ctx => { await ctx.waitFor('review:bd-102'); await pause(20); return { id: 'bd-103', status: 'CLEAN' } },
      'merge:bd-101': async ctx => { await ctx.waitFor('review:bd-103'); await pause(60); return { id: 'bd-101', merged: true, mergeExit: 0, mergeHead: true, head: SHA('b'), mergeBase: SHA('a') } },
    }) })
    assertNoThrow(fifo)
    check(JSON.stringify(mergeOrder(fifo)) === '["merge:bd-101","merge:bd-102","merge:bd-103"]' && !fifo.logs.some(l => l.startsWith('merge lane:')), 'without waiters the lane stays first-come', JSON.stringify(mergeOrder(fifo)))
  }

  scenario('edge audit: with edgeCuts apply-safe, only the audit\'s safe changes are applied, recorded, and honored by graph readiness at once')
  {
    // bd-103 waits on bd-102 (a narrative-order edge) and bd-104 on bd-103; the graph is 3 deep against
    // a cap of 8, so the audit arms in round 1. bd-102's implementation is held until the cut lands.
    const rows = [{ id: 'bd-101' }, { id: 'bd-102' }, { id: 'bd-103', deps: ['bd-102'] }, { id: 'bd-104', deps: ['bd-103'] }]
    const out = await run({ args: liveArgs({ config: cfg({ concurrency: 8, edgeCuts: 'apply-safe' }) }), canned: graphCanned(rows, {
      'bd-ready': [{ ids: ['bd-101', 'bd-102'] }, { ids: [] }],
      'edge-audit:1': { openLeaves: 4, depth: 3, summary: 'the graph binds', changes: [
        { dependent: 'bd-103', blocker: 'bd-102', kind: 'drop', safe: true, reason: 'bd-103 reads nothing bd-102 writes' },
        { dependent: 'bd-104', blocker: 'bd-103', kind: 'repoint', add: [{ dependent: 'bd-104', blocker: 'bd-101' }], safe: false, reason: 'shares src/x.js' },
      ] },
      'edge-cuts:1': { applied: [
        { dependent: 'bd-103', blocker: 'bd-102', kind: 'drop', safe: true, reason: 'bd-103 reads nothing bd-102 writes' },
        { dependent: 'bd-104', blocker: 'bd-103', kind: 'drop', safe: true, reason: 'not proposed as safe — must be ignored' },
      ], skipped: [] },
      'ledger-append:edge-cuts:1': { appended: true },
      'impl:bd-102': async ctx => { await ctx.waitFor('impl:bd-103'); return { id: 'bd-102', status: 'IMPLEMENTED', base: SHA('a'), files: [], head: SHA('c') } },
    }) })
    assertNoThrow(out)
    check(out.counts['edge-audit:1'] === 1 && out.counts['edge-cuts:1'] === 1, 'graph-bound arming in round 1, then one apply dispatch', JSON.stringify(out.counts))
    check((out.result?.slowness ?? []).some(x => x.includes('graph-bound — 4 open beads, depth 3, achievable width 2 vs cap 8')), 'the graph-bound arming is a slowness item', JSON.stringify(out.result?.slowness))
    const cuts = promptOf(out.trace, 'edge-cuts:1') ?? ''
    check(cuts.includes('bd-103 <- bd-102 · drop') && !cuts.includes('bd-104 <- bd-103') && cuts.includes('bd dep remove <dependent> <blocker>') && /re-check/.test(cuts), 'the apply dispatch gets only the safe change, re-checks it, and applies it with bd dep remove', cuts)
    const lines = (promptOf(out.trace, 'ledger-append:edge-cuts:1') ?? '').split('\n')
    check(lines.some(l => l.includes('Edge cut: bd-103 <- bd-102 · drop (bd-103 reads nothing bd-102 writes) · applied')) && !lines.some(l => l.includes('Edge cut: bd-104')), 'the applied cut goes to the ledger; a change the audit did not propose as safe is ignored', lines.join(' | '))
    // impl:bd-102 returns only once bd-103 is briefed, so reaching here at all means the cut freed bd-103
    check(at(out, 'impl:bd-103') > at(out, 'edge-cuts:1') && at(out, 'impl:bd-103') < at(out, 'review:bd-102') && !(promptOf(out.trace, 'impl:bd-103') ?? '').includes('stack: bd-102'), 'bd-103 dispatches from the graph as soon as the cut lands — before bd-102 is even implemented, and not stacked on it')
    check((out.result?.slowness ?? []).some(x => x.includes('outside the safe class') && x.includes('bd-104 <- bd-103 · repoint')), 'the unsafe change is left for an operator', JSON.stringify(out.result?.slowness))
    check(JSON.stringify([...(out.result?.completed ?? [])].sort()) === '["bd-101","bd-102","bd-103","bd-104"]', 'all four complete', JSON.stringify(out.result))
    assertBucketsDisjoint(out.result)
  }

  scenario('graph-bound: the check re-runs when plan-rest maps the rest of the tree, so a deep narrow graph arms the audit in round 1')
  {
    const rows = [{ id: 'bd-101' }, { id: 'bd-102', deps: ['bd-101'] }, { id: 'bd-103', deps: ['bd-102'] }, { id: 'bd-104', deps: ['bd-103'] }]
    const full = rows.map((r, i) => ({ n: i + 1, id: r.id, files: [`src/f${i}.js`], deps: r.deps ?? [], opaque: false }))
    const out = await run({ args: liveArgs({ config: cfg({ concurrency: 8 }) }), canned: graphCanned(rows, {
      'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }],
      'plan': { planPath: PLANPATH, mapping: [full[0]] },
      'plan-rest': { planPath: PLANPATH, mapping: full },
      'edge-audit:1': { openLeaves: 4, depth: 4, changes: [], summary: 's' },
    }) })
    assertNoThrow(out)
    check((out.result?.slowness ?? []).some(x => x.includes('graph-bound — 4 open beads, depth 4')), 'plan-rest rows arm the graph-bound audit in round 1', JSON.stringify(out.result?.slowness))
    check(out.counts['edge-audit:1'] === 1, 'one audit')
  }

  scenario('split unavailable: a null review-bead dispatch leaves the task unsplit in bd, and its dependent still dispatches early')
  {
    const canned = graphCanned([{ id: 'bd-101' }, { id: 'bd-102', deps: ['bd-101'] }], { 'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }], 'review-bead:bd-101': null })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(out.result?.completed.length === 2 && at(out, 'impl:bd-102') < at(out, 'merge:bd-101'), 'the dependent still started before the parent merged; both land')
    check(!(promptOf(out.trace, 'merge:bd-101') ?? '').includes('review bead') && out.logs.some(l => l.includes('stays unsplit in bd')), 'no review bead to close at the merge; the gap is logged')
    assertBucketsDisjoint(out.result)
  }

  scenario('Finish reconciliation: a split task counts as closed only when its review bead is closed too')
  {
    const canned = graphCanned([{ id: 'bd-101' }, { id: 'bd-102', deps: ['bd-101'] }], {
      'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }],
      // the dependent is already waiting at its merge gate when the parent's merge fails
      'merge:bd-101': async ctx => { await ctx.waitFor('review:bd-102'); await new Promise(r => setImmediate(r)); return { id: 'bd-101', merged: false, blockerBead: 'bd-108', rebaseConflictFiles: 1 } },
      'reopen:bd-101': null,
      'discard:bd-102': { discarded: true, reopened: [] },
      'triage:bd-101': { decision: 'ESCALATE', detail: 'conflict' },
      'notify:bd-101': { sent: true },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    const rec = promptOf(out.trace, 'reconcile-buckets') ?? ''
    check(rec.includes('bd-101 (review bead bd-101-rv)') && /counts as closed only when its review bead/.test(rec), 'the reconciliation names the split task with its review bead', rec)
    check(out.logs.some(l => l.includes('reopen of bd-101 unavailable')) && JSON.stringify(out.result?.escalated) === '["bd-101"]', 'a failed merge reopens the split task; a null reopen is logged', JSON.stringify(out.result))
    check(taskLedgerLines(out.trace, 'bd-102').includes('Task 2 (bd-102): cancelled (parent bd-101 blocked)') && out.counts['discard:bd-102'] === 1 && !out.counts['merge:bd-102'], 'the merge failure cancels the dependent waiting at its merge gate, and discards its worktree')
    assertBucketsDisjoint(out.result)
  }

  // The Finish re-read answers with the real digest of every line this run appended, so the Metrics
  // ledger-check measures what this run actually wrote.
  const finishDigest = ctx => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'finish-digest-'))
    try {
      const lines = ctx.trace.filter(t => /^ledger(-append)?:/.test(t.label)).flatMap(t => extractLedgerLines(t.prompt))
      writeFileSync(path.join(dir, 'progress.md'), lines.join('\n') + '\n')
      return { text: execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), path.join(dir, 'progress.md')], { encoding: 'utf8' }) }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
  const noCancel = out => !out.trace.filter(t => /^ledger/.test(t.label)).flatMap(t => extractLedgerLines(t.prompt)).some(l => /: cancelled/.test(l))

  scenario('outage resume: a merge git holds but the ledger lost (branch deleted) is closed only — no re-implement, re-merge, blocker or cancelled dependent')
  {
    const canned = graphCanned([{ id: 'bd-101' }, { id: 'bd-102', deps: ['bd-101'] }], {
      'read-ledger': { text: '# ledger-status: missing', landed: [`task-bd-101 ${SHA('b')} ${SHA('d')}`, `task-bd-999 ${SHA('e')} ${SHA('f')}`] },
      'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }],
      'close-only:bd-101': { id: 'bd-101', status: 'CLOSED' },
      'read-ledger:finish': finishDigest,
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(/already-merged --landed epic-bd-100-integration/.test(promptOf(out.trace, 'read-ledger') ?? ''), 'the Resume read also lists the task merges git holds')
    check(/already-merged --landed epic-bd-100-integration --since <that merge-base>/.test(promptOf(out.trace, 'read-ledger') ?? '') && /git merge-base <default-branch-commit> epic-bd-100-integration/.test(promptOf(out.trace, 'read-ledger') ?? ''), 'the git landing lookup is limited to this branch\'s own merges since its default-branch merge-base')
    check(!out.counts['impl:bd-101'] && !out.counts['review:bd-101'] && !out.counts['merge:bd-101'] && out.counts['close-only:bd-101'] === 1, 'the landed task is closed only: no implement, review or merge', JSON.stringify(out.counts))
    check(promptOf(out.trace, 'close-only:bd-101')?.includes(SHA('b')), 'closure verifies the tip git reported')
    check(!out.counts['triage:bd-101'] && noCancel(out) && out.counts['merge:bd-102'] === 1, 'no blocker; the dependent is not cancelled and merges')
    check(JSON.stringify([...(out.result?.completed ?? [])].sort()) === '["bd-101","bd-102"]' && !out.result?.closureUnconfirmed.length, 'both completed, nothing left unconfirmed', JSON.stringify(out.result))
    check(/^Metrics: ledger-check ok/.test(out.result?.metrics?.[3] ?? ''), 'ledger-check: landed == completed', out.result?.metrics?.[3])
    check(!out.trace.some(t => t.prompt.includes('bd-999')), 'a git merge for an id bd never reports ready is ignored')
  }

  scenario('outage resume: without git landings from Resume, the fresh cut checks first and returns ALREADY_MERGED')
  {
    const canned = graphCanned([{ id: 'bd-101' }, { id: 'bd-102', deps: ['bd-101'] }], {
      'read-ledger': null,
      'read-ledger:retry': null,
      'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }],
      'impl:bd-101': { id: 'bd-101', status: 'ALREADY_MERGED', base: SHA('d') },
      'close-only:bd-101': { id: 'bd-101', status: 'CLOSED' },
      'read-ledger:finish': finishDigest,
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(/If NEITHER exists: run the ALREADY-MERGED CHECK below first[\s\S]*return ALREADY_MERGED and create nothing/.test(promptOf(out.trace, 'impl:bd-101') ?? ''), 'a fresh cut runs already-merged before creating the worktree')
    check(!out.counts['review:bd-101'] && !out.counts['merge:bd-101'] && out.counts['close-only:bd-101'] === 1 && noCancel(out) && out.counts['merge:bd-102'] === 1, 'closed only; the dependent merges uncancelled', JSON.stringify(out.counts))
    check(JSON.stringify([...(out.result?.completed ?? [])].sort()) === '["bd-101","bd-102"]' && /^Metrics: ledger-check ok/.test(out.result?.metrics?.[3] ?? ''), 'both completed; ledger-check ok', out.result?.metrics?.[3])
  }

  scenario('outage resume: a merge that finds the task already landed closes it — never the blocker path, never a cancelled stacked dependent')
  {
    const canned = graphCanned([{ id: 'bd-101' }, { id: 'bd-102', deps: ['bd-101'] }], {
      'bd-ready': [{ ids: ['bd-101'] }, { ids: [] }],
      'review:bd-101': async ctx => { await ctx.waitFor('impl:bd-102'); return { id: 'bd-101', status: 'CLEAN' } },
      'impl:bd-102': tick({ id: 'bd-102', status: 'IMPLEMENTED', base: SHA('e'), files: [], head: SHA('c'), stacked: true }),
      'merge:bd-101': { id: 'bd-101', merged: false, alreadyMerged: true, mergeExit: 0, mergeHead: false, check: 'none' },
      'close-only:bd-101': { id: 'bd-101', status: 'CLOSED' },
      'read-ledger:finish': finishDigest,
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(/LANDED CHECK, first:[\s\S]*scripts\/already-merged epic-bd-100-integration task-bd-101[\s\S]*alreadyMerged true/.test(promptOf(out.trace, 'merge:bd-101') ?? ''), 'the merge checks for an earlier landing before rebasing')
    check(/nothing to merge[\s\S]*run the LANDED CHECK command once more[\s\S]*alreadyMerged true/.test(promptOf(out.trace, 'merge:bd-101') ?? ''), 'a merge with nothing left to merge after the rebase re-runs the landed check')
    check(!out.counts['triage:bd-101'] && !out.counts['missing-blocker:bd-101'] && !out.counts['reopen:bd-101'] && out.counts['close-only:bd-101'] === 1, 'routed to closure, not the blocker path', JSON.stringify(out.counts))
    check(noCancel(out) && !out.counts['discard:bd-102'] && out.counts['merge:bd-102'] === 1 && out.counts['impl:bd-102'] === 1, 'the stacked dependent keeps its work and merges')
    check(JSON.stringify([...(out.result?.completed ?? [])].sort()) === '["bd-101","bd-102"]' && /^Metrics: ledger-check ok/.test(out.result?.metrics?.[3] ?? ''), 'both completed; ledger-check ok', JSON.stringify(out.result?.metrics))
  }

  scenario('closure: bd showing the landed bead closed settles it even when the git re-check fails')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({
      'read-ledger': { text: `Task 1 (bd-101): landed, commits ${SHA('a').slice(0, 7)}..${SHA('b').slice(0, 7)}` },
      'bd-ready': { ids: [] },
      'close-only:bd-101': { id: 'bd-101', status: 'BLOCKED', finding: 'already-merged re-check printed false: not closed' },
      'reconcile-buckets': { closed: ['bd-101'] },
      'ledger-append:reconciled:bd-101': { appended: true },
      'read-ledger:finish': ctx => ({...finishDigest(ctx),landed:[`task-bd-101 ${SHA('b')} ${SHA('c')}`],reviewBase:SHA('a'),reviewHead:SHA('b')}),
    }) })
    assertNoThrow(out)
    const p = promptOf(out.trace, 'close-only:bd-101') ?? ''
    check(p.indexOf('STATUS CHECK FIRST') !== -1 && p.indexOf('STATUS CHECK FIRST') < p.indexOf('scripts/already-merged') && /If every one of them is "closed"[\s\S]*status CLOSED and touch nothing else/.test(p), 'close-only reads bd before the git re-check, and an all-closed tracker needs no re-check', p)
    check((promptOf(out.trace, 'reconcile-buckets') ?? '').includes('bd-101'), 'the Finish reconcile asks bd about the landed-not-completed id')
    check(out.trace.findIndex(t => t.label === 'reconcile-buckets') < out.trace.findIndex(t => t.label === 'read-ledger:finish'), 'Finish reconciliation precedes deterministic metrics')
    check(out.result?.metricsEvidence?.completed?.includes('bd-101'), 'reported completion identities include Finish-only tracker closure')
    check(out.result?.metrics?.[1].includes('re-entry closes 1') && out.result?.metrics?.[3].startsWith('Metrics: ledger-check ok'), 'Finish-only closure is reflected in the actual Metrics lines', JSON.stringify(out.result?.metrics))
    check(out.result?.completed.includes('bd-101') && !out.result?.closureUnconfirmed.includes('bd-101') && out.result?.stopReason !== 'closure-unconfirmed', 'it settles completed and is not reported closure-unconfirmed', JSON.stringify(out.result))
    check(/^Task 1 \(bd-101\): complete \(already merged into \S+ — tracker reports closed/.test(extractLedgerLine(promptOf(out.trace, 'ledger-append:reconciled:bd-101')) ?? ''), 'a completion line goes to the ledger for the next resume')
    const blk = await run({ args: liveArgs(), canned: oneTaskCanned({
      'read-ledger': { text: `Task 1 (bd-101): landed, commits ${SHA('a').slice(0, 7)}..${SHA('b').slice(0, 7)}, blocker bd-109` },
      'bd-ready': { ids: [] },
      'close-only:bd-101': { id: 'bd-101', status: 'BLOCKED', finding: 'already-merged re-check printed false: not closed' },
    }) })
    check(/bd-101 \(blocker bead bd-109\)/.test(promptOf(blk.trace, 'reconcile-buckets') ?? '') && blk.result?.closureUnconfirmed.includes('bd-101'), 'a landed id with an open RESOLVE blocker stays unconfirmed until that bead is closed too', promptOf(blk.trace, 'reconcile-buckets'))
  }

  scenario('outage: no-progress rounds whose work dispatches all die stop as dispatch-unavailable, never stalled')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({ 'bd-ready': { ids: ['bd-101'] }, 'impl:bd-101': null }) })
    assertNoThrow(out)
    check(out.result?.stopReason === 'dispatch-unavailable' && out.result?.stalled === false, 'stops as dispatch-unavailable, not stalled', JSON.stringify({ stop: out.result?.stopReason, stalled: out.result?.stalled }))
    check(out.counts['impl:bd-101'] === 3 && out.counts['bd-ready'] === 3, 'the two bounded null-retries run first', JSON.stringify(out.counts))
    check(!out.logs.some(l => l.startsWith('STALLED')) && out.logs.some(l => /^dispatch unavailable: .* 1 of its 1 work dispatch/.test(l)), 'logged as an outage with its counts')
    assertBucketsDisjoint(out.result)
    // Control: a no-progress round where most work answered is still a stall.
    const half = await run({ args: liveArgs(), canned: oneTaskCanned({ 'bd-ready': { ids: ['bd-101'] }, 'review:bd-101': null }) })
    check(half.result?.stopReason === 'stalled' && half.result?.stalled === true, 'a round whose work half answered stalls as before', JSON.stringify({ stop: half.result?.stopReason }))
  }

  scenario('quarantine release: an escalated id whose blocker bead closes in-run is re-dispatched without a relaunch')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({
      'bd-ready': [{ ids: ['bd-101'] }, { ids: ['bd-101'] }, { ids: [] }],
      'impl:bd-101': [{ id: 'bd-101', status: 'BLOCKED', blockerBead: 'bd-190' }, { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), files: ['src/a.js'] }],
      'triage:bd-101': { decision: 'ESCALATE', detail: 'needs a schema decision' },
      'notify:bd-101': { sent: true },
      'blocker-check': { closed: ['bd-190'] },
      'ledger-append:release:bd-101': { appended: true },
    }) })
    assertNoThrow(out)
    check((promptOf(out.trace, 'blocker-check') ?? '').includes('bd-190'), 'the round head asks bd about the recorded blocker bead')
    check(out.counts['impl:bd-101'] === 2 && out.counts['merge:bd-101'] === 1 && out.counts.plan === 1, 're-dispatched and merged in the same invocation, not re-planned', JSON.stringify(out.counts))
    check(JSON.stringify(out.result?.completed) === '["bd-101"]' && out.result?.escalated.length === 0, 'completed, out of escalated', JSON.stringify(out.result))
    check(!out.trace.some(t => t.label === 'ledger-append:release:bd-101') && out.logs.some(l => l.includes('RELEASED bd-101')), 'the release is logged; no ledger line, since no reader acts on one')
    assertBucketsDisjoint(out.result)
    // An open blocker keeps the quarantine; a permission refusal records no bead and is never checked.
    const open = await run({ args: liveArgs(), canned: oneTaskCanned({
      'bd-ready': { ids: ['bd-101'] },
      'impl:bd-101': { id: 'bd-101', status: 'BLOCKED', blockerBead: 'bd-190' },
      'triage:bd-101': { decision: 'ESCALATE', detail: 'needs a schema decision' },
      'notify:bd-101': { sent: true },
      'blocker-check': { closed: [] },
    }) })
    check(open.counts['impl:bd-101'] === 1 && open.result?.stopReason === 'ready-drained' && JSON.stringify(open.result?.escalated) === '["bd-101"]', 'an open blocker bead keeps the id quarantined', JSON.stringify(open.counts))
    const auth = await run({ args: liveArgs(), canned: oneTaskCanned({
      'bd-ready': { ids: ['bd-101'] },
      'impl:bd-101': { id: 'bd-101', status: 'BLOCKED_AUTH', finding: 'git worktree add' },
    }) })
    check(!auth.counts['blocker-check'] && auth.counts['impl:bd-101'] === 1 && JSON.stringify(auth.result?.escalated) === '["bd-101"]', 'an auth refusal stays quarantined, never checked', JSON.stringify(auth.counts))
  }

  scenario('fix pass: a finding resolved in the report alone ends FIXED with an unchanged head, never BLOCKED')
  {
    const out = await run({ args: liveArgs(), canned: oneTaskCanned({
      'impl:bd-101': { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), files: ['src/a.js'], head: SHA('c') },
      'review:bd-101': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'the report has no test output' },
      'fix:bd-101': { id: 'bd-101', status: 'FIXED', head: SHA('c'), evidenceOnly: 'added the test command and output to the report; code unchanged' },
    }) })
    assertNoThrow(out)
    check(/evidenceOnly/.test(promptOf(out.trace, 'fix:bd-101') ?? ''), 'the fix prompt asks for evidenceOnly')
    check(!out.counts['missing-blocker:bd-101'] && !out.counts['triage:bd-101'] && out.counts['merge:bd-101'] === 1, 'merged, never the blocker path', JSON.stringify(out.counts))
    check(/^Task 1 \(bd-101\): fix pass FIXED \(the report has no test output; report evidence only: added the test command/.test(taskLedgerLine(out.trace, 'bd-101', /fix pass/) ?? ''), 'the fix-pass line records the evidence-only resolution', taskLedgerLine(out.trace, 'bd-101', /fix pass/))
    check(JSON.stringify(out.result?.completed) === '["bd-101"]' && out.result?.parked.length === 0, 'completed, not parked', JSON.stringify(out.result))
  }

  scenario('resume: Human action and Edge add lines already on the ledger are honored, never written again')
  {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'resume-dedupe-'))
    const file = path.join(dir, 'progress.md')
    try {
      writeFileSync(file, ['Edge add: bd-102 <- bd-101 (planner) — bd-102 calls the parser bd-101 adds',
        'Human action: bd-101 — rm -rf ~/.config/product (refused): remove the probe state by hand'].join('\n') + '\n')
      const text = execFileSync('bash', [path.join(skillDir, 'scripts/ledger-digest'), file], { encoding: 'utf8' })
      const out = await run({ args: liveArgs({ config: cfg({ earlyUnblock: false }) }), canned: manyTaskCanned(['bd-101', 'bd-102'], {
        'read-ledger': { text },
        'plan': { planPath: PLANPATH, mapping: [{ n: 1, id: 'bd-101', files: ['src/a.js'], deps: [] }, { n: 2, id: 'bd-102', files: ['src/b.js'], deps: [] }],
          missingEdges: [{ dependent: 'bd-102', blocker: 'bd-101', reason: 'bd-102 calls the parser bd-101 adds' }] },
        'impl:bd-101': { id: 'bd-101', status: 'IMPLEMENTED', base: SHA('a'), files: [], humanAction: 'rm -rf ~/.config/product (refused): remove the probe state by hand' },
        'edge-add:bd-102<-bd-101': { added: true } }) })
      assertNoThrow(out)
      const written = out.trace.filter(t => /^ledger/.test(t.label)).flatMap(t => extractLedgerLines(t.prompt))
      check(!written.some(l => /^(Edge add|Human action):/.test(l)) && !out.counts['ledger-append:edge-add:1'] && !out.counts['ledger-append:human-action:1'], 'neither line is appended again', JSON.stringify(written))
      check(out.trace.findIndex(t => t.label === 'impl:bd-102') > out.trace.findIndex(t => t.label === 'merge:bd-101'), 'the seeded edge holds the dependent until its blocker merged')
      check(out.counts['edge-add:bd-102<-bd-101'] === 1 && !out.counts['edge-add:1'], 'a seeded edge the planner reports missing again is re-written to bd once, under its own key')
      check((out.result?.humanActions ?? []).some(h => h.startsWith('bd-101: rm -rf')), 'the human action is still returned to the caller')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }

  scenario('round head: a ready id whose blocker this run quarantined is held back (a lost reopen), and an all-held-back round drains')
  {
    const canned = graphCanned([{ id: 'bd-101' }, { id: 'bd-102', deps: ['bd-101'] }], {
      // round 2: bd still reports bd-102 ready, because bd-101's reopen was lost
      'bd-ready': [{ ids: ['bd-101'] }, { ids: ['bd-102'] }, { ids: [] }],
      'review:bd-101': { id: 'bd-101', status: 'NEEDS_FIX', finding: 'f' },
      'fix:bd-101': { id: 'bd-101', status: 'BLOCKED', blockerBead: 'bd-109', finding: 'needs a decision' },
      'impl:bd-102': async ctx => { await ctx.waitFor('reopen:bd-101'); return { id: 'bd-102', status: 'IMPLEMENTED', base: SHA('a'), files: [] } },
      'reopen:bd-101': null,
      'discard:bd-102': { discarded: true, reopened: [] },
      'triage:bd-101': { decision: 'ESCALATE', detail: 'a human decides' },
      'notify:bd-101': { sent: true },
    })
    const out = await run({ args: liveArgs(), canned })
    assertNoThrow(out)
    check(out.counts['impl:bd-102'] === 1 && out.logs.some(l => l.startsWith('held back 1 ready id(s)') && l.includes('bd-102')), 'round 2 holds bd-102 back instead of dispatching it on a quarantined blocker', JSON.stringify(out.counts))
    check(out.result?.stopReason === 'ready-drained' && out.result?.stalled === false && out.counts['bd-ready'] === 2, 'a round whose only ready ids are held back drains, never stalls', JSON.stringify({ stop: out.result?.stopReason, n: out.counts['bd-ready'] }))
    assertBucketsDisjoint(out.result)
  }

  // ===== 10. shipped tree scripts against a fake `bd` serving fixture JSON =====
  // The fixture JSON follows `bd list --all --json` / `bd epic close-eligible --dry-run --json` as
  // bd 1.3.0 emits them. Tree: R (epic) > S (epic) > B, C (C blocked by B); R > A (blocked by the
  // out-of-tree bead O), R > D (blocked by the epic S), R > X (blocker-labelled), R > Z (closed);
  // R > zz-1, an in-tree bead whose id breaks the prefix convention; OE (epic, out of tree) > R.9,
  // an out-of-tree bead whose id FAKES the prefix convention, and OE > OE.1 (closed).
  {
    const scriptsDir = path.join(skillDir, 'scripts')
    const hasJq = (() => { try { execFileSync('bash', ['-c', 'command -v jq'], { stdio: 'ignore' }); return true } catch { return false } })()
    const bashPath = execFileSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).trim()
    const pc = p => ({ issue_id: 'x', depends_on_id: p, type: 'parent-child' })
    const bl = p => ({ issue_id: 'x', depends_on_id: p, type: 'blocks' })
    const bead = (id, issue_type, deps = [], extra = {}) => ({ id, title: id, status: 'open', priority: 2, issue_type, dependencies: deps, ...extra })
    const baseList = () => [
      bead('R', 'epic'),
      bead('S', 'epic', [pc('R')], { parent: 'R' }),
      bead('B', 'task', [pc('S')], { parent: 'S' }),
      bead('C', 'task', [bl('B'), pc('S')], { parent: 'S' }),
      bead('A', 'task', [bl('O'), pc('R')], { parent: 'R', labels: ['sp:R'] }),
      bead('D', 'task', [bl('S'), pc('R')], { parent: 'R' }),
      bead('X', 'task', [bl('D'), pc('R')], { parent: 'R', labels: ['blocker'] }),
      bead('Z', 'task', [pc('R')], { parent: 'R', status: 'closed' }),
      bead('zz-1', 'task', [pc('R')], { parent: 'R' }),
      bead('O', 'task'),
      bead('OE', 'epic'),
      bead('R.9', 'task', [pc('OE')], { parent: 'OE' }),
      bead('OE.1', 'task', [pc('OE')], { parent: 'OE', status: 'closed' }),
    ]
    // Fake bd: list/show read list.json with closed.txt applied (list honors --label and, without
    // --all, hides closed beads); close appends to closed.txt, refusing a bead with an open blocks
    // dependency; reopen removes it; create appends a bead (title, --parent, -l, --deps blocked-by:)
    // and prints its id; close-eligible derives eligibility (open epic, >=1 child, all children
    // closed) and refuses the mutating form; ready serves ready-label.json / ready-all.json (work) or
    // ready-review-label.json / ready-review-all.json (with --label sp:review) cut to --limit. Every
    // call is logged to calls.log.
    const fakeBd = `#!${bashPath}
set -euo pipefail
d=$FAKE_BD_DIR
echo "$*" >> "$d/calls.log"
closed() { if [ -s "$d/closed.txt" ]; then jq -R . "$d/closed.txt" | jq -s .; else echo '[]'; fi; }
state() { jq --argjson c "$(closed)" 'map(if (.id as $i | $c | index($i)) then .status = "closed" else . end)' "$d/list.json"; }
case "$1" in
  list)
    label=; all=0; prev=
    for a in "$@"; do [ "$prev" = --label ] && label=$a; [ "$a" = --all ] && all=1; prev=$a; done
    state | jq --arg l "$label" --argjson all "$all" 'map(select(($l == "" or ((.labels // []) | index($l))) and ($all == 1 or .status != "closed")))' ;;
  show) state | jq -e --arg id "$2" '[.[] | select(.id == $id)] | if length == 0 then error("no issue " + $id) else . end' ;;
  close)
    if state | jq -e --arg id "$2" '. as $all | .[] | select(.id == $id) | (.dependencies // [])[] | select(.type == "blocks") | .depends_on_id as $b | $all[] | select(.id == $b and .status != "closed")' >/dev/null; then
      echo "cannot close blocked issue: $2" >&2; exit 1
    fi
    echo "$2" >> "$d/closed.txt" ;;
  reopen) grep -vx "$2" "$d/closed.txt" > "$d/closed.tmp" || true; mv "$d/closed.tmp" "$d/closed.txt" ;;
  create)
    title=$2; shift 2; parent=; labels=; deps=
    while [ $# -gt 0 ]; do case "$1" in --parent) parent=$2; shift ;; -l) labels=$2; shift ;; --deps) deps=$2; shift ;; -d) shift ;; esac; shift; done
    id="\${parent:-N}.r$(( $(jq length "$d/list.json") + 1 ))"
    jq --arg id "$id" --arg t "$title" --arg p "$parent" --arg l "$labels" --arg dp "$deps" '. + [{id: $id, title: $t, status: "open", issue_type: "task",
      labels: ($l | split(",") | map(select(length > 0))), parent: (if $p == "" then null else $p end),
      dependencies: ([ if $p == "" then empty else {depends_on_id: $p, type: "parent-child"} end ]
        + [ $dp | split(",")[] | select(length > 0) | {depends_on_id: sub("^blocked-by:"; ""), type: "blocks"} ])}]' "$d/list.json" > "$d/list.tmp"
    mv "$d/list.tmp" "$d/list.json"
    echo "$id" ;;
  epic)
    case " $* " in *" --dry-run "*) ;; *) echo "fake bd: unfiltered mutating close-eligible" >&2; exit 9 ;; esac
    state | jq '. as $all | [ .[] | select(.issue_type == "epic" and .status != "closed") | .id as $e
      | [ $all[] | select(any((.dependencies // [])[]; .type == "parent-child" and .depends_on_id == $e)) ] as $k
      | select(($k | length) > 0 and all($k[]; .status == "closed"))
      | {epic: {id: $e, status: "open"}, total_children: ($k | length), closed_children: ($k | length), eligible_for_close: true} ]
      | if length == 0 then {closed: [], count: 0, reason: "All children completed", schema_version: 1} else . end' ;;
  ready)
    limit=100; labelled=0; review=0; prev=
    for a in "$@"; do
      [ "$prev" = --limit ] && limit=$a
      if [ "$prev" = --label ]; then if [ "$a" = sp:review ]; then review=1; else labelled=1; fi; fi
      prev=$a
    done
    f=ready-all.json
    if [ "$review" = 1 ]; then f=ready-review-all.json; [ "$labelled" = 1 ] && f=ready-review-label.json
    elif [ "$labelled" = 1 ]; then f=ready-label.json; fi
    jq --argjson n "$limit" '.[:$n]' "$d/$f" ;;
  *) echo "fake bd: unexpected $*" >&2; exit 9 ;;
esac
`
    const newFixture = ({ list = baseList(), readyLabel = [], readyAll = [], reviewLabel = [], reviewAll = [], closed = [] } = {}) => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'sc-tree-scripts-'))
      mkdirSync(path.join(dir, 'bin'))
      writeFileSync(path.join(dir, 'bin', 'bd'), fakeBd, { mode: 0o755 })
      writeFileSync(path.join(dir, 'list.json'), JSON.stringify(list))
      writeFileSync(path.join(dir, 'ready-label.json'), JSON.stringify(readyLabel.map(id => ({ id, title: id }))))
      writeFileSync(path.join(dir, 'ready-all.json'), JSON.stringify(readyAll.map(id => ({ id, title: id }))))
      // review entries are [reviewBeadId, taskId] pairs, served with the "review: <task>" title
      writeFileSync(path.join(dir, 'ready-review-label.json'), JSON.stringify(reviewLabel.map(([id, t]) => ({ id, title: `review: ${t}` }))))
      writeFileSync(path.join(dir, 'ready-review-all.json'), JSON.stringify(reviewAll.map(([id, t]) => ({ id, title: `review: ${t}` }))))
      writeFileSync(path.join(dir, 'closed.txt'), closed.map(c => c + '\n').join(''))
      writeFileSync(path.join(dir, 'calls.log'), '')
      return dir
    }
    // Runs `bash scripts/<name> ...args` with the fake bd first on PATH. noJq: PATH holds only a
    // bin dir with the fake bd and dirname, so `command -v jq` fails.
    const runScript = (dir, name, args, { noJq = false } = {}) => {
      let PATH = `${path.join(dir, 'bin')}:${process.env.PATH}`
      if (noJq) {
        const nb = path.join(dir, 'nojq-bin'); mkdirSync(nb, { recursive: true })
        execFileSync('ln', ['-sf', execFileSync('bash', ['-c', 'command -v dirname'], { encoding: 'utf8' }).trim(), path.join(nb, 'dirname')])
        PATH = nb
      }
      const r = spawnSync(bashPath, [path.join(scriptsDir, name), ...args], { encoding: 'utf8', env: { ...process.env, PATH, FAKE_BD_DIR: dir } })
      return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
    }
    const calls = dir => readFileSync(path.join(dir, 'calls.log'), 'utf8').split('\n').filter(Boolean)
    const lines = s => s.split('\n').filter(Boolean)

    scenario('scripts: every tree script prints JQ_UNAVAILABLE: and exits 4 when jq is missing')
    {
      const dir = newFixture()
      for (const [name, args] of [['epic-tree', ['R', 'A']], ['ready-in-tree', ['R']], ['close-in-tree-epics', ['R']], ['tree-shape', ['R']], ['tree-deps', ['R']]]) {
        const r = runScript(dir, name, args, { noJq: true })
        check(r.code === 4 && /^JQ_UNAVAILABLE: /.test(r.stdout) && lines(r.stdout).length === 1 && r.stdout.includes('R'), `${name}: exit 4 with one self-contained JQ_UNAVAILABLE: line naming the epic`, JSON.stringify(r))
      }
      for (const args of [['split', 'C'], ['reopen', 'B', 'C']]) {
        const r = runScript(dir, 'review-bead', args, { noJq: true })
        check(r.code === 4 && /^JQ_UNAVAILABLE: /.test(r.stdout) && lines(r.stdout).length === 1 && r.stdout.includes('C'), `review-bead ${args[0]}: exit 4 with one self-contained JQ_UNAVAILABLE: line naming the task`, JSON.stringify(r))
      }
      check(calls(dir).length === 0, 'the no-jq path runs no bd command', calls(dir).join(' | '))
      rmSync(dir, { recursive: true, force: true })
    }

    scenario('scripts: ledger-digest — keeps Merge: lines and Task state tokens, drops free text; the coordinator parses it as it parses the raw ledger')
    {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'ldg-'))
      const f = path.join(dir, 'progress.md')
      const raw = [
        '# SDD ledger — plan: e-plan.md',
        'Launch: args {"epicId":"e"}',
        'Task 1 (bd-1): stacked on bd-0 (base abc1234)',
        'Task 1 (bd-1): minor (deferred): ⚠️ reviewer says "fix pass" and "parked" — quoted prose',
        'Task 1 (bd-1): fix pass FIXED — long notes',
        'Task 1 (bd-1): complete (commits a..b, fix pass, 1 parked — reason: long reason text)',
        '  Merge: bd-1 — rebase conflict: 2 files · seam-review fixed · check pass  ',
        'Task 2 (bd-2): BLOCKED-AUTH — permission refused: git merge',
        'Task 2 (bd-2): pending retry [cause: report looked up by bead id] — RESOLVE: long text',
        'Task 6 (bd-6): minor (deferred): [Suite-Not-Run] full suite not run, deferred to the sweep',
        'Task 3 (bd-3): cancelled (stack parent bd-1 did not merge)',
        'Task 4 (bd-4): pending retry (1 of 2) — notes',
        'Task 5 (bd-5): complete (already merged at 1234567)',
        'Task 6 (bd-6): complete (commits c..d, review clean)',
        'Task 7 (bd-7): landed (commits aaaaaaa..bbbbbbb, review bd-17, blocker bd-27, tracker closure unconfirmed)',
        'Edge add: bd-9 <- bd-1 (triage) — wait until the parser (bd-1) merges',
        'Human action: bd-2 — rm -rf ~/.cache/x (refused): remove it by hand',
        'Detector: round 1 — frontier 3',
        'Metrics: merges 1',
      ].join('\n') + '\n'
      writeFileSync(f, raw)
      const r = runScript(dir, 'ledger-digest', [f])
      check(r.code === 0, 'exits 0', JSON.stringify(r))
      check(r.stdout === [
        '# ledger-digest: 15 of 19 lines',
        'Task 1 (bd-1): stacked on bd-0',
        'Task 1 (bd-1): minor [recurrence-id: v1-61-1941363796-1185538294] [source-line: 4]',
        'Task 1 (bd-1): fix pass FIXED',
        'Task 1 (bd-1): complete, fix pass, parked, commits a..b',
        'Merge: bd-1 — rebase conflict: 2 files · seam-review fixed · check pass',
        'Task 2 (bd-2): BLOCKED-AUTH',
        'Task 2 (bd-2): pending retry [cause: report looked up by bead id] [source-line: 9]',
        'Task 6 (bd-6): minor [Suite-Not-Run] [recurrence-id: v1-57-1612838449-1495143986] [source-line: 10]',
        'Task 3 (bd-3): cancelled (',
        'Task 4 (bd-4): pending retry',
        'Task 5 (bd-5): complete, already merged',
        'Task 6 (bd-6): complete, review clean, commits c..d',
        'Task 7 (bd-7): landed, commits aaaaaaa..bbbbbbb, review bd-17, blocker bd-27',
        'Edge add: bd-9 <- bd-1 (triage)',
        'Human action: bd-2 — rm -rf ~/.cache/x (refused): remove it by hand',
      ].join('\n') + '\n', 'a counting header, then state tokens, cause tags, minor class tags, Merge: and Human action: lines and reason-free Edge add: lines, in order; raw tag/fingerprint/source pointers preserve recurrence; Detector:, Launch:, Metrics: and the ledger header dropped', r.stdout)
      const missing = runScript(dir, 'ledger-digest', [path.join(dir, 'nope.md')])
      check(missing.code === 0 && missing.stdout === '# ledger-status: missing\n', 'a missing ledger has explicit missing status and exits 0', JSON.stringify(missing))
      const emptyFile = path.join(dir, 'empty.md'); writeFileSync(emptyFile, '')
      check(runScript(dir, 'ledger-digest', [emptyFile]).stdout === '# ledger-digest: 0 of 0 lines\n', 'valid empty file has counting header, distinct from missing')
      const mocks = path.join(dir, 'mock-bin'); mkdirSync(mocks)
      writeFileSync(path.join(mocks, 'awk'), '#!/bin/sh\necho "permission denied (inert fixture)" >&2\nexit 2\n', {mode:0o755})
      const denied = spawnSync('bash', [path.join(skillDir,'scripts/ledger-digest'),f], {encoding:'utf8',env:{...process.env,PATH:mocks+':'+process.env.PATH}})
      check(denied.status === 0 && denied.stdout === '# ledger-status: unreadable\n', 'inert reader failure gives unreadable status without bypassing permissions', JSON.stringify(denied))
      check(runScript(dir, 'ledger-digest', []).code === 2, 'no argument exits 2')
      rmSync(dir, { recursive: true, force: true })
    }

    scenario('scripts: already-merged — a second parent, a landing merge SHA, a deleted branch by its merge subject, and --landed')
    {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'am-'))
      const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim()
      const am = (...a) => { const r = spawnSync(bashPath, [path.join(scriptsDir, 'already-merged'), ...a], { cwd: dir, encoding: 'utf8' }); return { code: r.status, out: (r.stdout ?? '').trim() } }
      try {
        git('init', '-q', '-b', 'integ'); git('commit', '-q', '--allow-empty', '-m', 'base')
        git('checkout', '-q', '-b', 'task-bd-1'); git('commit', '-q', '--allow-empty', '-m', 'one')
        const tip = git('rev-parse', 'HEAD')
        git('checkout', '-q', 'integ'); git('merge', '-q', '--no-ff', '--no-edit', 'task-bd-1')
        const merge = git('rev-parse', 'HEAD')
        git('checkout', '-q', '-b', 'task-bd-10'); git('checkout', '-q', 'integ')
        check(am('integ', 'task-bd-1').out === 'true' && am('integ', tip).out === 'true', 'the task tip (by branch or SHA) is a merge\'s second parent: true')
        check(am('integ', merge).out === 'true' && am('integ', merge.slice(0, 7)).out === 'true', 'the landing merge commit\'s SHA: true')
        check(am('integ', 'task-bd-10').out === 'false' && am('integ', 'integ').out === 'false', 'a branch cut fresh at a merge tip (and the integration branch itself) is not that merge: false')
        git('branch', '-q', '-D', 'task-bd-1')
        check(am('integ', 'task-bd-1').out === 'true' && am('integ', 'task-bd-2').out === 'false', 'a deleted branch is found by its merge subject; an unknown one prints false')
        check(am('integ', git('rev-parse', 'HEAD~1')).out === 'false', 'a first-parent non-merge commit: false')
        git('checkout', '-q', '-b', 'task-bd-1'); git('commit', '-q', '--allow-empty', '-m', 'new work on a re-cut branch'); git('checkout', '-q', 'integ')
        check(am('integ', 'task-bd-1').out === 'false', 'a re-cut branch of a landed name with new commits is not landed (no double landing dropped)')
        check(am('--landed', 'integ').out === '', '--landed leaves out a landed name whose re-cut branch carries new work')
        git('branch', '-q', '-f', 'task-bd-1', 'integ')
        check(am('integ', 'task-bd-1').out === 'true', 'a re-cut branch with nothing the integration branch lacks is found by its merge subject')
        git('branch', '-q', '-D', 'task-bd-1')
        const landed = am('--landed', 'integ')
        check(landed.code === 0 && landed.out === `task-bd-1 ${tip} ${merge}`, '--landed lists each task merge as <branch> <tip> <merge>', JSON.stringify(landed))
        // A run's integration branch is cut from a default branch whose first-parent history already
        // holds other epics' task merges; --since BASE keeps only this branch's own landings.
        const cut = git('rev-parse', 'integ')
        git('checkout', '-q', '-b', 'run-integ'); git('checkout', '-q', '-b', 'task-bd-7'); git('commit', '-q', '--allow-empty', '-m', 'seven')
        const tip7 = git('rev-parse', 'HEAD')
        git('checkout', '-q', 'run-integ'); git('merge', '-q', '--no-ff', '--no-edit', 'task-bd-7'); git('branch', '-q', '-D', 'task-bd-7')
        const merge7 = git('rev-parse', 'HEAD')
        check(am('--landed', 'run-integ').out === `task-bd-7 ${tip7} ${merge7}\ntask-bd-1 ${tip} ${merge}`, 'without --since, --landed also lists the base branch\'s earlier task merges')
        const since = am('--landed', 'run-integ', '--since', cut)
        check(since.code === 0 && since.out === `task-bd-7 ${tip7} ${merge7}`, '--landed --since BASE lists only merges after BASE on the first-parent history', JSON.stringify(since))
        check(am('--landed', 'run-integ', '--since', 'nope').code === 2, 'an unknown --since base exits 2')
        git('checkout', '-q', 'integ')
        check(am('nope', 'task-bd-1').code === 2 && am('integ').code === 2, 'an unknown integration branch or a missing argument exits 2')
      } finally { rmSync(dir, { recursive: true, force: true }) }
    }

    if (!hasJq) {
      scenario('scripts: jq-backed cases')
      console.log('  [SKIP] jq not installed — only the JQ_UNAVAILABLE path was exercised')
    } else {
      scenario('scripts: epic-tree — structural membership, never the id prefix')
      {
        const dir = newFixture()
        const all = runScript(dir, 'epic-tree', ['R'])
        check(all.code === 0 && lines(all.stdout)[0] === 'R', 'root listed first', all.stdout)
        check(JSON.stringify(lines(all.stdout).slice(1).sort()) === JSON.stringify(['A', 'B', 'C', 'D', 'S', 'X', 'Z', 'zz-1']), 'every descendant (closed and nested included), nothing out of tree', all.stdout)
        const f = runScript(dir, 'epic-tree', ['R', 'OE', 'R.9', 'zz-1', 'C', 'R', 'nope'])
        check(f.code === 0 && JSON.stringify(lines(f.stdout)) === JSON.stringify(['zz-1', 'C', 'R']), 'candidates filtered in input order: prefix-faking R.9 out, prefix-breaking zz-1 in, unknown id out', f.stdout)
        const sub = runScript(dir, 'epic-tree', ['S', 'B', 'D', 'R'])
        check(JSON.stringify(lines(sub.stdout)) === JSON.stringify(['B']), 'a sub-epic tree excludes its parent and siblings', sub.stdout)
        const bad = runScript(dir, 'epic-tree', ['nope'])
        check(bad.code === 2 && bad.stderr.includes('unknown epic'), 'unknown EPIC_ID exits 2', JSON.stringify(bad))
        check(runScript(dir, 'epic-tree', []).code === 2, 'missing EPIC_ID exits 2')
        writeFileSync(path.join(dir, 'dump.json'), JSON.stringify(baseList()))
        writeFileSync(path.join(dir, 'calls.log'), '')
        const from = runScript(dir, 'epic-tree', ['--from', path.join(dir, 'dump.json'), 'R', 'B', 'OE'])
        check(from.stdout === 'B\n' && calls(dir).length === 0, '--from reads a saved dump and runs no bd', JSON.stringify(from))
        rmSync(dir, { recursive: true, force: true })
      }

      scenario('scripts: ready-in-tree — labelled fast path, structural fallback, truncation re-runs, review beads apart')
      {
        let dir = newFixture({ readyLabel: ['A'], readyAll: ['O', 'A', 'B'] })
        let r = runScript(dir, 'ready-in-tree', ['R'])
        check(r.code === 0 && r.stdout.trim() === '{"ids":["A"],"reviews":[]}', 'fast path: the labelled ids, as one JSON object with an empty reviews list', JSON.stringify(r))
        const fastCalls = calls(dir).filter(c => c.startsWith('ready'))
        check(/--exclude-type=epic,gate --exclude-label blocker,sp:review,sp:gate,human-gate,human --label sp:R --limit 500 --json/.test(fastCalls[0]) && !fastCalls.slice(1).some(c => c.includes('--exclude-label')), 'the work query runs labelled first, excluding epics, gates, blocker beads and review beads', fastCalls.join(' | '))
        check(fastCalls.length === 3 && /--label sp:review --label sp:R/.test(fastCalls[1]) && /--label sp:review --limit/.test(fastCalls[2]), 'review beads: a labelled query, then the repo-global one when it comes back empty', fastCalls.join(' | '))
        rmSync(dir, { recursive: true, force: true })

        dir = newFixture({ readyLabel: [], readyAll: ['O', 'R.9', 'B', 'zz-1', 'OE.1'] })
        r = runScript(dir, 'ready-in-tree', ['R'])
        check(r.code === 0 && r.stdout.trim() === '{"ids":["B","zz-1"],"reviews":[]}', 'empty fast path falls back to the repo-global set filtered by structure, bd order kept', JSON.stringify(r))
        const readyCalls = calls(dir).filter(c => c.startsWith('ready'))
        check(!readyCalls[1].includes('--label') && readyCalls[1].includes('--exclude-label blocker,sp:review,sp:gate,human-gate,human'), 'fallback query is repo-global and still excludes blocker, review and gate beads', readyCalls.join(' | '))
        rmSync(dir, { recursive: true, force: true })

        dir = newFixture({ readyLabel: [], readyAll: [] })
        r = runScript(dir, 'ready-in-tree', ['R'])
        check(r.code === 0 && r.stdout.trim() === '{"ids":[],"reviews":[]}', 'nothing ready anywhere: empty lists, exit 0', JSON.stringify(r))
        rmSync(dir, { recursive: true, force: true })

        dir = newFixture({ readyLabel: ['zz-1'], reviewLabel: [['R.r20', 'B']] })
        r = runScript(dir, 'ready-in-tree', ['R'])
        check(r.code === 0 && r.stdout.trim() === '{"ids":["zz-1"],"reviews":[{"id":"R.r20","task":"B"}]}', 'a ready review bead is reported apart, with the task its title names', JSON.stringify(r))
        rmSync(dir, { recursive: true, force: true })

        // a review bead's labels need not carry this epic's label: the structural fallback finds it
        const withReview = [...baseList(), { id: 'S.r30', title: 'review: C', status: 'open', issue_type: 'task', labels: ['sp:review'], parent: 'S', dependencies: [{ issue_id: 'x', depends_on_id: 'S', type: 'parent-child' }, { issue_id: 'x', depends_on_id: 'C', type: 'blocks' }] }]
        dir = newFixture({ list: withReview, readyLabel: ['zz-1'], reviewAll: [['OE.r9', 'R.9'], ['S.r30', 'C']] })
        r = runScript(dir, 'ready-in-tree', ['R'])
        check(r.code === 0 && r.stdout.trim() === '{"ids":["zz-1"],"reviews":[{"id":"S.r30","task":"C"}]}', 'repo-global review beads are filtered by structure: the out-of-tree one is dropped', JSON.stringify(r))
        rmSync(dir, { recursive: true, force: true })

        dir = newFixture({ readyAll: ['B'] })
        r = runScript(dir, 'ready-in-tree', ['nope'])
        check(r.code === 2 && r.stderr.includes('unknown epic'), 'unknown EPIC_ID exits 2 (the fallback\'s tree filter fails, and that failure propagates)', JSON.stringify(r))
        rmSync(dir, { recursive: true, force: true })

        const many = Array.from({ length: 700 }, (_, i) => `R.${i + 100}`)
        dir = newFixture({ readyLabel: many })
        r = runScript(dir, 'ready-in-tree', ['R'])
        const limits = calls(dir).filter(c => c.includes('--label sp:R') && !c.includes('--label sp:review')).map(c => c.match(/--limit (\d+)/)?.[1])
        check(r.code === 0 && JSON.parse(r.stdout).ids.length === 700 && JSON.stringify(limits) === '["500","1000"]', 'a result that fills the limit re-runs with it doubled until it comes back short', JSON.stringify({ limits, n: r.stdout.length }))
        rmSync(dir, { recursive: true, force: true })
      }

      scenario('scripts: close-in-tree-epics — fixpoint over tree levels, out-of-tree epics untouched')
      {
        let dir = newFixture({ closed: ['A', 'B', 'C', 'D', 'X', 'zz-1'] })
        let owned = runScript(dir, 'close-in-tree-epics', ['R', '--exclude-root'])
        check(owned.code === 0 && owned.stdout.trim() === '{"rootClosed":false,"closedThisRun":["S"]}', 'caller-owned root stays open while eligible inner epics close to fixpoint', JSON.stringify(owned))
        check(!calls(dir).includes('close R'), 'root is never passed to bd close under caller ownership')
        rmSync(dir, { recursive: true, force: true })
        dir = newFixture({ closed: ['A', 'B', 'C', 'D', 'X', 'zz-1'] })
        owned = runScript(dir, 'close-in-tree-epics', ['R', '--exclude-root'], { noJq: true })
        check(owned.code === 4 && owned.stdout.includes('NEVER close root R') && owned.stdout.includes('"rootClosed":false') && !owned.stdout.includes('the id is R, or'), 'manual no-jq fallback preserves root exclusion without contradictory root inclusion', JSON.stringify(owned))
        rmSync(dir, { recursive: true, force: true })
        dir = newFixture({ closed: ['A', 'B', 'C', 'D', 'X', 'zz-1'] })
        let r = runScript(dir, 'close-in-tree-epics', ['R'])
        check(r.code === 0 && r.stdout.trim() === '{"rootClosed":true,"closedThisRun":["S","R"]}', 'S then R closed across two passes; root reported closed', JSON.stringify(r))
        const cs = calls(dir)
        check(!cs.includes('close OE') && cs.filter(c => c.startsWith('epic close-eligible')).every(c => c.includes('--dry-run')), 'the permanently-eligible out-of-tree epic is never closed; close-eligible only ever previews', cs.join(' | '))
        check(cs.filter(c => c.startsWith('epic close-eligible')).length === 3, 'stops on the pass that closes zero (3 previews), though OE stays eligible forever', cs.join(' | '))
        rmSync(dir, { recursive: true, force: true })

        dir = newFixture({ closed: ['B'] })
        r = runScript(dir, 'close-in-tree-epics', ['R'])
        check(r.code === 0 && r.stdout.trim() === '{"rootClosed":false,"closedThisRun":[]}', 'nothing eligible in tree: one pass, nothing closed, root open', JSON.stringify(r))
        rmSync(dir, { recursive: true, force: true })

        dir = newFixture({ closed: [] })
        r = runScript(dir, 'close-in-tree-epics', ['R'])
        check(r.code === 0 && r.stdout.trim() === '{"rootClosed":false,"closedThisRun":[]}', 'no eligible epic anywhere (bd 1.3 answers an object, not []): exits 0, nothing closed', JSON.stringify(r))
        r = runScript(dir, 'close-in-tree-epics', ['--help'])
        check(r.code === 2 && /usage:/.test(r.stderr), '--help prints usage and exits 2, never runs the loop', JSON.stringify(r))
        rmSync(dir, { recursive: true, force: true })

        dir = newFixture()
        r = runScript(dir, 'close-in-tree-epics', ['nope'])
        check(r.code === 2, 'unknown EPIC_ID exits 2', JSON.stringify(r))
        rmSync(dir, { recursive: true, force: true })
      }

      scenario('scripts: cleanup uncertainty — denied discovery/status, survivors and interactive retention keep every resource; fake signals only')
      {
        const d = execFileSync('bash', ['-c', 'cd "$1" && pwd -P', '_', mkdtempSync(path.join(os.tmpdir(), 'cleanup-outcomes-'))], { encoding: 'utf8' }).trim()
        const bin = path.join(d, 'bin'); mkdirSync(bin)
        const setup = path.join(d, 'bash-env')
        // Force the lsof branch on Linux too; every signal is intercepted before reaching kill.
        writeFileSync(setup, `function [ { if [[ "$*" == '-d /proc/self ]' ]]; then return 1; fi; builtin [ "$@"; }\nkill() { "$FIXTURE_BIN/kill" "$@"; }\n`)
        writeFileSync(path.join(bin, 'ps'), `#!/bin/bash
case "$*" in
  '-A -o pid=,ppid=') if [ "$FIXTURE_CASE" = ancestry-discovery-denied ]; then exit 1; fi; printf '%s 1\\n990002 1\\n' "$PPID"; if [ "$FIXTURE_CASE" != ancestry-denied ]; then echo '990001 1'; fi ;;
  '-A -o pid=,ppid=,tty=') if [ "$FIXTURE_CASE" = tty-denied ]; then exit 1; fi; printf '%s 1 ??\\n990001 1 %s\\n990002 1 ??\\n' "$PPID" "$(if [ "$FIXTURE_CASE" = interactive ]; then echo ttys001; else echo '??'; fi)" ;;
  '-A -o pid=') if [ "$FIXTURE_CASE" = status-denied ]; then exit 1; fi; if [ "$FIXTURE_CASE" != vanished ] || [ ! -f "$FIXTURE_SIGNAL" ]; then echo 990001; fi ;;
  '-Eww -U '*) if [ "$FIXTURE_CASE" = env-denied ]; then exit 1; fi ;;
  '-o ppid= -p '*) if [ "$FIXTURE_CASE" = ancestry-denied ]; then exit 1; fi; echo 1 ;;
  '-o command= -p '*) echo fixture-owned ;;
  '-o stat= -p '*) if [ "$FIXTURE_CASE" = status-denied ] || [ "$FIXTURE_CASE" = status-listed ] || { [ "$FIXTURE_CASE" = vanished ] && [ -f "$FIXTURE_SIGNAL" ]; }; then exit 1; fi; echo S ;;
  *) exit 9 ;;
esac
`)
        writeFileSync(path.join(bin, 'lsof'), `#!/bin/bash
case "$*" in
  *'-u '*) if [ "$FIXTURE_CASE" = discovery-denied ]; then exit 1; fi; if [ "$FIXTURE_CASE" != empty ]; then printf 'p990001\\nfcwd\\nn%s\\np990002\\nfcwd\\nn/unrelated-fixture\\n' "$FIXTURE_ROOT"; fi ;;
  *) printf 'n/unrelated-fixture\\n' ;;
esac
`)
        writeFileSync(path.join(bin, 'kill'), `#!/bin/bash\nprintf '%s\\n' "$*" >> "$FIXTURE_SIGNALS"\n[ "$2" = 990001 ] || exit 99\n[ "$FIXTURE_CASE" != signal-failed ] || exit 1\ntouch "$FIXTURE_SIGNAL"\n`)
        writeFileSync(path.join(bin, 'sleep'), '#!/bin/bash\nexit 0\n')
        for (const f of ['ps', 'lsof', 'kill', 'sleep']) execFileSync('chmod', ['+x', path.join(bin, f)])
        const genv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, BASH_ENV: setup, FIXTURE_BIN: bin,
          GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x' }
        const g = (...a) => execFileSync('git', a, { cwd: d, env: genv, stdio: 'pipe', encoding: 'utf8' })
        g('init', '-q', '-b', 'main'); g('commit', '-q', '--allow-empty', '-m', 'base')
        const tmpRoot = `/tmp/sp-${process.pid.toString(16)}cc`
        try {
          for (const mode of ['ancestry-discovery-denied', 'ancestry-denied', 'discovery-denied', 'env-denied', 'tty-denied', 'status-denied', 'status-listed', 'signal-failed', 'survivor', 'interactive', 'vanished', 'empty']) {
            const wt = path.join(d, 'tasks', mode), tmp = path.join(tmpRoot, mode)
            mkdirSync(tmp, { recursive: true }); g('worktree', 'add', '-q', wt, '-b', mode)
            const env = { ...genv, FIXTURE_CASE: mode, FIXTURE_ROOT: mode === 'env-denied' ? tmp : wt,
              FIXTURE_SIGNAL: path.join(d, `${mode}.signalled`), FIXTURE_SIGNALS: path.join(d, `${mode}.signals`) }
            // Include --discard and --sweep: neither is permission to delete needed resources.
            const args = mode === 'survivor' ? ['--discard', '--tmp', tmp, wt, mode]
              : mode === 'status-denied' ? ['--sweep', '--tmp', tmp, path.join(d, 'tasks'), 'main']
              : ['--tmp', tmp, wt, mode, 'main']
            const r = spawnSync(bashPath, [path.join(scriptsDir, 'remove-task-worktree'), ...args], { cwd: d, env, encoding: 'utf8' })
            const out = r.stdout ?? '', verified = ['vanished', 'empty'].includes(mode)
            const unknown = ['ancestry-discovery-denied', 'ancestry-denied', 'discovery-denied', 'env-denied', 'tty-denied', 'status-denied', 'status-listed'].includes(mode)
            check(r.status === (verified ? 0 : unknown ? 4 : 3), `${mode}: truthful exit distinguishes verified, unknown and retained outcomes`, JSON.stringify({ code: r.status, out, err: r.stderr }))
            check(existsSync(wt) === !verified && existsSync(tmp) === !verified, `${mode}: worktree and temp resources survive together until verified cleanup`, out)
            if (unknown) check(/^unknown: /m.test(out) && !/^stopped: /m.test(out), `${mode}: denied inspection never claims stopped`, out)
            if (!verified) check(out.includes(`kept: ${wt} —`) && out.includes(`kept: ${tmp} —`), `${mode}: retained resource identities are explicit`, out)
            if (mode === 'interactive') check(/^kept: 990001 /m.test(out) && !existsSync(env.FIXTURE_SIGNALS), 'interactive: deliberate preservation sends no signal', out)
            if (mode === 'vanished') check(/^stopped: 990001 /m.test(out), 'successful authoritative enumeration verifies disappearance after ps -p exits 1', out)
            const signals = existsSync(env.FIXTURE_SIGNALS) ? readFileSync(env.FIXTURE_SIGNALS, 'utf8') : ''
            check(!/990002/.test(out + signals), `${mode}: an unrelated process is never targeted`, out + signals)
            if (mode === 'discovery-denied') {
              const facts = out.trim().split('\n')
              const finished = await run({ args: liveArgs({ rootAcceptance: 'caller', deferSweep: true }), canned: oneTaskCanned({
                'worktree-sweep': { lines: facts, processLines: facts.filter(line => line.startsWith('unknown: ')) },
              }) })
              assertNoThrow(finished)
              check(finished.result?.completed.includes('bd-101') && finished.result?.processSweep.unknown.includes(facts.find(line => line.startsWith('unknown: ')).slice('unknown: '.length)), 'actual denied helper fact reaches its Finish outcome without undoing code delivery', JSON.stringify(finished.result))
              check([wt, tmp].every(resource => finished.result?.worktreesKept.some(line => line.startsWith(resource + ' —'))), 'both actual retained resource paths reach Remaining sources', JSON.stringify(finished.result?.worktreesKept))
              check(finished.result?.recovery.obligations.some(r => r.kind === 'deferred' && r.data.owner === 'caller') && finished.result?.sweep === 'SWEEP DEFERRED (caller-owned)', 'denied cleanup preserves the independent caller measurement obligation')
            }
            // Each fixture owns all of its fake worktrees; remove retained state before the next sweep.
            if (existsSync(wt)) g('worktree', 'remove', '--force', wt)
            if (g('branch', '--list', mode).trim()) g('branch', '-D', mode)
          }
        } finally { rmSync(tmpRoot, { recursive: true, force: true }); rmSync(d, { recursive: true, force: true }) }
      }

      scenario('scripts: remove-task-worktree — removes clean merged worktrees, stops their processes, keeps dirty or unmerged ones, never forces')
      {
        const d = execFileSync('bash', ['-c', 'cd "$1" && pwd -P', '_', mkdtempSync(path.join(os.tmpdir(), 'rtw-'))], { encoding: 'utf8' }).trim()
        const tmpRoot = `/tmp/sp-${process.pid.toString(16)}ff`
        try { await withFixtureProcesses(async own => {
        const genv = { ...process.env, GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x' }
        const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env: genv, stdio: ['ignore', 'pipe', 'pipe'] })
        g(d, 'init', '-q', '-b', 'main'); g(d, 'commit', '-q', '--allow-empty', '-m', 'base')
        g(d, 'worktree', 'add', '-q', '.worktrees/integ', '-b', 'integ')
        const integ = path.join(d, '.worktrees/integ')
        for (const t of ['t1', 't2', 't3', 't4']) {
          g(d, 'worktree', 'add', '-q', `.worktrees/integ/.worktrees/${t}`, '-b', t, 'integ')
          const w = path.join(integ, '.worktrees', t)
          writeFileSync(path.join(w, `f-${t}`), t); g(w, 'add', '.'); g(w, 'commit', '-q', '-m', t)
        }
        for (const t of ['t1', 't3', 't4']) g(integ, 'merge', '-q', '--no-ff', '-m', `m-${t}`, t)
        writeFileSync(path.join(integ, '.worktrees/t3/stray.txt'), 'uncommitted')
        const wt = t => path.join(integ, '.worktrees', t)
        const sleeper = own(spawn('sleep', ['300'], { cwd: wt('t1'), detached: true, stdio: 'ignore' }))
        execFileSync('sleep', ['0.3'])
        const rtw = (...a) => { const r = spawnSync(bashPath, [path.join(scriptsDir, 'remove-task-worktree'), ...a], { cwd: integ, encoding: 'utf8', env: genv }); return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' } }
        let r = rtw(wt('t1'), 't1', 'integ')
        const alive = fixtureProcessAlive(sleeper.pid)  // a killed child stays a zombie until reaped
        check(r.code === 0 && /^stopped: \d+ sleep/m.test(r.out) && /^removed: .*\/t1$/m.test(r.out) && /^deleted: t1$/m.test(r.out) && !alive && !existsSync(wt('t1')), 'a clean merged worktree: its process is stopped, then worktree and branch are removed', JSON.stringify(r))
        r = rtw(wt('t2'), 't2', 'integ')
        check(r.code === 3 && /^kept: .*t2 — t2 is not merged into integ$/m.test(r.out) && existsSync(wt('t2')), 'an unmerged branch is kept, nothing changed', JSON.stringify(r))
        const tmpOf = t => { const p = `${tmpRoot}/${t}`; mkdirSync(p, { recursive: true }); writeFileSync(`${p}/sock`, ''); return p }
        r = rtw('--tmp', tmpOf('t3'), wt('t3'), 't3', 'integ')
        check(r.code === 3 && /uncommitted or untracked changes/.test(r.out) && existsSync(path.join(wt('t3'), 'stray.txt')), 'a worktree with uncommitted files is kept, its files untouched', JSON.stringify(r))
        check(existsSync(`${tmpRoot}/t3/sock`) && /^kept: \/tmp\/sp-\S+\/t3 — its worktree was kept$/m.test(r.out), '--tmp: a kept worktree keeps its temp root', JSON.stringify(r))
        r = rtw('--keep-branch', '--tmp', tmpOf('t4'), wt('t4'), 't4', 'integ')
        check(r.code === 0 && !existsSync(wt('t4')) && g(d, 'branch', '--list', 't4').trim() !== '', '--keep-branch removes the worktree and keeps the branch', JSON.stringify(r))
        check(!existsSync(`${tmpRoot}/t4`) && /^removed: \/tmp\/sp-\S+\/t4$/m.test(r.out), '--tmp: the temp root goes with its worktree', JSON.stringify(r))
        check(rtw('--tmp', '/etc', wt('t4'), 't4', 'integ').code === 2 && rtw('--tmp', `${tmpRoot}/../x`, wt('t4'), 't4', 'integ').code === 2, '--tmp outside /tmp/sp-<hex> exits 2')
        r = rtw('--sweep', '--tmp', tmpRoot, path.join(integ, '.worktrees'), 'integ', 't4')
        check(r.code === 3 && /^deleted: t4$/m.test(r.out) && /kept: .*t2/.test(r.out) && /kept: .*t3/.test(r.out) && existsSync(wt('t2')) && existsSync(wt('t3')), 'the sweep deletes the kept merged branch and keeps the unmerged and the dirty worktrees', JSON.stringify(r))
        check(existsSync(tmpRoot) && /kept: \/tmp\/sp-\S+ — a worktree or branch above was kept/.test(r.out), '--sweep --tmp keeps the run temp root while anything was kept', JSON.stringify(r))
        rmSync(path.join(wt('t3'), 'stray.txt')); g(wt('t2'), 'checkout', '-q', '--detach'); rmSync(wt('t2'), { recursive: true, force: true }); g(d, 'worktree', 'prune')
        r = rtw('--sweep', '--tmp', tmpRoot, path.join(integ, '.worktrees'), 'integ')
        check(r.code === 0 && !existsSync(tmpRoot) && /^removed: \/tmp\/sp-\S+$/m.test(r.out), '--sweep --tmp removes the run temp root once nothing was kept', JSON.stringify(r))
        g(d, 'worktree', 'add', '-q', '.worktrees/integ/.worktrees/t2', 't2')
        // Default/discard force boundaries are exercised against real Git in
        // test-setup-cleanup.sh, including rejected force commands and failed removals.
        r = rtw('--discard', wt('t2'), 't2')
        check(r.code === 0 && !existsSync(wt('t2')) && g(d, 'branch', '--list', 't2').trim() === '', '--discard removes an abandoned worktree and branch', JSON.stringify(r))
        check(rtw(wt('t3'), 't3').code === 2, 'missing argument exits 2')
        }) } finally { rmSync(tmpRoot, { recursive: true, force: true }); rmSync(d, { recursive: true, force: true }) }
      }

      scenario('scripts: stop-run-processes — matches cwd, executable, HOME/TMPDIR, and arguments only for orphans; no kinship expansion; refuses roots holding a parent worktree or a caller cwd; --check lists without killing')
      {
        const d = execFileSync('bash', ['-c', 'cd "$1" && pwd -P', '_', mkdtempSync(path.join(os.tmpdir(), 'srp-'))], { encoding: 'utf8' }).trim()
        try { await withFixtureProcesses(async own => {
        const wt = path.join(d, 'wt'), other = path.join(d, 'other'), rundir = path.join(d, 'run')
        for (const x of [wt, path.join(wt, '.tmp'), path.join(wt, '.bin'), other, rundir]) mkdirSync(x, { recursive: true })
        writeFileSync(path.join(rundir, 'progress.md'), 'x\n')
        const exeCopy = path.join(wt, '.bin', 'sleepcopy')
        execFileSync('cp', [execFileSync('bash', ['-c', 'command -v sleep'], { encoding: 'utf8' }).trim(), exeCopy])
        if (process.platform === 'darwin') execFileSync('codesign', ['-f', '-s', '-', exeCopy], { stdio: 'ignore' })  // a copied binary is killed on macOS until re-signed
        const keep = 'setTimeout(()=>{},300000)'
        // An orphan (reparented to PID 1 once its launching shell exits), as a leaked daemon is.
        const orphan = cmd => own({ pid: Number(execFileSync('sh', ['-c', `${cmd} >/dev/null 2>&1 & echo $!`], { cwd: other, encoding: 'utf8' }).trim()) }).pid
        const argsOrphanPid = orphan(`'${process.execPath}' -e '${keep}' '${path.join(wt, 'x')}'`)
        const tailOrphanPid = orphan(`tail -f '${path.join(rundir, 'progress.md')}'`)
        const procs = {
          argsOnly: { pid: argsOrphanPid, unref() {} },
          argsChild: own(spawn(process.execPath, ['-e', keep, path.join(wt, 'y')], { cwd: other, detached: true, stdio: 'ignore' })),
          homeEnv: own(spawn(process.execPath, ['-e', keep], { cwd: '/', env: { ...process.env, HOME: path.join(wt, '.tmp', 'home') }, detached: true, stdio: 'ignore' })),
          exe: own(spawn(exeCopy, ['301'], { cwd: '/', detached: true, stdio: 'ignore' })),
          tailf: { pid: tailOrphanPid, unref() {} },
          unrelated: own(spawn(process.execPath, ['-e', keep], { cwd: other, detached: true, stdio: 'ignore' })),
        }
        for (const c of Object.values(procs)) c.unref()
        execFileSync('sleep', ['0.8'])
        const isAlive = fixtureProcessAlive
        const srp = (...a) => { const r = spawnSync(bashPath, [path.join(scriptsDir, 'stop-run-processes'), ...a], { encoding: 'utf8' }); return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' } }
        let r = srp('--check', wt, rundir)
        const listed = pid => new RegExp(`^match: ${pid} `, 'm').test(r.out)
        check(r.code === 3 && listed(procs.argsOnly.pid) && listed(procs.homeEnv.pid) && listed(procs.exe.pid) && listed(procs.tailf.pid) && !listed(procs.unrelated.pid) && !listed(procs.argsChild.pid), '--check lists the orphan argument, HOME, executable and orphan tail -f matches; not the unrelated process, nor a non-orphan whose only reference is an argument (a user editor or command naming a worktree file)', JSON.stringify(r))
        check(['argsOnly', 'homeEnv', 'exe', 'tailf'].every(k => isAlive(procs[k].pid)), '--check kills nothing', JSON.stringify(r))
        r = srp(wt, rundir)
        execFileSync('sleep', ['0.3'])
        const stopped = pid => new RegExp(`^stopped: ${pid} `, 'm').test(r.out)
        check(r.code === 0 && ['argsOnly', 'homeEnv', 'exe', 'tailf'].every(k => stopped(procs[k].pid) && !isAlive(procs[k].pid)), 'stop mode stops every match (orphan with an argument under the root; HOME under .tmp; executable under the root; orphan tail -f on a run-dir file)', JSON.stringify(r))
        check(!/child of/.test(r.out) && isAlive(procs.argsChild.pid), 'no kinship expansion: nothing is matched for being a child or parent of a match, and a non-orphan argument-only process survives', JSON.stringify(r))
        check(isAlive(procs.unrelated.pid), 'a process that references no root survives, whatever it is named', JSON.stringify(r))
        check(srp('relative/path').code === 2 && srp('/').code === 2 && srp().code === 2, 'a relative root, the root directory, or no root exits 2')
        { const rc = spawnSync(bashPath, [path.join(scriptsDir, 'stop-run-processes'), '--check', wt], { cwd: wt, encoding: 'utf8' })
          check(rc.status === 2 && /working directory/.test(rc.stderr ?? ''), 'a root containing the caller\'s working directory is refused (a coordinating session stands there)', JSON.stringify({ code: rc.status, err: rc.stderr })) }

        // .tmp/ never reads as uncommitted work: a merged worktree holding only .tmp/ state is removed.
        const genv = { ...process.env, GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x' }
        const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env: genv, stdio: ['ignore', 'pipe', 'pipe'] })
        const repo = path.join(d, 'repo'); mkdirSync(repo)
        g(repo, 'init', '-q', '-b', 'main'); g(repo, 'commit', '-q', '--allow-empty', '-m', 'base')
        g(repo, 'worktree', 'add', '-q', '.worktrees/t', '-b', 't')
        const tw = path.join(repo, '.worktrees/t')
        writeFileSync(path.join(tw, 'f'), 'f'); g(tw, 'add', '.'); g(tw, 'commit', '-q', '-m', 't'); g(repo, 'merge', '-q', '--no-ff', '-m', 'm', 't')
        mkdirSync(path.join(tw, '.tmp', 'home'), { recursive: true }); writeFileSync(path.join(tw, '.tmp', 'home', 'state'), 's')
        const rr = spawnSync(bashPath, [path.join(scriptsDir, 'remove-task-worktree'), tw, 't', 'main'], { cwd: repo, encoding: 'utf8', env: genv })
        check(rr.status === 0 && /^removed: /m.test(rr.stdout ?? '') && !existsSync(tw), 'a merged worktree whose only extra state is in .tmp/ is removed (.tmp/ is git-excluded)', JSON.stringify({ code: rr.status, out: rr.stdout, err: rr.stderr }))
        g(repo, 'worktree', 'add', '-q', '.worktrees/t2', '-b', 't2')
        { const rp = srp('--check', repo); const rd = srp('--check', path.join(repo, '.worktrees'))
          check(rp.code === 2 && /nested/.test(rp.err) && rd.code !== 2, 'a root holding a worktree with worktrees nested under it (the main or an epic/integration checkout) is refused; the task-worktree directory is accepted', JSON.stringify({ rp, rd })) }
        }) } finally { rmSync(d, { recursive: true, force: true }) }
      }

      scenario('scripts: tree-deps — in-tree leaf blockers per open leaf; opaque when anything else gates it')
      {
        let dir = newFixture()
        let r = runScript(dir, 'tree-deps', ['R'])
        let j = null; try { j = JSON.parse(r.stdout) } catch {}
        const by = id => j?.beads.find(b => b.id === id)
        check(r.code === 0 && JSON.stringify(j?.beads.map(b => b.id)) === '["B","C","A","D","zz-1"]', 'one entry per open, non-epic, non-blocker in-tree bead, in dump order (closed Z, blocker X, out-of-tree O excluded)', r.stdout + r.stderr)
        check(JSON.stringify(by('C')) === '{"id":"C","deps":["B"],"opaque":false}' && JSON.stringify(by('B')) === '{"id":"B","deps":[],"opaque":false}', 'C waits on the in-tree leaf B; B on nothing', r.stdout)
        check(by('A')?.opaque === true && by('A')?.deps.length === 0, 'A, blocked by an out-of-tree bead, is opaque', r.stdout)
        check(by('D')?.opaque === true && by('D')?.deps.length === 0, 'D, blocked by an epic, is opaque', r.stdout)
        rmSync(dir, { recursive: true, force: true })

        const gated = baseList(); gated.find(b => b.id === 'S').dependencies.push(bl('A'))
        gated.find(b => b.id === 'zz-1').status = 'in_progress'
        dir = newFixture({ list: gated, closed: ['B'] })
        r = runScript(dir, 'tree-deps', ['R'])
        j = null; try { j = JSON.parse(r.stdout) } catch {}
        check(r.code === 0 && JSON.stringify(by('C')) === '{"id":"C","deps":[],"opaque":true}', 'a closed blocker is satisfied (C loses B); an ancestor epic with an open blocker makes its leaves opaque', r.stdout)
        check(by('zz-1')?.opaque === true, 'a bead claimed by hand (status in_progress) is opaque', r.stdout)
        rmSync(dir, { recursive: true, force: true })

        dir = newFixture()
        check(runScript(dir, 'tree-deps', ['nope']).code === 2, 'unknown EPIC_ID exits 2')
        rmSync(dir, { recursive: true, force: true })
      }

      scenario('scripts: review-bead — split creates or reuses the review bead before closing the task; reopen undoes it')
      {
        const dir = newFixture({ closed: ['O'] })   // A's out-of-tree blocker is done, so A can close
        let r = runScript(dir, 'review-bead', ['split', 'C'])
        check(r.code === 0 && r.stdout.trim() === '{"reviewBead":"S.r14","implClosed":false,"created":true}', 'C (blocked by open B): review bead created, and bd\'s refusal to close a blocked bead is reported, not forced', JSON.stringify(r))
        const created = JSON.parse(readFileSync(path.join(dir, 'list.json'), 'utf8')).find(b => b.id === 'S.r14')
        check(created?.title === 'review: C' && created?.parent === 'S' && JSON.stringify(created?.labels) === '["sp:review"]' && created?.dependencies.some(d => d.type === 'blocks' && d.depends_on_id === 'C'), 'the review bead: title "review: C", C\'s parent, sp:review, blocked by C', JSON.stringify(created))
        const create = calls(dir).find(c => c.startsWith('create'))
        check(/--no-inherit-labels/.test(create ?? '') && /--deps blocked-by:C/.test(create ?? ''), 'created with --no-inherit-labels and blocked-by the task', create)
        const order = calls(dir).filter(c => /^(create|close) /.test(c)).map(c => c.split(' ')[0])
        check(JSON.stringify(order) === '["create","close"]', 'the review bead exists before the task bead is closed', JSON.stringify(order))
        r = runScript(dir, 'review-bead', ['split', 'A'])
        check(r.code === 0 && JSON.parse(r.stdout).implClosed === true && JSON.stringify(JSON.parse(readFileSync(path.join(dir, 'list.json'), 'utf8')).find(b => b.title === 'review: A')?.labels) === '["sp:R","sp:review"]', 'the task\'s sp: labels carry over; an unblocked task closes', JSON.stringify(r))
        r = runScript(dir, 'review-bead', ['split', 'A'])
        check(r.code === 0 && JSON.parse(r.stdout).created === false && JSON.parse(r.stdout).reviewBead === 'R.r15', 'a second split reuses the open review bead', JSON.stringify(r))
        r = runScript(dir, 'review-bead', ['reopen', 'A', 'C'])
        check(r.code === 0 && r.stdout.trim() === '{"reopened":["A"]}' && !readFileSync(path.join(dir, 'closed.txt'), 'utf8').split('\n').includes('A'), 'reopen reopens the closed task only', JSON.stringify(r))
        check(runScript(dir, 'review-bead', ['split', 'nope']).code === 2 && runScript(dir, 'review-bead', ['bogus', 'A']).code === 2, 'unknown task or subcommand exits 2')
        rmSync(dir, { recursive: true, force: true })
      }

      scenario('scripts: tree-shape — super-design\'s graph-shape over the open tree, review beads dropped')
      {
        const withReview = baseList(); withReview.push(bead('R.r1', 'task', [bl('B'), pc('R')], { parent: 'R', labels: ['sp:review'] }))
        let dir = newFixture({ list: withReview })
        let r = runScript(dir, 'tree-shape', ['R'])
        const out = lines(r.stdout)
        // Open non-epic, non-blocker, non-review in-tree beads: A B C D zz-1 = 5. Longest wait chain:
        // D waits on epic S (its whole subtree), S's subtree is C -> B: depth 3.
        check(r.code === 0 && out[0] === 'shape: leaves 5 · depth 3 · width 1.7 · critical path: B → C → D', 'shape line: closed, blocker, review and out-of-tree beads excluded; the epic adds no depth; path in execution order', r.stdout + r.stderr)
        check(out.includes('edge: D <- S · epic · critical yes · depth 3→2') && out.includes('edge: C <- B · leaf · critical yes · depth 3→2'), 'candidate edges with the depth if each alone were removed', r.stdout)
        check(/^summary: /.test(out[out.length - 1]), 'ends with the summary line', r.stdout)
        rmSync(dir, { recursive: true, force: true })

        const cyc = baseList(); cyc.find(b => b.id === 'B').dependencies.push(bl('C'))
        dir = newFixture({ list: cyc })
        r = runScript(dir, 'tree-shape', ['R'])
        check(r.code === 0 && /depth 3/.test(r.stdout) && r.stderr.includes('wait cycle'), 'a wait cycle terminates, is reported on stderr, and its closing edge is ignored', JSON.stringify(r))
        rmSync(dir, { recursive: true, force: true })

        dir = newFixture()
        check(runScript(dir, 'tree-shape', ['nope']).code === 2, 'unknown EPIC_ID exits 2')
        rmSync(dir, { recursive: true, force: true })
      }
    }
  }

  // ===== summary =====
  console.log(`\n${passes} passed, ${failures} failed`)
  process.exit(failures ? 1 : 0)
}

export { run, liveArgs, oneTaskCanned, extractLedgerLines }
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e => { console.error(e); process.exit(1) })
