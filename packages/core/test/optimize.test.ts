import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { LanguageModelV4CallOptions } from '@ai-sdk/provider'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  approveRun,
  BudgetMeter,
  checkTargetText,
  EgressBlockedError,
  EgressPolicyMatcher,
  estimateOptimize,
  FieldCipher,
  finishRun,
  listRuns,
  loadRun,
  newRun,
  paretoFront,
  parseReflection,
  parseTarget,
  reflectOnce,
  rejectRun,
  resolveTarget,
  rollbackRun,
  runGepa,
  saveRun,
  ScriptedMockModel,
  setDataCipher,
  type Candidate,
  type EvalTask,
  type MockScript,
} from '../src'

const FAKE_KEY = 'sk-' + 'test' + 'AbCdEfGhIjKlMnOpQrStUv0123'
const FAKE_HOST = 'build01.' + 'internal'
let home: string
let proj: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'ode-opt-home-'))
  proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ode-opt-proj-'))
  setDataCipher(new FieldCipher(crypto.randomBytes(32)))
})
afterEach(() => setDataCipher(undefined))

const SKILL = '---\nname: tidy\ndescription: Tidy code\n---\n\n1. Format the file.\n'
const tasks: EvalTask[] = ['a', 'b', 'c', 'd'].map((x) => ({ id: x, prompt: `task ${x}` }))
/** a toy evaluator: each rule line the text gains passes one more task */
const toyEval = async (text: string, t: EvalTask) => {
  const rules = (text.match(/^- /gm) ?? []).length
  return { score: tasks.indexOf(t) < rules ? 1 : 0, feedback: `rules=${rules}`, usd: 0.01 }
}
const addRule = async ({ text }: { text: string }) => ({ text: `${text.trimEnd()}\n- rule ${(text.match(/^- /gm) ?? []).length + 1}\n` })

describe('GEPA loop', () => {
  it('finds a better candidate on a toy set and stays within the call cap', async () => {
    const meter = new BudgetMeter(10, 30)
    const r = await runGepa({ seed: SKILL, tasks, evaluate: toyEval, reflect: addRule, meter, minibatch: 2 })
    expect(r.recommended).toBe(true)
    expect(r.gain).toBeGreaterThan(r.noiseFloor)
    expect(r.best.text).toContain('- rule 2')
    expect(meter.calls).toBeLessThanOrEqual(30)
    expect(r.stop).toBe('calls')
  })
  it('stops at maxMetricCalls exactly', async () => {
    const meter = new BudgetMeter(10, 6)
    const r = await runGepa({ seed: SKILL, tasks, evaluate: toyEval, reflect: addRule, meter, minibatch: 2 })
    expect(meter.calls).toBeLessThanOrEqual(6)
    expect(r.stop).toBe('calls')
  })
  it('stops at the USD budget', async () => {
    const meter = new BudgetMeter(0.05, 100)
    const r = await runGepa({ seed: SKILL, tasks, evaluate: toyEval, reflect: addRule, meter, minibatch: 2 })
    expect(r.stop).toBe('budget')
    expect(meter.usd).toBeLessThanOrEqual(0.07)
  })
  it('does not recommend a gain within the noise floor', async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, prompt: `task ${i}` }))
    let calls = 0
    const r = await runGepa({
      seed: SKILL,
      tasks: many,
      meter: new BudgetMeter(10, 200),
      // the child only flips one task out of 30
      evaluate: async (text, t) => ({ score: t.id === 't0' && text.includes('rule') ? 1 : 0, feedback: '' }),
      reflect: async ({ text }) => ({ text: `${text}- rule ${++calls}\n` }),
      minibatch: 1,
      noiseFloor: 0.05,
    })
    expect(r.best).not.toBe(r.seed)
    expect(r.gain).toBeCloseTo(1 / 30, 5)
    expect(r.recommended).toBe(false)
  })
  it('refuses invalid or unchanged candidates without evaluating them', async () => {
    const meter = new BudgetMeter(10, 20)
    const r = await runGepa({ seed: SKILL, tasks, evaluate: toyEval, reflect: async ({ text }) => ({ text }), meter, patience: 2, check: (t) => checkTargetText({ kind: 'skill', name: 'tidy' }, t, SKILL) })
    expect(r.stop).toBe('converged')
    expect(r.refused.map((x) => x.reason)).toEqual(['unchanged', 'unchanged'])
    expect(meter.calls).toBe(4)
  })
  it('the Pareto front keeps candidates best on some task and drops dominated ones', () => {
    const c = (id: string, s: number[]): Candidate => ({ id, text: id, full: true, results: s.map((score) => ({ score, feedback: '' })) })
    const front = paretoFront([c('a', [1, 0]), c('b', [0, 1]), c('c', [0, 0])], 2)
    expect(front.map((x) => x.c.id).sort()).toEqual(['a', 'b'])
  })
})

describe('reflection call', () => {
  const example = { task: { id: 'x', prompt: `deploy to ${FAKE_HOST} with ${FAKE_KEY}` }, result: { score: 0, feedback: `failed on ${FAKE_HOST}` } }
  it('masks everything it sends and returns the new file', async () => {
    const record: LanguageModelV4CallOptions[] = []
    const model = new ScriptedMockModel({ turns: [], record } as MockScript)
    const r = await reflectOnce({ model, target: { kind: 'skill', name: 'tidy' }, text: SKILL, examples: [example] })
    const body = JSON.stringify(record[0]!.prompt)
    expect(body).toContain('You are improving one instruction file')
    for (const leak of [FAKE_KEY, FAKE_HOST]) expect(body).not.toContain(leak)
    expect(r.text).toContain('(mock) Run the project')
    expect(r.text.startsWith('---\nname: tidy')).toBe(true)
  })
  it('refuses before sending when the endpoint is not on the allowlist', async () => {
    const record: LanguageModelV4CallOptions[] = []
    const egress = new EgressPolicyMatcher({ mode: 'allowlist', allow: ['llm.corp.example'], allowPrivateNetworks: false, allowModelHosts: false })
    await expect(reflectOnce({ model: new ScriptedMockModel({ turns: [], record } as MockScript), target: { kind: 'skill', name: 'tidy' }, text: SKILL, examples: [example], baseURL: 'https://203.0.113.7/v1', egress })).rejects.toBeInstanceOf(EgressBlockedError)
    expect(record).toHaveLength(0)
  })
  it('parses tagged and fenced answers', () => {
    expect(parseReflection('x <new_file>\nA\n</new_file> y')).toBe('A')
    expect(parseReflection('```md\nB\n```')).toBe('B\n')
    expect(parseReflection('nothing')).toBe('')
  })
})

describe('targets and results', () => {
  const setup = () => {
    const f = path.join(home, '.ode', 'skills', 'tidy', 'SKILL.md')
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, SKILL)
    return f
  }
  it('targets: skill:<name> / role:<name>, project first', () => {
    expect(parseTarget('skill:tidy')).toEqual({ kind: 'skill', name: 'tidy' })
    expect(() => parseTarget('prompt:system')).toThrow()
    const f = setup()
    expect(resolveTarget({ kind: 'skill', name: 'tidy' }, { home, cwd: proj })).toMatchObject({ source: f, writeTo: f, overlay: path.join('.ode', 'skills', 'tidy', 'SKILL.md') })
    const pf = path.join(proj, '.ode', 'skills', 'tidy', 'SKILL.md')
    fs.mkdirSync(path.dirname(pf), { recursive: true })
    fs.writeFileSync(pf, SKILL)
    expect(resolveTarget({ kind: 'skill', name: 'tidy' }, { home, cwd: proj }).source).toBe(pf)
    expect(() => resolveTarget({ kind: 'role', name: 'nope' }, { home, cwd: proj })).toThrow(/No role/)
    expect(checkTargetText({ kind: 'skill', name: 'tidy' }, SKILL.replace('name: tidy', 'name: other'), SKILL)).toMatch(/keep the name tidy/)
  })
  async function finished(recommended = true) {
    const f = setup()
    const target = resolveTarget({ kind: 'skill', name: 'tidy' }, { home, cwd: proj })
    const run = newRun({ id: 'opt_abcdef12', target, evalset: 'toy', taskIds: tasks.map((t) => t.id), cwd: proj, model: 'mock/mock', estimate: estimateOptimize({ tasks: 4, maxMetricCalls: 20, maxUsd: 2 }) })
    saveRun(home, run)
    const r = await runGepa({ seed: SKILL, tasks, evaluate: toyEval, reflect: addRule, meter: new BudgetMeter(10, 20), minibatch: 2 })
    saveRun(home, finishRun(run, { ...r, recommended: recommended && r.recommended }, { calls: 20, usd: 0.2, unpriced: false }))
    return f
  }
  it('results are stored encrypted', async () => {
    await finished()
    const raw = fs.readFileSync(path.join(home, '.ode', 'optimize', 'runs', 'opt_abcdef12.json'), 'utf8')
    expect(raw.startsWith('enc1:')).toBe(true)
    expect(raw).not.toContain('Format the file')
    expect(listRuns(home).map((r) => r.id)).toEqual(['opt_abcdef12'])
  })
  it('nothing is written until approved; approve writes, rollback restores', async () => {
    const f = await finished()
    expect(fs.readFileSync(f, 'utf8')).toBe(SKILL)
    const a = approveRun(home, 'opt_abcdef12')
    expect(a.status).toBe('applied')
    expect(fs.readFileSync(f, 'utf8')).toContain('- rule')
    expect(() => approveRun(home, 'opt_abcdef12')).toThrow(/applied/)
    expect(rollbackRun(home, 'opt_abcdef12').status).toBe('rolled-back')
    expect(fs.readFileSync(f, 'utf8')).toBe(SKILL)
  })
  it('a result within the noise floor needs force; reject keeps the file', async () => {
    const f = await finished(false)
    expect(() => approveRun(home, 'opt_abcdef12')).toThrow(/not recommended/)
    expect(rejectRun(home, 'opt_abcdef12').status).toBe('rejected')
    expect(fs.readFileSync(f, 'utf8')).toBe(SKILL)
    expect(loadRun(home, 'opt_abcdef12').status).toBe('rejected')
  })
  it('refuses to approve when the file changed since the run, and to roll back over a newer edit', async () => {
    const f = await finished()
    fs.writeFileSync(f, `${SKILL}edited\n`)
    expect(() => approveRun(home, 'opt_abcdef12')).toThrow(/changed since/)
    fs.writeFileSync(f, SKILL)
    approveRun(home, 'opt_abcdef12')
    fs.writeFileSync(f, 'my own edit\n')
    expect(() => rollbackRun(home, 'opt_abcdef12')).toThrow(/edited after/)
    expect(fs.readFileSync(f, 'utf8')).toBe('my own edit\n')
  })
})
