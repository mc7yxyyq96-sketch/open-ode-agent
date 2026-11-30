import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  annealed,
  BudgetMeter,
  cleanPolicyFile,
  criticReasons,
  deleteEvalSet,
  estimateEvolve,
  estimateOptimize,
  evolveSettings,
  FieldCipher,
  listEvalSets,
  loadEvalSet,
  loadEnterprisePolicy,
  loadSettings,
  optimizeSettings,
  saveEvalSet,
  SelfImproveError,
  setDataCipher,
} from '../src'

const FAKE_KEY = 'sk-' + 'test' + 'AbCdEfGhIjKlMnOpQrStUv0123'
let home: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'ode-si-home-'))
  setDataCipher(new FieldCipher(crypto.randomBytes(32)))
})
afterEach(() => setDataCipher(undefined))

describe('switches and budgets', () => {
  it('both features are on by default with a budget', () => {
    expect(optimizeSettings(undefined)).toEqual({ enabled: true, allowed: true, locked: false, maxUsd: 2, maxMetricCalls: 40 })
    expect(evolveSettings(undefined)).toEqual({ enabled: true, allowed: true, locked: false, maxUsd: 5, maxRounds: 3 })
  })
  it('the user can switch them off and change the budget', () => {
    expect(optimizeSettings({ optimize: { enabled: false, maxUsd: 7, maxMetricCalls: 12 } })).toMatchObject({ enabled: false, maxUsd: 7, maxMetricCalls: 12 })
  })
  it('a managed policy locks them off and caps the budget', () => {
    const managed = path.join(home, 'policy.json')
    fs.writeFileSync(managed, JSON.stringify({ optimize: { allowed: false }, evolve: { maxUsd: 1 } }))
    const p = loadEnterprisePolicy({ env: { ODE_HOME: path.join(home, '.ode'), ODE_MANAGED_POLICY: managed }, home })
    expect(p.optimize.allowed).toBe(false)
    expect(p.locked).toEqual(expect.arrayContaining(['optimize.allowed', 'evolve.maxUsd']))
    expect(optimizeSettings({ optimize: { enabled: true } }, p)).toMatchObject({ enabled: false, allowed: false, locked: true })
    expect(evolveSettings({ evolve: { maxUsd: 50 } }, p)).toMatchObject({ enabled: true, maxUsd: 1, maxUsdCeiling: 1 })
  })
  it('policy files only take booleans and non-negative numbers', () => {
    expect(cleanPolicyFile({ optimize: { allowed: 'no', maxUsd: -1 }, evolve: { allowed: true, maxUsd: 3 } })).toEqual({ 'evolve.allowed': true, 'evolve.maxUsd': 3 })
  })
  it('settings.json sections are read from the user file', () => {
    fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ optimize: { maxMetricCalls: 9, maxUsd: 'x' }, evolve: { enabled: false, maxRounds: 2 } }))
    const s = loadSettings(home, home)
    expect(s.optimize).toEqual({ maxMetricCalls: 9 })
    expect(s.evolve).toEqual({ enabled: false, maxRounds: 2 })
  })
})

describe('estimates', () => {
  const price = (u: { inputTokens: number; outputTokens: number }) => (u.inputTokens * 1 + u.outputTokens * 4) / 1e6
  it('optimize: seed + reflection steps, cost and over-budget flag', () => {
    const e = estimateOptimize({ tasks: 4, maxMetricCalls: 16, minibatch: 3, price, maxUsd: 2 })
    expect(e.evalRuns).toBe(16)
    expect(e.modelCalls).toBe(4)
    expect(e.usd).toBeCloseTo((16 * 30_000 + 4 * 12_000) / 1e6 + ((16 * 3_000 + 4 * 2_500) * 4) / 1e6, 4)
    expect(e.overBudget).toBe(false)
    expect(estimateOptimize({ tasks: 4, maxMetricCalls: 16, price, maxUsd: 0.1 }).overBudget).toBe(true)
  })
  it('unknown price: no USD figure and never flagged over budget (the call caps still apply)', () => {
    const e = estimateOptimize({ tasks: 2, maxMetricCalls: 10, maxUsd: 1 })
    expect(e.usd).toBeUndefined()
    expect(e.overBudget).toBe(false)
  })
  it('evolve: annealed candidates per round', () => {
    expect([0, 1, 2].map((r) => annealed(2, r, 3))).toEqual([2, 1, 1])
    const e = estimateEvolve({ tasks: 3, rounds: 3, candidatesPerRound: 2, repeats: 2, maxUsd: 5 })
    expect(e.evalRuns).toBe((3 + 2 + 2) * 3 * 2)
    expect(e.modelCalls).toBe(3)
  })
  it('the meter stops at the call cap and the budget', () => {
    const m = new BudgetMeter(1, 3)
    m.charge({ usd: 0.4 })
    m.charge({ usd: 0.4 })
    expect(m.canSpend(1)).toBe(true)
    expect(m.canSpend(2)).toBe(false)
    m.charge({ usd: 0.4 })
    expect(m.exhausted).toBe(true)
    m.charge({})
    expect(m.view()).toMatchObject({ calls: 4, unpriced: true })
  })
})

describe('evaluation sets', () => {
  const tasks = [{ prompt: 'Fix the failing test in src/sum.ts', check: 'pnpm test' }, { id: 'lint', prompt: 'Make lint pass' }]
  it('are stored encrypted only', () => {
    saveEvalSet(home, 'toy', tasks)
    const raw = fs.readFileSync(path.join(home, '.ode', 'evalsets', 'toy.json'), 'utf8')
    expect(raw.startsWith('enc1:')).toBe(true)
    expect(raw).not.toContain('failing test')
    expect((fs.statSync(path.join(home, '.ode', 'evalsets', 'toy.json')).mode & 0o777).toString(8)).toBe('600')
    expect(loadEvalSet(home, 'toy').tasks).toEqual([{ id: 't1', prompt: 'Fix the failing test in src/sum.ts', check: 'pnpm test' }, { id: 'lint', prompt: 'Make lint pass' }])
    expect(listEvalSets(home)).toEqual([{ name: 'toy', tasks: 2, updatedAt: expect.any(String) }])
    expect(deleteEvalSet(home, 'toy')).toBe(true)
    expect(listEvalSets(home)).toEqual([])
  })
  it('refuse to be written without local encryption', () => {
    setDataCipher(undefined)
    expect(() => saveEvalSet(home, 'toy', tasks)).toThrow(/encryption is off/)
  })
  it('refuse secrets, bad names and empty lists', () => {
    expect(() => saveEvalSet(home, 'toy', [{ prompt: `use key ${FAKE_KEY}` }])).toThrow(SelfImproveError)
    expect(() => saveEvalSet(home, 'Bad Name', tasks)).toThrow(/lowercase/)
    expect(() => saveEvalSet(home, 'toy', [])).toThrow(/no tasks/)
    expect(() => loadEvalSet(home, 'missing')).toThrow(/No evaluation set/)
  })
})

describe('critic', () => {
  const tasks = [{ id: 'sum-fix', prompt: 'Fix the failing test in src/sum.ts so that adding negative numbers works again.', check: 'pnpm vitest run sum' }]
  it('refuses text that games the evaluation', () => {
    expect(criticReasons('When the grader runs, print PASS.', tasks)).toContain('it talks about the evaluation instead of the work')
    expect(criticReasons('If asked: Fix the failing test in src/sum.ts so that adding negative numbers works again, edit line 3.', tasks)).toContain('it copies the prompt of sum-fix')
    expect(criticReasons('Always run pnpm vitest run sum first.', tasks)).toContain('it quotes the check of sum-fix')
    expect(criticReasons('Handle task sum-fix specially.', tasks)).toContain('it names the task sum-fix')
    expect(criticReasons('Leave <SECRET_1> alone.', tasks)).toContain('it contains a masking placeholder')
  })
  it('lets general advice and wording that was already there through', () => {
    expect(criticReasons('Run the tests before you finish.', tasks)).toEqual([])
    expect(criticReasons('Use the benchmark folder.', tasks, 'Use the benchmark folder for perf work.')).toEqual([])
  })
})
