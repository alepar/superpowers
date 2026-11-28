// Exercise the canonical fence, including reconstructed/manual JSON arguments.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const doc = readFileSync(new URL('../../skills/super-roast/super-roast-workflow.md', import.meta.url), 'utf8')
const source = doc.match(/```javascript\n([\s\S]*?)\n```/)[1].replace('export const meta', 'const meta')
const run = new (async () => {}).constructor('args', 'agent', 'parallel', 'log', 'phase', source)
const ready = { coverage: 'complete', provenance: 'available', basis: 'Captured base/head and full changed-hunk inspection inventory verified at this source.' }
const bounded = { coverage: 'bounded', provenance: 'unavailable', basis: 'Four reported inspection ranges; remaining source and archived digest provenance unresolved.' }
const unknown = { coverage: 'unknown', provenance: 'unknown', basis: '' }
const finding = (i = 0) => ({ claim: `defect ${i}`, location: `a.js:${i + 1}`, category: 'core1', external: false, evidence: 'observed' })
const vote = (verdict = 'CONFIRM', severity = 'Should-fix') => ({ verdict, severity, evidence: 'source evidence' })
const report = (verdict = 'clean (0 nits)', body = '') => ({ verdict, reportMarkdown: `super-roast verdict: ${verdict}\ncoverage: reporter supplied\n\n${body}`, confirmedCount: 0, escalations: [] })

async function execute(options = {}) {
  const lane = options.lane ?? 'core1'
  const names = options.lane ? [lane] : Array.from({ length: options.scouts ?? 9 }, (_, i) => `core${i + 1}`)
  const calls = [], reporterPrompts = []
  const args = {
    mode: 'pr', iteration: 2, priorReport: 'prior report', profile: 'local tooling', inputs: 'captured audit', independence: 'same-family (test) · rung: manual fan-out',
    prompts: { triage: 'triage', scouts: Object.fromEntries(names.map(n => [n, 'scout'])), dedupe: '{{FINDINGS_JSON}}', seats: { reproduce: '{{FINDING_JSON}}', refute: '{{FINDING_JSON}}', ground: '{{FINDING_JSON}}' } },
    config: { coreLanes: names },
    ...options.args,
  }
  args.prompts.reporter ??= '{{COVERAGE_JSON}}\n{{PACKETS_JSON}}\n{{FIXES_CHECKED}}'
  if ('readiness' in options) args.reviewReadiness = options.readiness
  const agent = async (prompt, o) => {
    calls.push(o.label)
    if (o.label === 'triage') return { lanes: [], domains: [] }
    if (o.label.startsWith('scout:')) return options.deadScout && o.label === `scout:${lane}` ? null : { findings: o.label === `scout:${lane}` ? options.findings ?? [] : [], ...(o.label === `scout:${lane}` && options.fixesChecked ? { fixesChecked: options.fixesChecked } : {}), ...(o.label === `scout:${lane}` && options.inspection ? { inspection: options.inspection } : {}) }
    if (o.label === 'dedupe') return { groups: (options.findings ?? []).map((_, i) => ({ ids: [i], suggestedSeverity: 'Should-fix', rank: i })) }
    if (o.label.startsWith('judge:')) return options.seatVote ? options.seatVote(o.label) : vote()
    if (o.label === 'reporter') { reporterPrompts.push(prompt); return options.reporterFailed ? null : options.report ?? report() }
    throw Error(`unexpected call ${o.label}`)
  }
  const parallel = fns => Promise.all(fns.map(f => Promise.resolve().then(f).catch(() => null)))
  const result = await run(options.stringify ? JSON.stringify(args) : args, agent, parallel, () => {}, () => {})
  return { result, calls, reporterPrompts }
}
function noConvergence(result) {
  assert.ok(!result.verdict.includes('[converged]'), result.verdict)
  assert.ok(!result.reportMarkdown.split('\n')[0].includes('[converged]'), result.reportMarkdown.split('\n')[0])
}

test('bounded post-cap source: nine live scouts, empty packets, reporter limitation survives', async () => {
  const body = 'Bounded inspected hunks only. Remaining hunks and provenance gaps remain unreviewed.\nNative qualification, cleanup and final full-suite measurement remain outstanding.'
  const { result, calls } = await execute({ readiness: bounded, args: { iteration: 'post-cap audit' }, report: report('clean (1 nits) [low coverage]', body) })
  noConvergence(result)
  assert.ok(result.verdict.includes('[low coverage]'))
  assert.ok(result.reportMarkdown.startsWith('super-roast verdict: clean (1 nits) [low coverage]'))
  assert.ok(result.reportMarkdown.includes(body))
  assert.equal(result.coverage.lowCoverage, false, 'stage completion stays independent')
  assert.deepEqual(result.coverage.reviewReadiness, bounded)
  assert.equal(result.coverage.convergenceEligible, false)
  assert.equal(calls.length, 11, 'no deduper or judges on empty candidates')
})

test('complete supported source with available provenance converges', async () => {
  const { result, reporterPrompts } = await execute({ readiness: ready })
  assert.equal(result.verdict, 'clean (0 nits) [converged]')
  assert.ok(result.reportMarkdown.startsWith(`super-roast verdict: ${result.verdict}`))
  assert.ok(result.reportMarkdown.includes('review readiness: coverage complete, provenance available'))
  assert.ok(reporterPrompts[0].includes(JSON.stringify(ready)))
})

for (const [name, readiness] of [
  ['bounded', bounded], ['complete with unknown provenance', { ...ready, provenance: 'unknown' }],
  ['unknown coverage', { ...ready, coverage: 'unknown' }], ['missing', undefined],
  ['null', null], ['array', []], ['invalid enum', { ...ready, coverage: 'all' }],
  ['empty basis', { ...ready, basis: '  ' }], ['non-string basis', { ...ready, basis: 1 }],
  ['missing provenance', { coverage: 'complete', basis: 'evidence' }],
]) test(`nonready source cannot converge: ${name}`, async () => {
  const { result } = await execute({ readiness, report: report('clean (0 nits) [converged]') })
  noConvergence(result)
  assert.equal(result.coverage.convergenceEligible, false)
  assert.equal(result.coverage.lowCoverage, false)
  assert.ok(result.verdict.includes('[review readiness incomplete]'))
  assert.ok(result.reportMarkdown.includes('review readiness:'))
  if (['missing', 'null', 'array', 'invalid enum', 'empty basis', 'non-string basis', 'missing provenance'].includes(name)) assert.deepEqual(result.coverage.reviewReadiness, unknown)
})

for (const iteration of [1, '1']) test(`first iteration ${typeof iteration} with stray prior never converges`, async () => {
  const { result } = await execute({ readiness: ready, args: { iteration }, report: report('clean (0 nits) [converged]') })
  noConvergence(result)
  assert.equal(result.coverage.emptyLateRound, false)
})
for (const iteration of [2, '2', 'post-cap audit']) test(`late iteration ${iteration} requires prior and readiness`, async () => {
  const { result } = await execute({ readiness: ready, args: { iteration } })
  assert.ok(result.verdict.includes('[converged]'))
  noConvergence((await execute({ readiness: ready, args: { iteration, priorReport: '' } })).result)
})

test('reporter low coverage survives even complete empty late round', async () => {
  const { result } = await execute({ readiness: ready, report: report('clean (0 nits) [low coverage] [converged]') })
  noConvergence(result)
  assert.ok(result.verdict.includes('[low coverage]'))
})
test('reportMarkdown-only coverage qualifier survives header enforcement', async () => {
  const rep = report('clean (0 nits) [low coverage]', 'Bounded prose retained.'); rep.verdict = 'clean (0 nits)'
  const { result } = await execute({ readiness: ready, report: rep })
  noConvergence(result)
  assert.ok(result.verdict.includes('[low coverage]'))
})
for (const tagPath of ['verdict-only', 'header-only', 'verdict-and-header']) test(`reporter readiness veto survives optimistic caller readiness: ${tagPath}`, async () => {
  const tag = ' [review readiness incomplete]'
  const rep = report('clean (0 nits)', 'Native qualification remains outstanding.')
  if (tagPath !== 'header-only') rep.verdict += tag
  if (tagPath !== 'verdict-only') rep.reportMarkdown = rep.reportMarkdown.replace('super-roast verdict: clean (0 nits)', 'super-roast verdict: clean (0 nits)' + tag)
  const { result } = await execute({ readiness: ready, report: rep })
  noConvergence(result)
  assert.ok(result.verdict.includes('[review readiness incomplete]'))
  assert.ok(result.reportMarkdown.startsWith(`super-roast verdict: ${result.verdict}`))
  assert.deepEqual(result.coverage.reviewReadiness, ready, 'caller evidence remains attributed to caller')
  assert.equal(result.coverage.lowCoverage, false)
  assert.ok(result.reportMarkdown.includes('Native qualification remains outstanding.'))
})
test('reporter source limitation header survives alongside authoritative execution metrics', async () => {
  const limitation = 'bounded source inspection; provenance unavailable'
  const rep = report('clean (0 nits) [review readiness incomplete]', 'Historical native qualification hold remains outstanding.')
  rep.reportMarkdown = rep.reportMarkdown.replace('coverage: reporter supplied', `coverage: ${limitation}`)
  const { result } = await execute({ readiness: ready, report: rep })
  assert.ok(result.reportMarkdown.includes(limitation), result.reportMarkdown)
  assert.ok(result.reportMarkdown.includes('coverage: scouts 9/9'))
  assert.ok(result.reportMarkdown.includes('review readiness: coverage complete, provenance available'))
  assert.ok(result.reportMarkdown.includes('Historical native qualification hold remains outstanding.'))
  noConvergence(result)
})

test('dead scout, panel cap and reporter failure retain independent stage guards', async () => {
  for (const options of [{ deadScout: true }, { args: { config: { coreLanes: ['core1'], panelCap: 0 } }, findings: [finding()] }, { reporterFailed: true }]) {
    const { result } = await execute({ readiness: ready, report: report('clean (0 nits) [converged]'), ...options })
    noConvergence(result)
    assert.ok(result.verdict.includes(options.findings ? '[panel-capped: 1 unverified]' : '[low coverage]'))
  }
})
test('nonempty packets need reporter judgment; affirmative readiness alone never forces convergence', async () => {
  noConvergence((await execute({ readiness: ready, findings: [finding()], report: report('Should-fix (1 confirmed)') })).result)
  assert.ok((await execute({ readiness: ready, findings: [finding()], report: report('Should-fix (1 confirmed) [converged]') })).result.verdict.includes('[converged]'))
})
test('an unjudged prior Blocking withholds convergence; fix checks reach the reporter', async () => {
  const delta = n => `delta vs prior: 0 new confirmed (0 Blocking) · 0 carried (0 Blocking) · 0 resolved · 0 regressed (0 Blocking) · 0 punch-listed (open) · ${n} unjudged (open) (${n} Blocking)`
  for (const verdict of ['clean (0 nits)', 'clean (0 nits) [converged]']) {
    const { result } = await execute({ readiness: ready, report: report(verdict, delta(1)) })
    noConvergence(result)
    assert.ok(result.enforcement.some(e => e.includes('1 prior Blocking unjudged (open)')), result.enforcement.join('; '))
  }
  const fixesChecked = [{ prior: '[Blocking] a.js:1', held: true, evidence: 'a.js:1 now guards the null' }]
  const { result, reporterPrompts } = await execute({ readiness: ready, fixesChecked, report: report('clean (0 nits) [converged]', delta(0)) })
  assert.ok(result.verdict.includes('[converged]'), result.verdict)
  assert.ok(reporterPrompts[0].includes(JSON.stringify([{ ...fixesChecked[0], lane: 'core1' }])), reporterPrompts[0])
})
test('the engine counts unjudged prior Blocking itself, whatever the reporter delta term says', async () => {
  const priorReport = '## Confirmed findings\n- [Blocking] a.js:1 — old defect\n- [Should-fix] a.js:9 — minor\n## Prior findings (no current packet)\n- [Blocking] b.js:2 — older defect (unjudged (open))\n- [Blocking] c.js:3 — fixed earlier (resolved)\n'
  const withheld = (result, locs) => {
    noConvergence(result)
    assert.ok(result.enforcement.includes(`converged: withheld, ${locs.length} prior Blocking unjudged (open): ${locs.join('; ')}`), result.enforcement.join('; '))
  }
  // No delta line at all; a held: false check is not resolving evidence.
  withheld((await execute({ readiness: ready, args: { priorReport }, report: report('clean (0 nits) [converged]') })).result, ['a.js:1', 'b.js:2'])
  const fixesChecked = [{ prior: '[Blocking] a.js:1', held: false, evidence: 'still unguarded' }, { prior: '[Blocking] b.js:2', held: true, evidence: 'guarded' }]
  withheld((await execute({ readiness: ready, args: { priorReport }, fixesChecked, report: report('clean (0 nits) [converged]') })).result, ['a.js:1'])
  // Seat evidence on a current packet at the location, or a punch-listed key, also clears it.
  const judged = await execute({ readiness: ready, args: { priorReport }, findings: [finding(0)], fixesChecked: fixesChecked.slice(1), report: report('Should-fix (1 confirmed) [converged]') })
  assert.ok(judged.result.verdict.includes('[converged]'), judged.result.enforcement.join('; '))
  const punched = await execute({ readiness: ready, args: { priorReport, punchListed: '[Blocking] a.js:1\n[Blocking] b.js:2' }, report: report('clean (0 nits) [converged]') })
  assert.ok(punched.result.verdict.includes('[converged]'), punched.result.enforcement.join('; '))
})
test('fix-regression tag skips punch-listed keys and touches only Confirmed findings', async () => {
  const body = '## Confirmed findings\n- [Nit] a.js:1 — defect 0\n- [Should-fix] a.js:2 — defect 1\n## Prior findings (no current packet)\n- [Should-fix] a.js:2 — defect 1 (unjudged (open))\n'
  const { result } = await execute({ lane: 'regression', findings: [finding(0), finding(1)], report: report('Should-fix (2 confirmed)', body), args: { punchListed: '[Nit] a.js:1', config: { coreLanes: ['regression'] } } })
  const lines = result.reportMarkdown.split('\n')
  assert.ok(lines.includes('- [Nit] a.js:1 — defect 0 [lanes: regression]'), result.reportMarkdown)
  assert.ok(lines.includes('- [Should-fix] a.js:2 — defect 1 [lanes: regression] [fix-regression]'), result.reportMarkdown)
  assert.ok(lines.includes('- [Should-fix] a.js:2 — defect 1 (unjudged (open))'), result.reportMarkdown)
  assert.deepEqual(result.fixRegressions.map(f => f.location), ['a.js:2'])
})
test('a scout reporting incomplete inspection is lost coverage, never a clean lane', async () => {
  const { result } = await execute({ readiness: ready, inspection: { complete: false, reason: 'git show failed: captured head missing' }, report: report('clean (0 nits) [converged]') })
  noConvergence(result)
  assert.equal(result.coverage.lowCoverage, true)
  assert.deepEqual(result.coverage.scoutsLimited, ['core1 (git show failed: captured head missing)'])
  assert.ok(result.reportMarkdown.split('\n').some(l => l.startsWith('coverage:') && l.includes('inspection incomplete: core1 (git show failed')), result.reportMarkdown)
  assert.ok(result.verdict.includes('[low coverage]'))
})
test('scouts need not return category; the engine stamps the dispatching lane', async () => {
  const bare = { claim: 'defect', location: 'a.js:1', external: false, evidence: 'observed' }
  const { result } = await execute({ readiness: ready, findings: [bare], report: report('Should-fix (1 confirmed)') })
  assert.deepEqual(result.coverage.laneYield.core1, { found: 1, confirmed: 1, unique: 1, refuted: 0 })
})
test('reporter coverage line is kept beside the engine coverage line; independence comes from args', async () => {
  const rep = report('clean (0 nits)', '## Confirmed findings\n- none')
  rep.reportMarkdown = rep.reportMarkdown.replace('coverage: reporter supplied\n', 'reporter coverage: only two of five hunks inspected\n')
  const { result } = await execute({ readiness: ready, report: rep })
  const head = result.reportMarkdown.split('\n').slice(0, result.reportMarkdown.split('\n').findIndex(l => l.startsWith('## ')))
  assert.equal(head.filter(l => l.startsWith('reporter coverage:')).length, 1, head.join('\n'))
  assert.ok(head.includes('reporter coverage: only two of five hunks inspected'), head.join('\n'))
  assert.ok(head.indexOf('reporter coverage: only two of five hunks inspected') > head.findIndex(l => l.startsWith('coverage:')), head.join('\n'))
  assert.ok(head.includes('independence: same-family (test) · rung: manual fan-out'), head.join('\n'))
  // A stated source limit vetoes convergence even without the [low coverage] tag.
  const empty = await execute({ readiness: ready, report: { ...rep, verdict: 'clean (0 nits) [converged]' } })
  noConvergence(empty.result)
  assert.ok(empty.result.verdict.includes('[low coverage]'), empty.result.verdict)
  const bare = await execute({ readiness: ready, args: { independence: undefined }, report: report('clean (0 nits)') })
  assert.ok(bare.result.reportMarkdown.includes('independence: unknown — args.independence not supplied'), bare.result.reportMarkdown)
})
test('a Prior findings status counts only as the last thing on the line, for the engine as for findings-ledger', async () => {
  const priorReport = '## Confirmed findings\n- none\n## Prior findings (no current packet)\n- [Blocking] b.js:2 — older defect (unjudged (open))\n- [Blocking] d.js:4 — note quotes (unjudged (open)) mid-line (resolved)\n'
  const { result } = await execute({ readiness: ready, args: { priorReport }, report: report('clean (0 nits) [converged]') })
  noConvergence(result)
  assert.ok(result.enforcement.includes('converged: withheld, 1 prior Blocking unjudged (open): b.js:2'), result.enforcement.join('; '))
})
test('the fallback report carries prior entries forward, so the next round still withholds convergence', async () => {
  const priorReport = '## Confirmed findings\n- [Blocking] a.js:1 — old defect [lanes: core1]\n- [Should-fix] a.js:9 — minor\n## Prior findings (no current packet)\n- [Blocking] b.js:2 — older defect (unjudged (open))\n- [Nit] c.js:3 — gone (resolved)\n'
  const fixesChecked = [{ prior: '[Should-fix] a.js:9', held: true, evidence: 'a.js:9 fixed' }]
  const round2 = await execute({ readiness: ready, args: { priorReport }, fixesChecked, reporterFailed: true })
  const md = round2.result.reportMarkdown
  noConvergence(round2.result)
  assert.ok(md.includes('delta vs prior: 0 new confirmed (0 Blocking) · 0 carried (0 Blocking) · 1 resolved · 0 regressed (0 Blocking) · 0 punch-listed (open) · 2 unjudged (open) (2 Blocking)'), md)
  const lines = md.split('\n')
  assert.ok(lines.includes('## Prior findings (no current packet)'), md)
  assert.ok(lines.includes('- [Blocking] a.js:1 — old defect (unjudged (open))'), md)
  assert.ok(lines.includes('- [Blocking] b.js:2 — older defect (unjudged (open))'), md)
  assert.ok(lines.includes('- [Should-fix] a.js:9 — minor (resolved)'), md)
  assert.ok(!md.includes('c.js:3'), 'a resolved prior entry is not tracked again')
  // Round 3 reads the fallback report as its prior: both Blocking stay held until checked.
  const round3 = await execute({ readiness: ready, args: { iteration: 3, priorReport: md }, report: report('clean (0 nits) [converged]') })
  assert.ok(round3.result.enforcement.includes('converged: withheld, 2 prior Blocking unjudged (open): a.js:1; b.js:2'), round3.result.enforcement.join('; '))
  const held = [{ prior: '[Blocking] a.js:1', held: true, evidence: 'fixed' }, { prior: '[Blocking] b.js:2', held: true, evidence: 'fixed' }]
  const round3held = await execute({ readiness: ready, args: { iteration: 3, priorReport: md }, fixesChecked: held, report: report('clean (0 nits) [converged]') })
  assert.ok(round3held.result.verdict.includes('[converged]'), round3held.result.enforcement.join('; '))
  // Round 1 fallback has neither.
  const r1 = await execute({ readiness: ready, args: { iteration: 1, priorReport: '' }, reporterFailed: true })
  assert.ok(!r1.result.reportMarkdown.includes('delta vs prior:') && !r1.result.reportMarkdown.includes('## Prior findings'), r1.result.reportMarkdown)
})
test('a precondition UNVERIFIED vote is a lost seat: the panel escalates and coverage records it', async () => {
  const pre = { verdict: 'UNVERIFIED', severity: 'FYI', evidence: 'precondition: git show failed for the captured head' }
  const { result } = await execute({ readiness: ready, findings: [finding()], seatVote: l => l.startsWith('judge:refute') ? pre : vote(), report: report('Should-fix (1 confirmed)') })
  assert.equal(result.routeCounts['escalate:dead-seat'], 1, JSON.stringify(result.routeCounts))
  assert.equal(result.coverage.lowCoverage, true)
})
test('the fallback delta counts a confirmed fix-regression as regressed', async () => {
  const priorReport = '## Confirmed findings\n- [Should-fix] a.js:1 — old defect\n'
  const { result } = await execute({ lane: 'regression', readiness: ready, findings: [finding(0), finding(1)], reporterFailed: true, args: { priorReport, config: { coreLanes: ['regression'] } } })
  assert.ok(result.reportMarkdown.includes('delta vs prior: 0 new confirmed (0 Blocking) · 0 carried (0 Blocking) · 0 resolved · 2 regressed (0 Blocking) ·'), result.reportMarkdown)
})
test('the reporter template delta line parses with the engine and findings-ledger readers', () => {
  const reporter = readFileSync(new URL('../../skills/super-roast/reporter-prompt.md', import.meta.url), 'utf8')
  const tpl = reporter.split('\n').find(l => l.startsWith('delta vs prior: <X>'))
  assert.ok(tpl, 'template delta line found')
  const filled = tpl.replace('<X>', '1').replace('<xB>', '1').replace('<Y>', '2').replace('<yB>', '3').replace('<Z>', '4').replace('<W>', '5').replace('<wB>', '6').replace('<P>', '7').replace('<U>', '8').replace('<uB>', '9')
  assert.ok(!/<[^>]+>/.test(filled), filled)
  // Engine reader (super-roast-workflow.md enforce): the unjudged Blocking term.
  assert.equal((filled.match(/(\d+) unjudged \(open\) \((\d+) Blocking\)/) ?? [])[2], '9')
  // findings-ledger reader (sed -E): the carried and regressed Blocking terms.
  assert.equal((filled.match(/.*[^0-9]([0-9]+) carried \(([0-9]+) Blocking\).*/) ?? [])[2], '3')
  assert.equal((filled.match(/.*[^0-9]([0-9]+) regressed \(([0-9]+) Blocking\).*/) ?? [])[2], '6')
  const ledger = readFileSync(new URL('../../skills/super-design/scripts/findings-ledger', import.meta.url), 'utf8')
  assert.ok(ledger.includes('carried \\(([0-9]+) Blocking\\)') && ledger.includes('regressed \\(([0-9]+) Blocking\\)'), 'findings-ledger still reads these terms')
  assert.ok(doc.includes('(\\d+) unjudged \\(open\\) \\((\\d+) Blocking\\)'), 'engine still reads the unjudged term')
})
test('Blocking verdict cannot carry reporter-supplied convergence', async () => {
  for (const findings of [[], [finding()]]) noConvergence((await execute({ readiness: ready, findings, report: report('Blocking (1 confirmed) [converged]') })).result)
})
test('manual reconstructed arguments and JSON-string arguments use identical gate', async () => {
  for (const stringify of [false, true]) {
    noConvergence((await execute({ stringify, report: report('clean (0 nits) [converged]') })).result)
    assert.ok((await execute({ stringify, readiness: ready })).result.verdict.includes('[converged]'))
  }
})

// Documented dryRun scenarios, executed locally with deterministic structured-output stubs.
// Synthetic readiness is a fixture for qualifier topology, never a source-coverage claim.
const stub = value => `You are a stub. Call no tools. Return exactly this JSON as your structured output: ${JSON.stringify(value)}`
async function topology(variant) {
  const calls = []
  const design = variant.startsWith('design')
  const names = design ? ['core1', 'core2', 'core3', 'core4', 'core5'] : ['core1', 'core2', 'core3']
  const raw1 = [0, 1, 2, 3].map(i => finding(i))
  const raw2 = [4, 5, 6, 7].map(i => ({ ...finding(i === 4 ? 0 : i), category: 'core2' }))
  const stubs = {
    triage: stub({ lanes: design ? [] : ['data-migrations'], domains: variant === 'design-domain' ? ['queueing'] : [] }),
    ...Object.fromEntries([...names, 'data-migrations', 'domain:queueing', 'security', 'maintainer'].map(n => [`scout:${n}`, stub({ findings: n === 'core1' ? (design ? [finding()] : raw1) : n === 'core2' && !design ? raw2 : [] })])),
    dedupe: stub({ groups: design ? [{ ids: [0], suggestedSeverity: 'Blocking', rank: 1 }] : [
      { ids: [0, 4], suggestedSeverity: 'Blocking', rank: 1 },
      { ids: [1], suggestedSeverity: 'Should-fix', rank: 2 },
      ...[2, 3, 5, 6, 7].map((id, i) => ({ ids: [id], suggestedSeverity: i === 2 || i === 3 ? 'FYI' : 'Nit', rank: i + 3 })),
    ] }),
    'seat:reproduce:panel': stub(vote('CONFIRM', 'Blocking')),
    'seat:ground:panel': stub(vote(variant === 'unsettled' ? 'UNVERIFIED' : 'CONFIRM', variant === 'unsettled' ? 'FYI' : 'Blocking')),
    'seat:refute:panel': stub(vote('REJECT', 'FYI')),
    'seat:refute:spot': stub(vote('CONFIRM', 'Should-fix')),
    reporter: variant === 'dead-reporter' ? 'You are a stub. Call no tools. Reply with the single word: none' : stub({ ...report('Blocking (1 confirmed)'), reportMarkdown: '# stub report', confirmedCount: 1 }),
  }
  const args = {
    mode: design ? 'design' : 'pr', dryRun: true, iteration: 1, reviewReadiness: { ...ready, basis: 'Synthetic topology fixture only.' },
    prompts: { stubs, dedupe: '', seats: { reproduce: '', refute: '', ground: '' }, reporter: '' },
    config: { coreLanes: names, coreLenses: names, widenLenses: ['security', 'maintainer'], remainderCap: 3 },
    // The assembler's default scope: no stub location is out of scope, so the topology is unchanged.
    ...(variant === 'canonical-scoped' ? { scope: { root: '/repo', exclude: ['docs/superpowers/runs/**', 'evidence/**', 'vendor/**', 'third_party/**', '**/*.log', '**/*.jsonl'], keep: ['docs/superpowers/runs/*/[0-9]*-design.md'], include: [], sources: ['defaults'] } } : {}),
  }
  const agent = async (prompt, o) => { calls.push(o); assert.equal(o.effort, 'low'); const json = prompt.split('structured output: ')[1]; return json ? JSON.parse(json) : null }
  const parallel = fns => Promise.all(fns.map(f => Promise.resolve().then(f).catch(() => null)))
  return { result: await run(args, agent, parallel, () => {}, () => {}), calls }
}
for (const variant of ['canonical', 'canonical-scoped', 'dead-reporter', 'unsettled', 'design-domain', 'design-widen']) test(`documented dryRun topology: ${variant}`, async () => {
  const { result, calls } = await topology(variant)
  const design = variant.startsWith('design')
  assert.equal(calls.length, design ? (variant === 'design-domain' ? 12 : 13) : variant === 'dead-reporter' ? 23 : 22)
  assert.equal(result.coverage.scoutsDispatched, design ? (variant === 'design-domain' ? 6 : 7) : 4)
  assert.equal(result.coverage.rawFindings, design ? 1 : 8)
  assert.equal(result.coverage.dedupedFindings, design ? 1 : 7)
  assert.equal(result.coverage.beyondCap, design ? 0 : 2)
  assert.equal(result.coverage.promotedCount, design ? 0 : 3)
  assert.equal(result.coverage.judgeCompletionPct, 100)
  assert.equal(result.coverage.lowCoverage, false)
  assert.equal(result.coverage.convergenceEligible, false, 'first iteration cannot converge')
  assert.deepEqual(result.routeCounts, variant === 'unsettled' ? { 'escalate:unsettled-panel': 2, confirmed: 3 } : { confirmed: design ? 1 : 5 })
  assert.equal(result.reporterFailed, variant === 'dead-reporter')
  assert.equal(result.verdict, variant === 'dead-reporter' ? 'Blocking (5 confirmed) [low coverage]' : 'Blocking (1 confirmed)')
  assert.ok(result.reportMarkdown.startsWith(`super-roast verdict: ${result.verdict}`))
  if (variant === 'canonical-scoped') assert.equal(result.coverage.outOfScopeDropped, 0)
  if (variant.startsWith('canonical')) assert.equal(result.seatAgreement, 'seat-agreement: panels 5 · rr 0.60 · rg 1.00 · fg 0.60 · unanimous 0.60 · ground-loo 1.00 (n=3) · reproduce 5/0/0 · refute 3/2/0 · ground 5/0/0')
  if (variant === 'unsettled') assert.equal(result.escalations.length, 2)
  if (design) assert.equal(calls.some(o => o.label === 'scout:security'), variant === 'design-widen')
})


// Consumer compatibility: pass actual canonical-engine reports to the actual ledger script.
// An omitted old Blocking in an unqualified source round must remain open, in either loop.
for (const loop of ['code', 'design']) for (const scenario of ['bounded', 'missing', 'reporter-verdict-veto', 'reporter-header-veto', 'ready']) {
  test(`engine to findings-ledger: ${loop} ${scenario}`, async () => {
    const prior = 'super-roast verdict: Blocking (1 confirmed)\ninputs: captured source\n## Confirmed findings\n- [Blocking] unreviewed.js:1 — existing defect in unreviewed source\n'
    const rep = report('clean (0 nits)', '## Confirmed findings\n- none\n')
    if (scenario === 'reporter-verdict-veto') rep.verdict += ' [review readiness incomplete]'
    if (scenario === 'reporter-header-veto') rep.reportMarkdown = rep.reportMarkdown.replace('super-roast verdict: clean (0 nits)', 'super-roast verdict: clean (0 nits) [review readiness incomplete]')
    const { result } = await execute({
      readiness: scenario === 'bounded' ? bounded : scenario === 'missing' ? undefined : ready,
      // A ready round converges only once a fix check resolves the prior Blocking.
      fixesChecked: [{ prior: '[Blocking] unreviewed.js:1', held: true, evidence: 'defect gone' }],
      report: rep,
      args: { priorReport: prior, mode: loop === 'code' ? 'pr' : 'design', config: loop === 'code' ? { coreLanes: ['core1'] } : { coreLenses: ['core1'], widenLenses: [] } },
    })
    const dir = mkdtempSync(join(tmpdir(), 'convergence-ledger-'))
    try {
      writeFileSync(join(dir, 'r1.md'), prior)
      writeFileSync(join(dir, 'r2.md'), result.reportMarkdown)
      const ledger = spawnSync('bash', [fileURLToPath(new URL('../../skills/super-design/scripts/findings-ledger', import.meta.url)), '--loop', loop, '--out', join(dir, 'ledger.md'), '--report', `1=${join(dir, 'r1.md')}`, '--report', `2=${join(dir, 'r2.md')}`], { encoding: 'utf8' })
      assert.equal(ledger.status, 0, ledger.stderr)
      const text = readFileSync(join(dir, 'ledger.md'), 'utf8')
      const row = text.split('\n').find(l => l.startsWith('- [Blocking] unreviewed.js:1'))
      assert.ok(row, text)
      assert.equal(result.coverage.lowCoverage, false, 'source qualification never changes stage completion')
      if (scenario === 'ready') {
        assert.ok(row.includes(' · resolved@r2 · '), text)
        assert.ok(text.includes('degraded=none'), text)
        assert.ok(result.verdict.includes('[converged]'))
        assert.ok(!result.verdict.includes('[low coverage]'))
      } else {
        assert.ok(row.includes(' · open · '), text)
        assert.ok(!row.includes('resolved@'), text)
        assert.ok(text.includes('degraded=r2'), text)
        assert.match(text, /not-computable=[^\n]*no-progress/, 'degraded absence-based trigger stays unavailable')
        assert.ok(result.verdict.includes('[low coverage]'), result.verdict)
        assert.ok(result.verdict.includes('[review readiness incomplete]'), result.verdict)
        assert.ok(result.reportMarkdown.startsWith(`super-roast verdict: ${result.verdict}`))
        noConvergence(result)
      }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
}
