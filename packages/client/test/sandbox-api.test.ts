import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { detectSandbox } from '@ode/core'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient } from '../src'

// BL-091: GET/PUT /api/sandbox, and server sessions running Bash in the sandbox

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
async function boot(home: string, script: unknown) {
  const s = await startServer({ home, env: { ...process.env, ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}
function until(c: AgentClient, id: string, type: string, onEvent?: (e: WireEvent) => void) {
  const events: WireEvent[] = []
  return new Promise<WireEvent[]>((resolve) => {
    const sub = c.subscribe(id, (e) => {
      events.push(e)
      onEvent?.(e)
      if (e.type === type) {
        sub.close()
        resolve(events)
      }
    })
  })
}
const linuxSandbox = process.platform === 'linux' && detectSandbox().available

describe('sandbox over the API (BL-091)', () => {
  it('reports support and the effective policy; PUT saves mode/network in the user settings only', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-api-home-')))
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-api-')))
    const c = await boot(home, { turns: [] })
    const r0 = await c.sandbox(dir)
    // BL-091c: no mode set → workspace-write, network off where the sandbox works, else off with the reason
    expect(r0.source).toBe('default')
    expect(r0.policy.mode).toBe(r0.support.available && !r0.support.unverified ? 'workspace-write' : 'full')
    expect(r0.default.mode).toBe(r0.policy.mode)
    if (r0.policy.mode === 'full') expect(r0.default.reason).toBeTruthy()
    else expect(r0.policy.network).toBe(false)
    expect(r0.user).toEqual({})
    expect(r0.settingsFile).toBe(path.join(home, '.ode', 'settings.json'))
    expect(typeof r0.support.available).toBe('boolean')
    expect(await c.setSandbox({ mode: 'workspace-write', network: false })).toEqual({ mode: 'workspace-write', network: false, source: 'settings' })
    const r1 = await c.sandbox(dir)
    expect(r1.source).toBe('settings')
    expect(r1.policy).toEqual({ mode: 'workspace-write', network: false, writableRoots: [] })
    expect(r1.layout?.writable).toContain(dir)
    // a workspace can tighten it but not loosen it
    fs.mkdirSync(path.join(dir, '.ode'))
    fs.writeFileSync(path.join(dir, '.ode', 'settings.json'), JSON.stringify({ sandbox: { mode: 'full', network: true } }))
    expect((await c.sandbox(dir)).policy).toMatchObject({ mode: 'workspace-write', network: false })
    fs.writeFileSync(path.join(dir, '.ode', 'settings.json'), JSON.stringify({ sandbox: { mode: 'read-only' } }))
    expect((await c.sandbox(dir)).policy.mode).toBe('read-only')
    const bad = async (body: unknown) => c.setSandbox(body as any).then(() => undefined, (e: Error) => e.message)
    expect(await bad({ writableRoots: ['/'] })).toMatch(/unsupported setting: writableRoots/)
    expect(await bad({ mode: 'nope' })).toMatch(/mode must be one of/)
    expect(await bad({ network: 'yes' })).toMatch(/network must be true or false/)
    expect(await c.setSandbox({ mode: 'off' as any })).toEqual({ mode: 'full', network: false, source: 'settings' })
    expect(await c.setSandbox({ mode: 'workspace-write', network: false })).toEqual({ mode: 'workspace-write', network: false, source: 'settings' })
    expect(JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))).toEqual({ sandbox: { mode: 'workspace-write', network: false } })
    // null = back to the default; the network choice is kept
    expect(await c.setSandbox({ mode: null })).toMatchObject({ mode: r0.default.mode, source: 'default' })
    expect(JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))).toEqual({ sandbox: { network: false } })
    fs.rmSync(path.join(dir, '.ode'), { recursive: true })
    expect((await c.sandbox(dir)).source).toBe('default')
  })

  it('a fake bwrap that cannot start leaves the default off, with the reason', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-api-home-')))
    const fake = path.join(home, 'bwrap')
    fs.writeFileSync(fake, '#!/bin/sh\necho "bwrap: setting up uid map: Permission denied" >&2\nexit 1\n', { mode: 0o755 })
    const s = await startServer({ home, env: { ...process.env, ODE_BWRAP_PATH: fake, ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [] } as any }, heartbeatMs: 50 })
    servers.push(s)
    const r = await new AgentClient(s.url, s.token).sandbox(home)
    if (process.platform !== 'linux') return
    expect(r).toMatchObject({ source: 'default', policy: { mode: 'full' }, default: { mode: 'full' } })
    expect(r.default.reason).toMatch(/uid map: Permission denied/)
    expect(r.default.fix).toBeTruthy()
  })

  it.skipIf(!linuxSandbox)('server sessions run Bash in the sandbox and escalations offer no "always" rule', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-api-home-')))
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-api-')))
    const outside = fs.realpathSync(fs.mkdtempSync('/var/tmp/sbx-api-out-'))
    try {
      fs.mkdirSync(path.join(home, '.ode'))
      fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ sandbox: { mode: 'workspace-write' } }))
      const script = {
        turns: [
          [
            { toolCalls: [{ name: 'Bash', input: { command: `echo in > in.txt; echo x > ${outside}/a.txt; echo rc=$?` } }] },
            { toolCalls: [{ name: 'Bash', input: { command: `echo x > ${outside}/b.txt; echo rc=$?`, outside_sandbox: 'write outside' } }] },
            { text: 'done' },
          ],
        ],
      }
      const c = await boot(home, script)
      const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
      const perms: any[] = []
      const done = until(c, id, 'done', (e) => {
        if (e.type === 'permission.request') {
          perms.push(e)
          void c.answer(id, (e as any).requestId, { decision: 'approve' })
        }
      })
      await c.send(id, 'go')
      const ev = await done
      const results = ev.filter((e) => e.type === 'tool.result') as any[]
      expect(results[0].output).toMatch(/Read-only file system/)
      expect(fs.existsSync(path.join(dir, 'in.txt'))).toBe(true)
      expect(fs.existsSync(path.join(outside, 'a.txt'))).toBe(false)
      expect(perms).toHaveLength(1)
      expect(perms[0]).toMatchObject({ name: 'Bash', outsideSandbox: 'write outside' })
      expect(perms[0].suggestedRule).toBeUndefined()
      expect(fs.existsSync(path.join(outside, 'b.txt'))).toBe(true)
    } finally {
      fs.rmSync(outside, { recursive: true, force: true })
    }
  }, 30_000)
})

// A system with no OS sandbox (Windows; simulated with ODE_SANDBOX_PLATFORM=win32): Auto asks for each command
describe('no OS sandbox over the API', () => {
  const WHY = 'Windows has no OS sandbox for the agent yet, so each command needs your approval'
  async function run(home: string, dir: string, o: { answer?: 'approve' | 'approve_always' } = {}) {
    const script = { turns: [[{ toolCalls: [{ name: 'Write', input: { file_path: 'a.txt', content: 'two\n' } }] }, { toolCalls: [{ name: 'Bash', input: { command: 'echo hello > out.txt' } }] }, { text: 'done' }]] }
    const s = await startServer({ home, env: { ...process.env, ODE_SANDBOX_PLATFORM: 'win32', ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    for (const f of ['a.txt', 'out.txt']) fs.rmSync(path.join(dir, f), { force: true })
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    const rules = await c.permissionRules(id)
    const perms: any[] = []
    const done = until(c, id, 'done', (e) => {
      if (e.type === 'permission.request') {
        perms.push(e)
        void c.answer(id, (e as any).requestId, { decision: o.answer ?? 'approve' })
      }
    })
    await c.send(id, 'go')
    await done
    return { perms, execApproval: rules.execApproval, edited: fs.existsSync(path.join(dir, 'a.txt')) ? fs.readFileSync(path.join(dir, 'a.txt'), 'utf8') : undefined, out: fs.existsSync(path.join(dir, 'out.txt')) }
  }

  it('Auto: the edit runs, the command asks with the reason and offers "always"; a saved Off (your choice) stops the question', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-none-home-')))
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-none-')))
    const first = await run(home, dir)
    expect(first.execApproval).toBe(WHY)
    expect(first.perms.map((p) => [p.name, p.reason, p.suggestedRule, !!p.safety])).toEqual([['Bash', WHY, 'Bash(echo hello*)', false]])
    expect([first.edited, first.out]).toEqual(['two\n', true])
    // the user picks no sandbox: Settings → Sandbox → Off writes sandbox.mode "full"
    fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ sandbox: { mode: 'full' } }))
    const chosen = await run(home, dir)
    expect([chosen.execApproval, chosen.perms.length, chosen.edited, chosen.out]).toEqual([undefined, 0, 'two\n', true])
  }, 30_000)

  it('an allow rule answers it for good; ODE_SANDBOX_DEFAULT=off keeps Auto as it was', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-none-home-')))
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-none-')))
    fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(echo hello*)'] } }))
    const ruled = await run(home, dir)
    expect([ruled.execApproval, ruled.perms.length, ruled.out]).toEqual([WHY, 0, true])
    const prev = process.env.ODE_SANDBOX_DEFAULT
    process.env.ODE_SANDBOX_DEFAULT = 'off'
    try {
      fs.writeFileSync(path.join(home, '.ode', 'settings.json'), '{}')
      const off = await run(home, dir)
      expect([off.execApproval, off.perms.length, off.out]).toEqual([undefined, 0, true])
    } finally {
      if (prev === undefined) delete process.env.ODE_SANDBOX_DEFAULT
      else process.env.ODE_SANDBOX_DEFAULT = prev
    }
  }, 30_000)
})

// BL-280: "always allow this kind" outside the sandbox, kept where the user picked
describe('outside-sandbox always over the API (BL-280)', () => {
  it.skipIf(!linuxSandbox)('approve_always with scope local saves the rule to settings.local.json; the next one of the kind runs without asking', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-api-home-')))
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-api-')))
    fs.mkdirSync(path.join(home, '.ode'))
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ sandbox: { mode: 'workspace-write' } }))
    const script = {
      turns: [
        [{ toolCalls: [{ name: 'Bash', input: { command: 'echo hello one', outside_sandbox: 'needs the network' } }] }, { text: 'done' }],
        [{ toolCalls: [{ name: 'Bash', input: { command: 'echo hello two', outside_sandbox: 'needs the network' } }] }, { toolCalls: [{ name: 'Bash', input: { command: 'sudo echo hello', outside_sandbox: 'root' } }] }, { text: 'done' }],
      ],
    }
    const c = await boot(home, script)
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'default' })).meta.id
    const perms: any[] = []
    const answer = (e: WireEvent) => {
      if (e.type !== 'permission.request') return
      perms.push(e)
      const p = e as any
      void c.answer(id, p.requestId, p.suggestedRule ? { decision: 'approve_always', scope: 'local' } : { decision: 'deny' })
    }
    let done = until(c, id, 'done', answer)
    await c.send(id, 'one')
    const ev1 = await done
    expect(perms).toHaveLength(1)
    expect(perms[0]).toMatchObject({ outsideSandbox: 'needs the network', suggestedRule: 'BashOutsideSandbox(echo hello *)' })
    expect(perms[0].safety).toBeUndefined()
    expect(ev1.find((e) => e.type === 'permission.result')).toMatchObject({ decision: 'approve_always', scope: 'local', rule: 'BashOutsideSandbox(echo hello *)' })
    const local = JSON.parse(fs.readFileSync(path.join(dir, '.ode', 'settings.local.json'), 'utf8'))
    expect(local.permissions.allow).toEqual(['BashOutsideSandbox(echo hello *)'])
    // shown (and removable) in the Permissions page, from the project-local file, not as a chat-only rule
    const rules = await c.permissionRules(id)
    expect(JSON.stringify(rules)).toContain('BashOutsideSandbox(echo hello *)')
    done = until(c, id, 'done', answer)
    await c.send(id, 'two')
    await done
    // "echo hello two" ran without asking; sudo still asks, once only, with no rule offered
    expect(perms).toHaveLength(2)
    expect(perms[1].input.command).toBe('sudo echo hello')
    expect(perms[1].suggestedRule).toBeUndefined()
    // a bad scope is refused
    const bad = await c.answer(id, 'nope', { decision: 'approve_always', scope: 'everywhere' as any }).then(() => '', (e: Error) => e.message)
    expect(bad).toBeTruthy()
  }, 30_000)
})
