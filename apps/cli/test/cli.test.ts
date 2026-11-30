import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { defaultPolicy } from '@ode/core'
import { parseArgs } from '../src/args'
import { exitCodeFor, headlessAction } from '../src/headless'
import { policyText } from '../src/policy-text'

const bin = fileURLToPath(new URL('../bin/ode.mjs', import.meta.url))
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ode-cli-'))

describe('ode arguments', () => {
  it('reads commands and flags', () => {
    expect(parseArgs([])).toEqual({ cmd: 'help' })
    expect(parseArgs(['--version'])).toEqual({ cmd: 'version' })
    expect(parseArgs(['policy', '--json'])).toEqual({ cmd: 'policy', json: true })
    expect(parseArgs(['serve', '--port', '4100'])).toEqual({ cmd: 'serve', port: 4100 })
    expect(parseArgs(['serve', '--port=70000'])).toMatchObject({ cmd: 'error' })
    expect(parseArgs(['run', 'explain', 'this', '--cwd', '/x', '--model=mock/m'])).toEqual({ cmd: 'run', prompt: 'explain this', cwd: '/x', model: 'mock/m', mode: 'plan', json: false })
    expect(parseArgs(['run', '--mode', 'fullAccess', 'x'])).toMatchObject({ cmd: 'error' })
    expect(parseArgs(['run'])).toMatchObject({ cmd: 'error' })
    expect(parseArgs(['nope'])).toMatchObject({ cmd: 'error' })
    expect(parseArgs(['proxy'])).toEqual({ cmd: 'proxy', action: 'run', json: false })
    expect(parseArgs(['proxy', 'on', '--port', '12001', '--anthropic', '--keep-placeholders'])).toEqual({ cmd: 'proxy', action: 'on', port: 12001, anthropic: true, restore: false, json: false })
    expect(parseArgs(['proxy', 'status', '--json'])).toEqual({ cmd: 'proxy', action: 'status', json: true })
    expect(parseArgs(['proxy', 'on', '--port', '80'])).toMatchObject({ cmd: 'error' })
    expect(parseArgs(['proxy', 'maybe'])).toMatchObject({ cmd: 'error' })
  })
})

describe('headless runs', () => {
  it('refuse approvals, skip questions, stream text, ignore sub-agent events', () => {
    expect(headlessAction({ type: 'message.delta', text: 'hi' } as any)).toEqual({ kind: 'text', text: 'hi' })
    expect(headlessAction({ type: 'permission.request', requestId: 'r1', name: 'Bash' } as any)).toEqual({ kind: 'deny', requestId: 'r1', name: 'Bash' })
    expect(headlessAction({ type: 'question.request', requestId: 'q1' } as any)).toEqual({ kind: 'skip', requestId: 'q1' })
    expect(headlessAction({ type: 'message.delta', text: 'x', agent: { id: 'c' } } as any)).toBeNull()
    expect(headlessAction({ type: 'done', reason: 'stop' } as any)).toEqual({ kind: 'done', reason: 'stop' })
    expect([exitCodeFor('stop'), exitCodeFor('aborted'), exitCodeFor('error')]).toEqual([0, 130, 1])
  })
})

describe('ode policy', () => {
  it('says what is on, counts entries, marks managed fields', () => {
    const p = { ...defaultPolicy(true), egress: { mode: 'allowlist' as const, allow: ['models.corp.internal:443'], allowPrivateNetworks: true, allowModelHosts: false }, locked: ['egress'] }
    const s = policyText(p, { userFile: '/u/enterprise.json', managedFile: '/m/policy.json' })
    expect(s).toContain('Intranet mode: on')
    expect(s).toContain('Outbound: allowlist only (managed)')
    expect(s).toContain('allowlist (1): models.corp.internal:443')
    expect(s).toContain('configured model hosts: off (managed)')
    expect(s).toContain('Masking: on')
  })

  it('ode proxy: off by default, `on` saves the switch, status shows it', () => {
    const home = tmp()
    const env = { ...process.env, HOME: home, USERPROFILE: home, ODE_HOME: path.join(home, '.ode'), ODE_MANAGED_POLICY: path.join(home, 'none.json') }
    const off = spawnSync(process.execPath, [bin, 'proxy'], { encoding: 'utf8', env, timeout: 60_000 })
    expect(off.status).toBe(1)
    expect(off.stderr).toContain('ode proxy on')
    const on = spawnSync(process.execPath, [bin, 'proxy', 'on', '--port', '23456'], { encoding: 'utf8', env, timeout: 60_000 })
    expect(on.status, on.stderr).toBe(0)
    const st = spawnSync(process.execPath, [bin, 'proxy', 'status', '--json'], { encoding: 'utf8', env, timeout: 60_000 })
    expect(JSON.parse(st.stdout.trim())).toMatchObject({ enabled: true, port: 23456, running: false, allowed: true })
    const settings = JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))
    expect(settings.proxy).toEqual({ enabled: true, port: 23456 })
  })

  it('runs from the source checkout', () => {
    const home = tmp()
    const env = { ...process.env, ODE_HOME: home, ODE_MANAGED_POLICY: path.join(home, 'none.json'), ODE_ENTERPRISE: '1' }
    const v = spawnSync(process.execPath, [bin, 'version'], { encoding: 'utf8', env })
    expect(v.stdout.trim()).toBe('ode 0.1.0')
    const r = spawnSync(process.execPath, [bin, 'policy', '--json'], { encoding: 'utf8', env })
    expect(r.status).toBe(0)
    const j = JSON.parse(r.stdout)
    expect(j).toMatchObject({ enabled: true, egress: { mode: 'allowlist' }, redaction: { enabled: true } })
    expect(spawnSync(process.execPath, [bin, 'bogus'], { encoding: 'utf8', env }).status).toBe(2)
  })
})

describe('ode run', () => {
  it('answers with a local mock model and refuses what needs an approval', () => {
    const home = tmp()
    const work = tmp()
    const script = path.join(home, 'mock.json')
    fs.writeFileSync(script, JSON.stringify([{ toolCalls: [{ name: 'Bash', input: { command: 'touch made-by-agent' } }] }, { text: 'Done thinking.' }]))
    const env = { ...process.env, HOME: home, ODE_HOME: path.join(home, '.ode'), ODE_MANAGED_POLICY: path.join(home, 'none.json'), ODE_MOCK_SCRIPT: script }
    const r = spawnSync(process.execPath, [bin, 'run', '--cwd', work, '--model', 'mock/mock-1', '--mode', 'default', '--json', 'make a file'], { encoding: 'utf8', env, timeout: 60_000 })
    expect(r.status, r.stderr).toBe(0)
    const out = JSON.parse(r.stdout.trim().split('\n').pop()!)
    expect(out).toMatchObject({ reason: 'stop' })
    expect(out.answer).toContain('Done thinking.')
    expect(fs.existsSync(path.join(work, 'made-by-agent'))).toBe(false)
  }, 90_000)
})
