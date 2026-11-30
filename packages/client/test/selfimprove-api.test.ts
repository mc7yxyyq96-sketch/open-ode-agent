import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { detectSandbox, FieldCipher, setDataCipher } from '@ode/core'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

const servers: RunningServer[] = []
beforeEach(() => setDataCipher(new FieldCipher(crypto.randomBytes(32))))
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  setDataCipher(undefined)
})
const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)))
async function boot(home: string, env: NodeJS.ProcessEnv = {}) {
  const s = await startServer({ home, env: { ...process.env, ODE_HOME: path.join(home, '.ode'), ODE_MANAGED_POLICY: path.join(home, 'no-policy.json'), ODE_MOCK_SCRIPT: 'inline', ODE_BUILTIN_SKILLS: '0', ...env }, modelOptions: { mockScript: { turns: [[{ text: 'Done.' }]] } as any }, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}
const fail = (p: Promise<unknown>) => p.then(() => undefined, (e: { status: number; code?: string }) => `${e.status} ${e.code ?? ''}`.trim())
function gitRepo() {
  const dir = tmp('ode-si-proj-')
  const g = (...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { stdio: 'pipe' })
  g('init', '-q')
  fs.writeFileSync(path.join(dir, 'README.md'), '# toy\n')
  g('add', '-A')
  g('commit', '-q', '-m', 'init')
  return dir
}
async function until<T>(f: () => Promise<T>, ok: (x: T) => boolean, ms = 60_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const x = await f()
    if (ok(x)) return x
    if (Date.now() > end) throw new Error(`timed out: ${JSON.stringify(x).slice(0, 400)}`)
    await new Promise((r) => setTimeout(r, 100))
  }
}
const SKILL = '---\nname: tidy\ndescription: Tidy code\n---\n\n1. Format the file.\n'
const sandbox = detectSandbox()
const withSandbox = sandbox.available && sandbox.path ? it : it.skip

describe('self-improvement settings over the API', () => {
  it('on by default with budgets; a managed policy locks them off', async () => {
    const home = tmp('ode-si-home-')
    const c = await boot(home)
    const s = await c.selfImprove()
    expect(s.optimize).toMatchObject({ enabled: true, allowed: true, maxUsd: 2, maxMetricCalls: 40 })
    expect(s.evolve).toMatchObject({ enabled: true, allowed: true, maxUsd: 5, maxRounds: 3, running: false })
    expect(s.encrypted).toBe(true)
    expect((await c.setSelfImprove({ optimize: { maxUsd: 3 }, evolve: { enabled: false } })).evolve.enabled).toBe(false)
    expect(await fail(c.setSelfImprove({ optimize: { maxUsd: 100_000 } }))).toBe('400 bad-input')
    const managed = path.join(home, 'managed.json')
    fs.writeFileSync(managed, JSON.stringify({ optimize: { allowed: false } }))
    const c2 = await boot(home, { ODE_MANAGED_POLICY: managed })
    expect((await c2.selfImprove()).optimize).toMatchObject({ enabled: false, locked: true })
    expect(await fail(c2.setSelfImprove({ optimize: { enabled: true } }))).toBe('403 locked')
    await c2.saveEvalSet('toy', [{ prompt: 'x' }])
    fs.mkdirSync(path.join(home, '.ode', 'skills', 'tidy'), { recursive: true })
    fs.writeFileSync(path.join(home, '.ode', 'skills', 'tidy', 'SKILL.md'), SKILL)
    expect(await fail(c2.estimateOptimize({ target: 'skill:tidy', evalset: 'toy', cwd: home }))).toBe('403 locked')
  })
})

describe('ode optimize over the API (headless chats in throwaway worktrees, sandboxed checks)', () => {
  withSandbox('estimate first, confirm required, result waits for approval, rollback restores', async () => {
    const home = tmp('ode-si-home-')
    const proj = gitRepo()
    const file = path.join(home, '.ode', 'skills', 'tidy', 'SKILL.md')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, SKILL)
    const c = await boot(home)
    const check = 'grep -q "(mock) Run the project" .ode/skills/tidy/SKILL.md'
    await c.saveEvalSet('toy', [{ prompt: 'tidy README.md', check }, { prompt: 'tidy it again', check }])
    const raw = fs.readFileSync(path.join(home, '.ode', 'evalsets', 'toy.json'), 'utf8')
    expect(raw.startsWith('enc1:')).toBe(true)
    const body = { target: 'skill:tidy', evalset: 'toy', cwd: proj, provider: 'mock', maxMetricCalls: 4 }
    const est = await c.estimateOptimize(body)
    expect(est).toMatchObject({ tasks: 2, model: 'mock/scripted', priceUnknown: false, target: { kind: 'skill', name: 'tidy', file } })
    expect(est.estimate).toMatchObject({ evalRuns: 4, usd: 0, overBudget: false })
    expect(await fail(c.startOptimize({ ...body } as any))).toBe('428 confirm')
    const started = await c.startOptimize({ ...body, confirm: true })
    expect(started.status).toBe('running')
    const done = await until(() => c.optimizeRun(started.id), (r) => r.status !== 'running')
    expect(done.error).toBeUndefined()
    expect(done).toMatchObject({ status: 'done', seedMean: 0, bestMean: 1, recommended: true })
    expect(done.bestText).toContain('(mock) Run the project')
    expect(done.spent.calls).toBeLessThanOrEqual(4)
    // nothing applied yet; no chats or worktrees left behind
    expect(fs.readFileSync(file, 'utf8')).toBe(SKILL)
    expect(await c.listSessions()).toEqual([])
    expect(execFileSync('git', ['-C', proj, 'worktree', 'list']).toString().trim().split('\n')).toHaveLength(1)
    expect(execFileSync('git', ['-C', proj, 'status', '--porcelain']).toString()).toBe('')
    const raw2 = fs.readFileSync(path.join(home, '.ode', 'optimize', 'runs', `${started.id}.json`), 'utf8')
    expect(raw2.startsWith('enc1:')).toBe(true)
    expect((await c.optimizeOp(started.id, 'approve')).status).toBe('applied')
    expect(fs.readFileSync(file, 'utf8')).toContain('(mock) Run the project')
    expect((await c.optimizeOp(started.id, 'rollback')).status).toBe('rolled-back')
    expect(fs.readFileSync(file, 'utf8')).toBe(SKILL)
    expect((await c.optimizeRuns()).runs.map((r) => r.id)).toEqual([started.id])
  }, 90_000)

  it('refuses a call cap below the number of tasks and a budget above the allowed maximum', async () => {
    const home = tmp('ode-si-home-')
    const proj = gitRepo()
    fs.mkdirSync(path.join(home, '.ode', 'skills', 'tidy'), { recursive: true })
    fs.writeFileSync(path.join(home, '.ode', 'skills', 'tidy', 'SKILL.md'), SKILL)
    const c = await boot(home)
    await c.saveEvalSet('toy', [{ prompt: 'x' }, { prompt: 'y' }])
    expect(await fail(c.startOptimize({ target: 'skill:tidy', evalset: 'toy', cwd: proj, provider: 'mock', maxMetricCalls: 1, confirm: true }))).toBe('400 bad-input')
    expect(await fail(c.startOptimize({ target: 'skill:tidy', evalset: 'toy', cwd: proj, provider: 'mock', maxUsd: 10_000, confirm: true }))).toBe('400 bad-input')
    expect((await c.optimizeRuns()).runs).toEqual([])
  })
})

describe('harness evolution over the API', () => {
  withSandbox('evolves in ~/.ode/harness-evolve only, then adopt installs it as a plugin version and revert switches back', async () => {
    const home = tmp('ode-si-home-')
    const proj = gitRepo()
    const c = await boot(home)
    await c.saveEvalSet('notes', [{ prompt: 'check the notes', check: 'grep -q "Say which command" .ode/skills/working-notes/SKILL.md' }])
    const body = { evalset: 'notes', cwd: proj, provider: 'mock', rounds: 1, candidatesPerRound: 1, repeats: 1 }
    const est = await c.estimateEvolve(body)
    expect(est.estimate).toMatchObject({ evalRuns: 2, modelCalls: 1, usd: 0 })
    expect(await fail(c.startEvolve(body as any))).toBe('428 confirm')
    await c.startEvolve({ ...body, confirm: true })
    const ev = await until(() => c.evolve(), (e) => !!e.status && e.status.state !== 'running')
    expect(ev.status).toMatchObject({ state: 'done', stop: 'rounds' })
    expect(ev.history).toHaveLength(1)
    expect(ev.history[0]).toMatchObject({ component: 'skills/working-notes/SKILL.md', verdict: 'accept', dS: 1 })
    expect(ev.generations).toHaveLength(2)
    expect(ev.installed).toBeUndefined()
    expect((await c.evolveDiff(ev.generations[0]!.commit)).diff).toContain('Say which command')
    // the user's project is untouched
    expect(execFileSync('git', ['-C', proj, 'status', '--porcelain']).toString()).toBe('')
    expect(execFileSync('git', ['-C', proj, 'worktree', 'list']).toString().trim().split('\n')).toHaveLength(1)
    const a = await c.adoptHarness()
    expect(a.commit).toBe(ev.generations[0]!.commit)
    expect((await c.evolve()).installed).toMatchObject({ commit: a.commit, version: '0.1.1', enabled: true })
    expect(await c.revertHarness()).toEqual({ removed: true })
    expect((await c.evolve()).installed).toBeUndefined()
  }, 90_000)
})
