import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  BackgroundJobs,
  bashTool,
  buildSystemPrompt,
  cleanSandboxSettings,
  createSession,
  describeSandbox,
  detectSandbox,
  loadSettings,
  looksSandboxBlocked,
  mergeSandboxSettings,
  NO_SANDBOX,
  PermissionEngine,
  resolveSandboxPolicy,
  resolveSandbox,
  defaultSandbox,
  sandboxedCommand,
  sandboxLayout,
  saveSandboxSettings,
  ScriptedMockModel,
  seatbeltProfile,
  SandboxUnavailableError,
  type AgentEvent,
  type SandboxPolicy,
  type ToolContext,
} from '../src'

let dir: string
let home: string
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-sbx-')))
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-sbx-home-')))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
})

const WS: SandboxPolicy = { mode: 'workspace-write', network: false, writableRoots: [] }
const RO: SandboxPolicy = { mode: 'read-only', network: false, writableRoots: [] }
const support = detectSandbox()
const linuxSandbox = process.platform === 'linux' && support.available

describe('sandbox settings', () => {
  it('cleans unknown keys and only lets user settings add writable roots', () => {
    expect(cleanSandboxSettings({ mode: 'workspace-write', network: 'yes', writableRoots: ['/x'], other: 1 }, false)).toEqual({ mode: 'workspace-write' })
    expect(cleanSandboxSettings({ mode: 'nope', network: true, writableRoots: ['/x', 3, ''] }, true)).toEqual({ network: true, writableRoots: ['/x'] })
    expect(cleanSandboxSettings('x', true)).toEqual({})
  })

  it('project settings can only tighten: stricter mode, network off', () => {
    expect(mergeSandboxSettings({ mode: 'workspace-write', network: true }, [{ mode: 'full', network: true }])).toEqual({ mode: 'workspace-write', network: true })
    expect(mergeSandboxSettings({ mode: 'workspace-write', network: true }, [{ mode: 'read-only', network: false }])).toMatchObject({ mode: 'read-only', network: false })
    expect(mergeSandboxSettings(undefined, [{ mode: 'workspace-write' }])).toMatchObject({ mode: 'workspace-write' })
    expect(mergeSandboxSettings(undefined, [{ mode: 'full', network: true }])?.mode ?? 'full').toBe('full')
    expect(mergeSandboxSettings(undefined, [{ network: true }])?.network).not.toBe(true)
  })

  it('loadSettings: a cloned repo cannot turn the sandbox off or add writable roots', () => {
    fs.mkdirSync(path.join(home, '.ode'))
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ sandbox: { mode: 'workspace-write', writableRoots: ['~/cache'] } }))
    fs.mkdirSync(path.join(dir, '.ode'))
    fs.writeFileSync(path.join(dir, '.ode', 'settings.json'), JSON.stringify({ sandbox: { mode: 'full', network: true, writableRoots: ['/'] } }))
    const s = loadSettings(dir, home).sandbox
    expect(s).toMatchObject({ mode: 'workspace-write', writableRoots: ['~/cache'] })
    expect(s?.network).not.toBe(true)
    const p = resolveSandboxPolicy(s, {}, home)
    expect(p).toEqual({ mode: 'workspace-write', network: false, writableRoots: [path.join(home, 'cache')] })
    fs.writeFileSync(path.join(dir, '.ode', 'settings.json'), JSON.stringify({ sandbox: { mode: 'read-only' } }))
    expect(resolveSandboxPolicy(loadSettings(dir, home).sandbox, {}, home).mode).toBe('read-only')
  })

  it('resolves the policy: default off, flags override, network off in sandboxed modes', () => {
    expect(resolveSandboxPolicy(undefined, {}, home)).toEqual(NO_SANDBOX)
    expect(resolveSandboxPolicy({ mode: 'read-only' }, {}, home)).toEqual(RO)
    expect(resolveSandboxPolicy({ mode: 'read-only' }, { mode: 'workspace-write', network: true }, home)).toMatchObject({ mode: 'workspace-write', network: true })
    expect(resolveSandboxPolicy({ mode: 'workspace-write', writableRoots: ['relative', '/abs'] }, {}, home).writableRoots).toEqual(['/abs'])
    expect(describeSandbox(WS)).toBe('workspace-write, network off')
    expect(describeSandbox(NO_SANDBOX)).toMatch(/^off/)
  })

  it('BL-091c: defaults to workspace-write without network where the sandbox works, else off with the reason', () => {
    const ok = { available: true, backend: 'bubblewrap' as const, path: '/usr/bin/bwrap' }
    const r = resolveSandbox(undefined, {}, { home, support: ok, env: {} })
    expect(r).toEqual({ policy: WS, source: 'default', default: { mode: 'workspace-write' } })
    // a network choice without a mode still applies to the default mode
    expect(resolveSandbox({ network: true }, {}, { home, support: ok, env: {} }).policy).toMatchObject({ mode: 'workspace-write', network: true })
    // explicit choices win and say where they came from
    expect(resolveSandbox({ mode: 'full' }, {}, { home, support: ok, env: {} })).toMatchObject({ policy: NO_SANDBOX, source: 'settings' })
    expect(resolveSandbox(undefined, { mode: 'read-only' }, { home, support: ok, env: {} })).toMatchObject({ policy: RO, source: 'flag' })
    // unsupported, broken, unverified, opted out, or never probed: off, with the reason
    const none = { available: false, backend: 'none' as const, reason: 'no OS sandbox on Windows yet', fix: 'use WSL2' }
    // …and with no sandbox on this system at all, the caller keeps approvals on for commands (execApprovalFor)
    expect(resolveSandbox(undefined, {}, { home, support: none, env: {} })).toEqual({ policy: NO_SANDBOX, source: 'default', default: { mode: 'full', reason: 'no OS sandbox on Windows yet', fix: 'use WSL2' }, unprotected: { reason: 'no OS sandbox on Windows yet' } })
    const mac = { available: true, backend: 'seatbelt' as const, path: '/usr/bin/sandbox-exec', unverified: true }
    expect(defaultSandbox(mac, {})).toMatchObject({ mode: 'full', reason: expect.stringMatching(/Seatbelt.*verified/) })
    expect(defaultSandbox(ok, { ODE_SANDBOX_DEFAULT: 'off' })).toMatchObject({ mode: 'full', reason: expect.stringMatching(/ODE_SANDBOX_DEFAULT=off/) })
    expect(defaultSandbox(undefined, {}).mode).toBe('full')
    expect(defaultSandbox(detectSandbox({ platform: 'win32' }), {})).toMatchObject({ mode: 'full', reason: expect.stringMatching(/Windows/) })
    // a cloned repo's "full" can't switch the default off; stricter project modes still apply
    expect(mergeSandboxSettings(undefined, [{ mode: 'full', network: true }])).toBeUndefined()
    expect(mergeSandboxSettings(undefined, [{ mode: 'read-only' }])).toEqual({ mode: 'read-only' })
    expect(mergeSandboxSettings({ network: true }, [{ mode: 'full' }])).toEqual({ network: true })
  })

  it('saves mode and network into the user settings file, keeping other keys', () => {
    const file = path.join(home, '.ode', 'settings.json')
    fs.mkdirSync(path.dirname(file))
    fs.writeFileSync(file, JSON.stringify({ model: 'x', sandbox: { writableRoots: ['/a'] } }))
    expect(saveSandboxSettings(file, { mode: 'workspace-write', network: false })).toEqual({ mode: 'workspace-write', network: false, writableRoots: ['/a'] })
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ model: 'x', sandbox: { mode: 'workspace-write', network: false, writableRoots: ['/a'] } })
    expect(() => saveSandboxSettings(file, { mode: 'nope' as any })).toThrow(/mode/)
    // null: back to the default
    expect(saveSandboxSettings(file, { mode: null })).toEqual({ network: false, writableRoots: ['/a'] })
  })
})

describe('sandbox layout and commands', () => {
  it('protects .ode, .git/hooks and .git/config inside the workspace', () => {
    execFileSync('git', ['init', '-q'], { cwd: dir })
    fs.mkdirSync(path.join(dir, '.ode'))
    const l = sandboxLayout(WS, dir)
    expect(l.writable).toContain(dir)
    expect(l.protect).toEqual(expect.arrayContaining([path.join(dir, '.ode'), path.join(dir, '.git', 'hooks'), path.join(dir, '.git', 'config')]))
    expect(sandboxLayout(RO, dir)).toEqual({ writable: [], protect: [] })
  })

  it('builds a bubblewrap command line (network namespace only when the network is off)', () => {
    const fake = { available: true, backend: 'bubblewrap' as const, path: '/usr/bin/bwrap' }
    const a = sandboxedCommand('echo hi', WS, { cwd: dir, support: fake })
    expect(a.file).toBe('/usr/bin/bwrap')
    expect(a.args.join(' ')).toContain(`--bind ${dir} ${dir}`)
    expect(a.args).toContain('--unshare-net')
    expect(a.args.slice(-4)).toEqual(['--', 'bash', '-c', 'echo hi'])
    // a workspace under /tmp is shown again on top of the private /tmp
    expect(a.args.indexOf('--tmpfs')).toBeLessThan(a.args.lastIndexOf(dir))
    expect(sandboxedCommand('echo hi', { ...WS, network: true }, { cwd: dir, support: fake }).args).not.toContain('--unshare-net')
    expect(sandboxedCommand('echo hi', NO_SANDBOX, { cwd: dir, support: fake }).args).toEqual(['-c', 'echo hi'])
  })

  it('BL-208: points TMPDIR at the private /tmp when the real one would be hidden or read-only', () => {
    const fake = { available: true, backend: 'bubblewrap' as const, path: '/usr/bin/bwrap' }
    const tmpArgs = (TMPDIR: string | undefined, policy: SandboxPolicy = WS) => {
      const a = sandboxedCommand('true', policy, { cwd: dir, support: fake, env: TMPDIR === undefined ? {} : { TMPDIR } }).args
      const i = a.indexOf('--setenv')
      return i < 0 ? undefined : a.slice(i, i + 3)
    }
    expect(tmpArgs('/tmp/ode-agent-test-run-abc')).toEqual(['--setenv', 'TMPDIR', '/tmp'])
    expect(tmpArgs('/var/tmp/someone')).toEqual(['--setenv', 'TMPDIR', '/tmp'])
    expect(tmpArgs('/tmp/ode-agent-test-run-abc', RO)).toEqual(['--setenv', 'TMPDIR', '/tmp'])
    expect(tmpArgs(undefined)).toBeUndefined()
    expect(tmpArgs('/tmp')).toBeUndefined()
    expect(tmpArgs('/tmp/')).toBeUndefined()
    expect(tmpArgs('relative/tmp')).toBeUndefined()
    // a TMPDIR inside the (writable) workspace is left alone
    expect(tmpArgs(path.join(dir, '.tmp'))).toBeUndefined()
    // the setenv comes before the command
    const a = sandboxedCommand('true', WS, { cwd: dir, support: fake, env: { TMPDIR: '/tmp/x' } }).args
    expect(a.indexOf('--setenv')).toBeLessThan(a.indexOf('--'))
  })

  it('fails closed when the sandbox is requested but unavailable', () => {
    const none = { available: false, backend: 'none' as const, reason: 'bwrap not found', fix: 'install bubblewrap' }
    expect(() => sandboxedCommand('true', WS, { cwd: dir, support: none })).toThrow(SandboxUnavailableError)
    expect(() => sandboxedCommand('true', WS, { cwd: dir, support: none })).toThrow(/\/sandbox full/)
    expect(detectSandbox({ platform: 'win32' })).toMatchObject({ available: false, backend: 'none' })
    expect(detectSandbox({ platform: 'linux', env: { PATH: '/nonexistent' }, probe: false })).toMatchObject({ available: false })
  })

  it('writes a Seatbelt profile for macOS (untested there)', () => {
    const p = seatbeltProfile(WS, 2, 1)
    expect(p).toMatch(/\(deny default\)|\(allow default\)/)
    expect(p).toContain('file-write')
    expect(seatbeltProfile({ ...WS, network: true }, 1, 0)).not.toBe(p)
  })

  it('spots sandbox-looking failures', () => {
    expect(looksSandboxBlocked('touch: cannot touch \'/etc/x\': Read-only file system', WS)).toBe(true)
    expect(looksSandboxBlocked('curl: (6) Could not resolve host: example.com', WS)).toBe(true)
    expect(looksSandboxBlocked('Read-only file system', NO_SANDBOX)).toBe(false)
  })
})

describe('permission escalation (outside_sandbox)', () => {
  const subj = { tool: 'Bash', kind: 'exec' as const, command: 'npm install', outsideSandbox: 'needs the network' }
  it('always asks, even in auto mode or with allow rules', () => {
    for (const mode of ['auto', 'acceptEdits', 'default'] as const) {
      const e = new PermissionEngine({ cwd: dir, mode, rules: { allow: ['Bash', 'Bash(npm *)'] } })
      const d = e.evaluate(subj)
      expect(d.decision).toBe('ask')
      expect(d.reason).toMatch(/outside the sandbox: needs the network/)
    }
  })
  it('deny rules still win; plan mode never auto-runs it', () => {
    expect(new PermissionEngine({ cwd: dir, rules: { deny: ['Bash(npm *)'] } }).evaluate(subj).decision).toBe('deny')
    expect(new PermissionEngine({ cwd: dir, mode: 'plan' }).evaluate(subj).decision).not.toBe('allow')
  })
})

const drain = async (gen: AsyncGenerator<AgentEvent>, onPerm?: (e: Extract<AgentEvent, { type: 'permission.request' }>) => void) => {
  const out: AgentEvent[] = []
  for await (const e of gen) {
    out.push(e)
    if (e.type === 'permission.request') onPerm?.(e)
  }
  return out
}

describe('session wiring', () => {
  it('outside_sandbox asks even in auto mode, offers only a BashOutsideSandbox rule (BL-280), and the system prompt explains the sandbox', async () => {
    const model = new ScriptedMockModel([{ toolCalls: [{ name: 'Bash', input: { command: 'echo out', outside_sandbox: 'install packages' } }] }, { text: 'done' }])
    const fake = { available: true, backend: 'bubblewrap' as const, path: '/usr/bin/bwrap' }
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto', home, sandbox: WS, sandboxSupport: fake })
    let req: any
    const ev = await drain(s.send('go'), (e) => {
      req = e
      s.respond(e.requestId, 'approve_always')
    })
    expect(req).toMatchObject({ name: 'Bash', outsideSandbox: 'install packages' })
    expect(req.suggestedRule).toBe('BashOutsideSandbox(echo out *)')
    const result = ev.find((e) => e.type === 'tool.result') as any
    expect(result.output).toContain('out') // approved: ran without the sandbox
    expect(s.permissions.rules().allow ?? []).not.toContain('Bash(echo out)')
    expect(s.permissions.rules().allow ?? []).toContain('BashOutsideSandbox(echo out *)')
    const sys = JSON.stringify(model.calls[0]!.prompt[0])
    expect(sys).toMatch(/sandbox/i)
    expect(sys).toContain('workspace-write')
    expect(s.sandbox().policy).toEqual(WS)
    s.setSandbox(NO_SANDBOX)
    expect(s.sandbox().policy.mode).toBe('full')
  })

  it('no sandbox: outside_sandbox is just a normal command', async () => {
    const model = new ScriptedMockModel([{ toolCalls: [{ name: 'Bash', input: { command: 'echo plain', outside_sandbox: 'x' } }] }, { text: 'done' }])
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto', home })
    const ev = await drain(s.send('go'))
    expect(ev.some((e) => e.type === 'permission.request')).toBe(false)
    expect(JSON.stringify(model.calls[0]!.prompt[0])).not.toMatch(/workspace-write/)
  })

  it('the system prompt says when the sandbox is unavailable', () => {
    const p = buildSystemPrompt({ cwd: dir, mode: 'default', tools: [bashTool as any], skills: [], home, sandbox: { policy: WS, support: { available: false, backend: 'none', reason: 'bwrap not found', fix: 'install bubblewrap' } } } as any)
    expect(p.text).toMatch(/bwrap not found/)
  })
})

describe.skipIf(!linuxSandbox)('bubblewrap on Linux (e2e)', () => {
  let jobs: BackgroundJobs
  let ctx: ToolContext
  let out: string // a folder outside the workspace and outside /tmp (which the sandbox replaces)
  const run = async (command: string, policy: SandboxPolicy = WS, extra: Record<string, unknown> = {}) => {
    ctx.sandbox = { policy, support }
    const r: any = await bashTool.execute({ command, ...extra } as any, ctx)
    return typeof r === 'string' ? r : (r.output ?? JSON.stringify(r))
  }
  beforeEach(() => {
    jobs = new BackgroundJobs({ killGraceMs: 300 })
    ctx = { cwd: dir, readFiles: new Set(), jobs }
    out = fs.realpathSync(fs.mkdtempSync('/var/tmp/agent-sbx-out-'))
  })
  afterEach(async () => {
    await jobs.dispose()
    fs.rmSync(out, { recursive: true, force: true })
  })

  it('workspace-write: writes in the workspace, not outside it', async () => {
    const res = await run(`echo hi > inside.txt && cat inside.txt; echo x > ${out}/outside.txt; echo rc=$?`)
    expect(res).toContain('hi')
    expect(res).toMatch(/Read-only file system/)
    expect(fs.readFileSync(path.join(dir, 'inside.txt'), 'utf8')).toBe('hi\n')
    expect(fs.existsSync(path.join(out, 'outside.txt'))).toBe(false)
  })

  it('keeps .ode, .git/hooks and .git/config read-only; git still works', async () => {
    execFileSync('git', ['init', '-q'], { cwd: dir })
    fs.mkdirSync(path.join(dir, '.ode'))
    const res = await run(
      'echo evil > .ode/settings.json; echo a=$?; echo "#!/bin/sh" > .git/hooks/pre-commit; echo b=$?; git config user.name x; echo c=$?; echo f > f.txt && git add f.txt && echo d=$?',
    )
    expect(res).toMatch(/a=1/)
    expect(res).toMatch(/b=1/)
    expect(res).toMatch(/c=[1-9]/)
    expect(res).toMatch(/d=0/)
    expect(fs.existsSync(path.join(dir, '.ode', 'settings.json'))).toBe(false)
    expect(fs.existsSync(path.join(dir, '.git', 'hooks', 'pre-commit'))).toBe(false)
  })

  it('BL-208: mktemp works inside the sandbox even when TMPDIR is a /tmp subfolder the sandbox hides', async () => {
    const prev = process.env.TMPDIR
    const hidden = fs.mkdtempSync('/tmp/agent-sbx-tmpdir-')
    process.env.TMPDIR = hidden
    try {
      const res = await run('d=$(mktemp -d) && echo made=$d && echo tmp=$TMPDIR')
      expect(res).toMatch(/made=\/tmp\/tmp\.\w+/)
      expect(res).toContain('tmp=/tmp')
      expect(res).not.toContain(hidden)
    } finally {
      if (prev === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = prev
      fs.rmSync(hidden, { recursive: true, force: true })
    }
  })

  it('read-only: nothing in the workspace changes; a private /tmp works', async () => {
    const res = await run('echo x > a.txt; echo a=$?; echo t > /tmp/sbx-probe && cat /tmp/sbx-probe', RO)
    expect(res).toMatch(/a=1/)
    expect(res).toContain('t')
    expect(fs.existsSync(path.join(dir, 'a.txt'))).toBe(false)
    expect(fs.existsSync('/tmp/sbx-probe')).toBe(false)
  })

  it('network off blocks connections to the host; network on allows them', async () => {
    const srv = net.createServer((c) => c.end('pong\n'))
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
    const port = (srv.address() as net.AddressInfo).port
    try {
      const cmd = `exec 3<>/dev/tcp/127.0.0.1/${port} && cat <&3; echo rc=$?`
      expect(await run(cmd)).not.toContain('pong')
      expect(await run(cmd, { ...WS, network: true })).toContain('pong')
    } finally {
      srv.close()
    }
  })

  it('outside_sandbox runs the command with full access', async () => {
    const res = await run(`echo x > ${out}/escaped.txt; echo rc=$?`, WS, { outside_sandbox: 'test' })
    expect(res).toContain('rc=0')
    expect(fs.existsSync(path.join(out, 'escaped.txt'))).toBe(true)
  })

  it('a failed write gets a hint about the sandbox', async () => {
    const res = await run(`touch ${out}/nope`)
    expect(res).toMatch(/sandbox/i)
    expect(res).toMatch(/outside_sandbox/)
  })

  it('background jobs are sandboxed and can be killed; timeouts still kill', async () => {
    const r = await run(`echo x > ${out}/bg.txt; echo started; sleep 30`, WS, { run_in_background: true })
    expect(r).toMatch(/bg-1/)
    const job = jobs.list()[0]!
    expect(job.sandbox).toBe('workspace-write')
    await new Promise((res) => setTimeout(res, 500))
    expect(fs.existsSync(path.join(out, 'bg.txt'))).toBe(false)
    await jobs.kill(job.id)
    const t = Date.now()
    const res = await run('sleep 20', WS, { timeout: 800 })
    expect(Date.now() - t).toBeLessThan(10_000)
    expect(res).toMatch(/timed out|timeout|killed/i)
  }, 20_000)
})
