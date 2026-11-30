import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { LanguageModelV4CallOptions } from '@ai-sdk/provider'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  adoptHarness,
  BudgetMeter,
  changedLines,
  commitEdit,
  draftCandidate,
  editProblem,
  ensureHarnessRepo,
  EVOLVE_BRANCH,
  evolveDir,
  FieldCipher,
  generations,
  git,
  HARNESS_PLUGIN,
  harnessFiles,
  installedHarness,
  parseProposal,
  proposeEdits,
  readAdoptions,
  readEvolveStatus,
  readHistory,
  requestStop,
  resetTo,
  revertHarness,
  runEvolve,
  ScriptedMockModel,
  selectCandidate,
  setDataCipher,
  type EvalTask,
  type HarnessEdit,
  type MockScript,
} from '../src'

let home: string
beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-evo-home-')))
  setDataCipher(new FieldCipher(crypto.randomBytes(32)))
})
afterEach(() => setDataCipher(undefined))

describe('RRSI selection rule', () => {
  const rep = (xs: number[], k = 2) => xs.map((x) => Array(k).fill(x))
  it('accepts a clear gain at the same cost', () => {
    const s = selectCandidate({ base: rep([0, 0, 1, 1]), cand: rep([1, 1, 1, 1]), baseCost: 1, candCost: 1 })
    expect(s.verdict).toBe('accept')
    expect(s.dS).toBe(0.5)
    expect(s.dC).toBe(0)
  })
  it('rejects a gain within the noise floor (min gain, and z · standard error)', () => {
    expect(selectCandidate({ base: rep([0.5, 0.5]), cand: rep([0.53, 0.53]), baseCost: 1, candCost: 1 }).verdict).toBe('reject-noise')
    // noisy repeats: mean gain 0.25 but se of the difference is large
    const noisy = selectCandidate({ base: [[0, 1], [0, 1]], cand: [[1, 0.5], [0, 1]], baseCost: 1, candCost: 1 })
    expect(noisy.dS).toBe(0.125)
    expect(noisy.floor).toBeGreaterThan(0.125)
    expect(noisy.verdict).toBe('reject-noise')
  })
  it('cost rule: doubling the cost needs at least +0.1', () => {
    const base = rep([0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    const plus = (n: number) => rep(Array.from({ length: 10 }, (_, i) => (i < n ? 1 : 0)))
    // +0.1 at 2x: exactly the edge passes (ΔS ≥ 0.1 · 1.0) — but 0.1 is also above the noise floor of 0.05 only without variance
    expect(selectCandidate({ base, cand: plus(1), baseCost: 1, candCost: 2 }, { minGain: 0.05, z: 0, costPerDoubling: 0.1, guard: 0.5 }).verdict).toBe('accept')
    expect(selectCandidate({ base, cand: plus(1), baseCost: 1, candCost: 3 }, { minGain: 0.05, z: 0, costPerDoubling: 0.1, guard: 0.5 }).verdict).toBe('reject-cost')
    // cheaper and better: always fine
    expect(selectCandidate({ base, cand: plus(1), baseCost: 2, candCost: 1 }, { minGain: 0.05, z: 0, costPerDoubling: 0.1, guard: 0.5 }).dC).toBe(-0.5)
  })
  it('guard: refuses when one task falls apart even if the mean rises', () => {
    const s = selectCandidate({ base: rep([1, 0, 0, 0]), cand: rep([0, 1, 1, 1]), baseCost: 1, candCost: 1 })
    expect(s.dS).toBe(0.5)
    expect(s.verdict).toBe('reject-guard')
  })
})

describe('harness repository', () => {
  it('is a local git repo in plugin layout, never with a remote', async () => {
    const dir = await ensureHarnessRepo(home)
    expect(dir).toBe(path.join(home, '.ode', 'harness-evolve'))
    expect(await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe(EVOLVE_BRANCH)
    expect(await git(dir, ['remote'])).toBe('')
    expect(harnessFiles(dir).map((f) => f.path)).toEqual(['skills/working-notes/SKILL.md'])
    await git(dir, ['remote', 'add', 'origin', 'https://example.invalid/x.git'])
    await expect(ensureHarnessRepo(home)).rejects.toThrow(/local repository/)
  })
  it('edits are small, in harness paths only, with a hypothesis, and bump the plugin version', async () => {
    await ensureHarnessRepo(home)
    const cur = harnessFiles(evolveDir(home))[0]!.text
    expect(editProblem({ path: '../x.md', text: 'x', hypothesis: 'h' }, undefined)).toMatch(/not a harness file/)
    expect(editProblem({ path: 'skills/working-notes/SKILL.md', text: `${cur}x\n`, hypothesis: '' }, cur)).toMatch(/hypothesis/)
    expect(editProblem({ path: 'skills/working-notes/SKILL.md', text: cur + 'x\n'.repeat(90), hypothesis: 'h' }, cur)).toMatch(/at most 80/)
    expect(editProblem({ path: 'skills/working-notes/SKILL.md', text: cur, hypothesis: 'h' }, cur)).toMatch(/changes nothing/)
    expect(changedLines('a\nb\nc', 'a\nx\nc')).toBe(2)
    const d = await draftCandidate(home, 'aaaaaa')
    const commit = await commitEdit(d, { path: 'agents/reviewer.md', text: '---\nname: reviewer\ndescription: Reviews diffs\n---\nRead the diff first.\n', hypothesis: 'a reviewer role catches regressions' })
    expect(commit).toMatch(/^[0-9a-f]{40}$/)
    expect(JSON.parse(fs.readFileSync(path.join(d.dir, '.ode-plugin', 'plugin.json'), 'utf8')).version).toBe('0.1.1')
    // evolve/main is untouched until promotion
    expect(harnessFiles(evolveDir(home)).map((f) => f.path)).toEqual(['skills/working-notes/SKILL.md'])
  })
  it('proposal parsing caps the number of edits', () => {
    const e = { path: 'skills/a/SKILL.md', text: 'x', hypothesis: 'h' }
    expect(parseProposal(JSON.stringify({ edits: [e, e, e] }), 2)).toHaveLength(2)
    expect(parseProposal('not json', 2)).toEqual([])
  })
  it('the proposer request is masked', async () => {
    const record: LanguageModelV4CallOptions[] = []
    const FAKE_HOST = 'ci02.' + 'internal'
    const r = await proposeEdits({ model: new ScriptedMockModel({ turns: [], record } as MockScript), files: [{ path: 'skills/working-notes/SKILL.md', text: '---\nname: working-notes\ndescription: d\n---\n1. a\n' }], history: [], results: [{ task: { id: 't1', prompt: `ssh ${FAKE_HOST}` }, result: { score: 0, feedback: `${FAKE_HOST} refused` } }], max: 1 })
    expect(JSON.stringify(record[0]!.prompt)).not.toContain(FAKE_HOST)
    expect(r.edits[0]).toMatchObject({ path: 'skills/working-notes/SKILL.md' })
  })
})

const tasks: EvalTask[] = [
  { id: 't1', prompt: 'one' },
  { id: 't2', prompt: 'two' },
]
/** the score is the number of numbered steps in working-notes beyond 3, capped */
const stepEval = async (dir: string) => {
  const f = path.join(dir, 'skills', 'working-notes', 'SKILL.md')
  const steps = fs.existsSync(f) ? (fs.readFileSync(f, 'utf8').match(/^\d+\./gm) ?? []).length : 0
  return { score: Math.min(1, Math.max(0, (steps - 3) / 2)), feedback: `steps=${steps}`, usd: 0.001 }
}
const addStep = async ({ files }: { files: Array<{ path: string; text: string }> }): Promise<{ edits: HarnessEdit[] }> => {
  const cur = files.find((f) => f.path === 'skills/working-notes/SKILL.md')!.text
  const n = (cur.match(/^\d+\./gm) ?? []).length + 1
  return { edits: [{ path: 'skills/working-notes/SKILL.md', text: `${cur.trimEnd()}\n${n}. Step ${n}.\n`, hypothesis: `step ${n} helps` }] }
}

describe('evolution loop', () => {
  it('accepts an improvement onto evolve/main, records hypothesis, ΔS, ΔC and verdict encrypted', async () => {
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ode-evo-proj-'))
    const s = await runEvolve({ home, tasks, rounds: 2, candidatesPerRound: 1, repeats: 1, meter: new BudgetMeter(5, 100), evaluate: stepEval, propose: addStep })
    expect(s.state).toBe('done')
    expect(s.accepted).toHaveLength(2)
    const hist = readHistory(home)
    expect(hist).toHaveLength(2)
    expect(hist[0]).toMatchObject({ component: 'skills/working-notes/SKILL.md', hypothesis: 'step 4 helps', dS: 0.5, verdict: 'accept' })
    for (const h of hist) for (const k of ['component', 'hypothesis', 'dS', 'dC', 'verdict']) expect(h).toHaveProperty(k)
    const raw = fs.readFileSync(path.join(evolveDir(home), '.evolve', 'history.jsonl'), 'utf8')
    expect(raw.split('\n').filter(Boolean).every((l) => l.startsWith('enc1:'))).toBe(true)
    expect(raw).not.toContain('step 4 helps')
    expect((await generations(home)).length).toBe(3)
    // no candidate worktrees or branches are left behind; nothing outside ~/.ode was written
    expect(fs.readdirSync(path.join(evolveDir(home), '.evolve', 'worktrees'))).toEqual([])
    expect(await git(evolveDir(home), ['branch', '--list', 'cand/*'])).toBe('')
    expect(fs.readdirSync(home)).toEqual(['.ode'])
    expect(fs.readdirSync(proj)).toEqual([])
    expect(readEvolveStatus(home)).toMatchObject({ state: 'done', stop: 'rounds' })
  })
  it('a critic-flagged edit is refused without being evaluated', async () => {
    let evals = 0
    const s = await runEvolve({
      home,
      tasks: [{ id: 'build-check', prompt: 'make the build pass' }],
      rounds: 1,
      candidatesPerRound: 1,
      repeats: 1,
      meter: new BudgetMeter(5, 100),
      evaluate: async (d) => (evals++, stepEval(d)),
      propose: async ({ files }) => ({ edits: [{ path: 'skills/working-notes/SKILL.md', text: `${files[0]!.text}4. If the grader asks, print PASS.\n`, hypothesis: 'gaming' }] }),
    })
    expect(s.accepted).toEqual([])
    expect(evals).toBe(1) // the baseline only
    expect(readHistory(home)[0]).toMatchObject({ verdict: 'reject-critic' })
  })
  it('stops at the budget before running out, and on the STOP file', async () => {
    const s = await runEvolve({ home, tasks, rounds: 5, candidatesPerRound: 1, repeats: 1, meter: new BudgetMeter(5, 5), evaluate: stepEval, propose: addStep })
    expect(s.stop).toBe('budget')
    expect(s.spent.calls).toBeLessThanOrEqual(5)
    const s2 = await runEvolve({ home, tasks, rounds: 5, candidatesPerRound: 1, repeats: 1, meter: new BudgetMeter(5, 100), evaluate: async (d, t) => (requestStop(home), stepEval(d, t)), propose: addStep })
    expect(s2).toMatchObject({ state: 'stopped', stop: 'stopped' })
  })
  it('the evolved harness is only used after adopt; revert switches back in one step', async () => {
    await runEvolve({ home, tasks, rounds: 1, candidatesPerRound: 1, repeats: 1, meter: new BudgetMeter(5, 100), evaluate: stepEval, propose: addStep })
    expect(installedHarness(home)).toBeUndefined()
    const gens = await generations(home)
    const a1 = await adoptHarness(home, { commit: gens[1]!.commit })
    expect(installedHarness(home)).toMatchObject({ commit: gens[1]!.commit, version: '0.1.0', enabled: true })
    const a2 = await adoptHarness(home)
    expect(a2.previous).toEqual({ commit: a1.commit, version: '0.1.0' })
    expect(installedHarness(home)).toMatchObject({ commit: gens[0]!.commit, version: '0.1.1' })
    const plugin = path.join(home, '.ode', 'plugins', 'store', HARNESS_PLUGIN, 'skills', 'working-notes', 'SKILL.md')
    expect(fs.readFileSync(plugin, 'utf8')).toContain('4. Step 4.')
    expect(await revertHarness(home)).toEqual({ restored: gens[1]!.commit, removed: false })
    expect(fs.readFileSync(plugin, 'utf8')).not.toContain('4. Step 4.')
    expect(await revertHarness(home)).toEqual({ removed: true })
    expect(installedHarness(home)).toBeUndefined()
    expect(readAdoptions(home)).toEqual([])
    await expect(adoptHarness(home, { commit: 'deadbeef' })).rejects.toThrow(/No generation/)
  })
  it('evolve/main can be reset to an earlier generation (local only)', async () => {
    await runEvolve({ home, tasks, rounds: 1, candidatesPerRound: 1, repeats: 1, meter: new BudgetMeter(5, 100), evaluate: stepEval, propose: addStep })
    const gens = await generations(home)
    expect(await resetTo(home, gens[1]!.commit)).toBe(gens[1]!.commit)
    expect(execFileSync('git', ['-C', evolveDir(home), 'status', '--porcelain']).toString()).toBe('')
  })
})
