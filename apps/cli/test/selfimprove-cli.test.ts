import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseArgs } from '../src/args'
import { estimateText } from '../src/selfimprove-cmd'

const bin = fileURLToPath(new URL('../bin/ode.mjs', import.meta.url))

describe('ode evalset / optimize / evolve arguments', () => {
  it('parses runs and result commands', () => {
    expect(parseArgs(['evalset'])).toEqual({ cmd: 'evalset', action: 'list', json: false })
    expect(parseArgs(['evalset', 'import', 'tasks.json', '--name', 'toy'])).toEqual({ cmd: 'evalset', action: 'import', file: 'tasks.json', name: 'toy', json: false })
    expect(parseArgs(['evalset', 'import', 'tasks.json'])).toMatchObject({ cmd: 'error' })
    expect(parseArgs(['optimize', '--target', 'skill:tidy', '--evalset', 'toy', '--max-calls', '12', '--budget', '1.5', '--yes'])).toEqual({ cmd: 'optimize', action: 'run', target: 'skill:tidy', evalset: 'toy', maxCalls: 12, budget: 1.5, yes: true, estimateOnly: false, json: false })
    expect(parseArgs(['optimize', '--target', 'skill:tidy'])).toMatchObject({ cmd: 'error' })
    expect(parseArgs(['optimize', '--target', 'skill:tidy', '--evalset', 'toy', '--max-calls', '1.5'])).toMatchObject({ cmd: 'error' })
    expect(parseArgs(['optimize', 'approve', 'opt_abc', '--force'])).toEqual({ cmd: 'optimize', action: 'approve', id: 'opt_abc', force: true, json: false })
    expect(parseArgs(['optimize', 'approve'])).toMatchObject({ cmd: 'error' })
    expect(parseArgs(['evolve'])).toEqual({ cmd: 'evolve', action: 'status', json: false })
    expect(parseArgs(['evolve', 'run', '--evalset', 'toy', '--rounds', '2', '--estimate'])).toEqual({ cmd: 'evolve', action: 'run', evalset: 'toy', rounds: 2, yes: false, estimateOnly: true, json: false })
    expect(parseArgs(['evolve', 'adopt', 'abc1234'])).toEqual({ cmd: 'evolve', action: 'adopt', commit: 'abc1234', json: false })
    expect(parseArgs(['evolve', 'reset'])).toMatchObject({ cmd: 'error' })
  })
  it('the estimate says calls, tokens, cost and budget', () => {
    const t = estimateText({ estimate: { evalRuns: 10, modelCalls: 3, inputTokens: 336000, outputTokens: 37500, usd: 0.42, maxUsd: 2, overBudget: false }, tasks: 4, model: 'deepseek/deepseek-chat', priceUnknown: false }, 'optimize skill:tidy')
    expect(t).toContain('up to 10')
    expect(t).toContain('$0.4200 (budget $2.00)')
    expect(estimateText({ estimate: { evalRuns: 1, modelCalls: 0, inputTokens: 1, outputTokens: 1, maxUsd: 2, overBudget: false }, tasks: 1, model: 'conn:x/y', priceUnknown: true }, 'x')).toContain('only the call caps limit the run')
  })
})

describe('ode evalset and ode optimize --estimate end to end', () => {
  it('imports an encrypted set, estimates without running, and refuses to start without a terminal or --yes', () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-cli-si-')))
    const env = { ...process.env, HOME: home, USERPROFILE: home, ODE_HOME: path.join(home, '.ode'), ODE_MANAGED_POLICY: path.join(home, 'none.json'), ODE_MOCK_SCRIPT: JSON.stringify({ turns: [[{ text: 'ok' }]] }), ODE_BUILTIN_SKILLS: '0' }
    const tasks = path.join(home, 'tasks.json')
    fs.writeFileSync(tasks, JSON.stringify([{ prompt: 'tidy README.md', check: 'true' }]))
    const imp = spawnSync(process.execPath, [bin, 'evalset', 'import', tasks, '--name', 'toy'], { encoding: 'utf8', env, timeout: 60_000 })
    expect(imp.stderr).toBe('')
    expect(imp.stdout).toContain('saved toy: 1 task(s), encrypted')
    expect(fs.readFileSync(path.join(home, '.ode', 'evalsets', 'toy.json'), 'utf8').startsWith('enc1:')).toBe(true)
    fs.mkdirSync(path.join(home, '.ode', 'skills', 'tidy'), { recursive: true })
    fs.writeFileSync(path.join(home, '.ode', 'skills', 'tidy', 'SKILL.md'), '---\nname: tidy\ndescription: d\n---\n1. x\n')
    const est = spawnSync(process.execPath, [bin, 'optimize', '--target', 'skill:tidy', '--evalset', 'toy', '--model', 'mock', '--cwd', home, '--estimate'], { encoding: 'utf8', env, timeout: 60_000 })
    expect(est.status).toBe(0)
    expect(est.stderr).toContain('evaluation chats: up to 40')
    expect(est.stderr).toContain('$0.0000 (budget $2.00)')
    const run = spawnSync(process.execPath, [bin, 'optimize', '--target', 'skill:tidy', '--evalset', 'toy', '--model', 'mock', '--cwd', home], { encoding: 'utf8', env, timeout: 60_000, input: '' })
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('add --yes to confirm')
    expect(fs.existsSync(path.join(home, '.ode', 'optimize'))).toBe(false)
  }, 120_000)
})
