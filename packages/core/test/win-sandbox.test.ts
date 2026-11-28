// BL-209: Windows (no OS sandbox) — fresh installs default to Off, a saved sandboxed mode falls back to Off with
// approvals, and commands get a shell that exists on a stock Windows machine.
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildSystemPrompt,
  commandSpawnOptions,
  defaultSandbox,
  detectSandbox,
  execApprovalFor,
  execApprovalReason,
  findShell,
  gitBashCandidates,
  mergeSandboxSettings,
  NO_SANDBOX,
  PermissionEngine,
  resolveSandbox,
  SandboxUnavailableError,
  sandboxedCommand,
  setShellForTests,
  shellCommand,
  shellPromptLine,
} from '../src'

const win = () => detectSandbox({ platform: 'win32' })

describe('BL-209: sandbox on Windows', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    setShellForTests(undefined)
  })

  it('detects no sandbox, and says so in words the UI can show (Off, WSL2) — no bare "full"', () => {
    const s = win()
    expect(s).toMatchObject({ available: false, backend: 'none', reason: 'Windows has no OS sandbox for the agent yet' })
    expect(s.fix).toMatch(/Keep the sandbox Off/)
    expect(s.fix).toMatch(/WSL2 \(Linux\)/)
    expect(s.fix).not.toMatch(/mode "full"/)
  })

  it('ODE_SANDBOX_PLATFORM=win32 simulates Windows (screenshots/e2e); other values are ignored', () => {
    expect(detectSandbox({ env: { ODE_SANDBOX_PLATFORM: 'win32' } })).toMatchObject({ available: false, backend: 'none', reason: 'Windows has no OS sandbox for the agent yet' })
    expect(detectSandbox({ env: { ODE_SANDBOX_PLATFORM: 'linux' }, platform: 'darwin', probe: false }).backend).toBe('seatbelt')
  })

  it('a fresh install (nothing saved) uses Off by default, so commands run (with approvals)', () => {
    const r = resolveSandbox(undefined, {}, { home: '/h', support: win(), env: {} })
    expect(r.source).toBe('default')
    expect(r.policy).toEqual(NO_SANDBOX)
    expect(r.fallback).toBeUndefined()
    expect(defaultSandbox(win(), {}).mode).toBe('full')
  })

  it('with process.platform mocked to win32, detectSandbox() needs no argument', () => {
    const orig = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      expect(detectSandbox()).toMatchObject({ available: false, backend: 'none' })
      expect(resolveSandbox({ mode: 'workspace-write', network: true }, {}, { home: '/h', support: detectSandbox(), env: {} }).fallback?.from).toBe('workspace-write')
    } finally {
      Object.defineProperty(process, 'platform', orig)
    }
  })

  it('a saved workspace-write that can’t start falls back to Off for this run, keeps the setting, and reports why', () => {
    const r = resolveSandbox({ mode: 'workspace-write', network: true }, {}, { home: '/h', support: win(), env: {} })
    expect(r.source).toBe('settings')
    expect(r.policy).toEqual(NO_SANDBOX)
    expect(r.fallback).toMatchObject({ from: 'workspace-write', reason: 'Windows has no OS sandbox for the agent yet' })
    expect(r.default.mode).toBe('full')
    // read-only too
    expect(resolveSandbox({ mode: 'read-only' }, {}, { home: '/h', support: win(), env: {} }).fallback?.from).toBe('read-only')
    // Off saved: nothing to fall back from
    expect(resolveSandbox({ mode: 'full' }, {}, { home: '/h', support: win(), env: {} }).fallback).toBeUndefined()
  })

  it('no OS sandbox and nobody chose that: commands need approval one by one, in Auto too', () => {
    const r = resolveSandbox(undefined, {}, { home: '/h', support: win(), env: {} })
    expect(r.unprotected).toEqual({ reason: 'Windows has no OS sandbox for the agent yet' })
    const reason = execApprovalFor(r)!
    expect(reason).toBe('Windows has no OS sandbox for the agent yet, so each command needs your approval')
    const cmd = { tool: 'Bash', kind: 'exec' as const, command: 'npm test' }
    const auto = new PermissionEngine({ cwd: '/w', mode: 'auto', execApproval: reason })
    // an ordinary question, not a safety check: "always allow" and an allow rule answer it for good
    expect(auto.evaluate(cmd)).toEqual({ decision: 'ask', reason })
    expect(auto.reusableRule(cmd)).toBe('Bash(npm test*)')
    auto.addAllowRule('Bash(npm test*)')
    expect(auto.evaluate(cmd).decision).toBe('allow')
    // edits and reads are not commands; Full access asks nothing
    expect(auto.evaluate({ tool: 'Edit', kind: 'edit', paths: ['/w/a.ts'] }).decision).toBe('allow')
    expect(auto.evaluate({ tool: 'Read', kind: 'read', paths: ['/w/a.ts'] }).decision).toBe('allow')
    expect(new PermissionEngine({ cwd: '/w', mode: 'fullAccess', execApproval: reason }).evaluate(cmd).decision).toBe('allow')
    // any other system without a sandbox of its own is in the same place
    expect(execApprovalFor(resolveSandbox(undefined, {}, { home: '/h', support: detectSandbox({ platform: 'freebsd' }), env: {} }))).toBe('no OS sandbox on freebsd yet, so each command needs your approval')
  })

  it('running without a sandbox by choice keeps Auto as it was: a saved Off, a flag, ODE_SANDBOX_DEFAULT=off', () => {
    const none = (r: ReturnType<typeof resolveSandbox>) => [r.unprotected, execApprovalFor(r)]
    expect(none(resolveSandbox({ mode: 'full' }, {}, { home: '/h', support: win(), env: {} }))).toEqual([undefined, undefined])
    expect(none(resolveSandbox(undefined, { mode: 'full' }, { home: '/h', support: win(), env: {} }))).toEqual([undefined, undefined])
    expect(none(resolveSandbox(undefined, { mode: 'off' }, { home: '/h', support: win(), env: {} }))).toEqual([undefined, undefined])
    expect(none(resolveSandbox(undefined, {}, { home: '/h', support: win(), env: { ODE_SANDBOX_DEFAULT: 'off' } }))).toEqual([undefined, undefined])
    // a project file cannot make that choice for the user: its `full` is ignored while the user set nothing
    const merged = mergeSandboxSettings(undefined, [{ mode: 'full' }])
    expect(execApprovalFor(resolveSandbox(merged, {}, { home: '/h', support: win(), env: {} }))).toMatch(/each command needs your approval/)
  })

  it('where a sandbox exists, nothing changes: on by default, or off with the fix when it cannot start', () => {
    const linux = resolveSandbox(undefined, {}, { home: '/h', support: { available: true, backend: 'bubblewrap', path: '/usr/bin/bwrap' }, env: {} })
    expect([linux.policy.mode, linux.unprotected, execApprovalFor(linux)]).toEqual(['workspace-write', undefined, undefined])
    const mac = resolveSandbox(undefined, {}, { home: '/h', support: { available: true, backend: 'seatbelt', path: '/usr/bin/sandbox-exec' }, env: {} })
    expect([mac.policy.mode, mac.unprotected]).toEqual(['workspace-write', undefined])
    const noBwrap = resolveSandbox(undefined, {}, { home: '/h', support: { available: false, backend: 'bubblewrap', reason: 'bubblewrap (bwrap) is not installed' }, env: {} })
    expect([noBwrap.policy.mode, noBwrap.unprotected, execApprovalFor(noBwrap)]).toEqual(['full', undefined, undefined])
    // a caller that never probed
    expect(resolveSandbox(undefined, {}, { home: '/h', env: {} }).unprotected).toBeUndefined()
    // the saved mode that cannot start keeps its own wording
    const fb = resolveSandbox({ mode: 'workspace-write' }, {}, { home: '/h', support: win(), env: {} })
    expect(fb.unprotected).toBeUndefined()
    expect(execApprovalFor(fb)).toBe(execApprovalReason(fb.fallback!))
  })

  it('a CLI flag still fails closed (asked for explicitly this run)', () => {
    const r = resolveSandbox(undefined, { mode: 'workspace-write' }, { home: '/h', support: win(), env: {} })
    expect(r.source).toBe('flag')
    expect(r.fallback).toBeUndefined()
    expect(r.policy.mode).toBe('workspace-write')
    expect(() => sandboxedCommand('dir', r.policy, { cwd: 'C:\\w', support: win() })).toThrow(SandboxUnavailableError)
  })

  it('the fallback never weakens approvals: commands ask even in auto mode, edits don’t, allow rules still win', () => {
    const fb = resolveSandbox({ mode: 'workspace-write' }, {}, { home: '/h', support: win(), env: {} }).fallback!
    const reason = execApprovalReason(fb)
    expect(reason).toMatch(/workspace-write sandbox you picked can't start here \(Windows has no OS sandbox for the agent yet\)/)
    const auto = new PermissionEngine({ cwd: '/w', mode: 'auto', execApproval: reason })
    expect(auto.evaluate({ tool: 'Bash', kind: 'exec', command: 'npm test', paths: [] } as never)).toMatchObject({ decision: 'ask', reason })
    expect(auto.evaluate({ tool: 'Edit', kind: 'edit', paths: ['/w/a.ts'] } as never).decision).toBe('allow')
    const plain = new PermissionEngine({ cwd: '/w', mode: 'auto' })
    expect(plain.evaluate({ tool: 'Bash', kind: 'exec', command: 'npm test', paths: [] } as never).decision).toBe('allow')
    const ruled = new PermissionEngine({ cwd: '/w', mode: 'auto', execApproval: reason, rules: { allow: ['Bash(npm test)'] } })
    expect(ruled.evaluate({ tool: 'Bash', kind: 'exec', command: 'npm test', paths: [] } as never).decision).toBe('allow')
    const dflt = new PermissionEngine({ cwd: '/w', mode: 'default', execApproval: reason })
    expect(dflt.evaluate({ tool: 'Bash', kind: 'exec', command: 'npm test', paths: [] } as never).decision).toBe('ask')
  })

  it('Off runs commands through the machine’s shell (Git Bash, else PowerShell), not a bare `bash`', () => {
    setShellForTests({ kind: 'powershell', file: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command'] })
    expect(sandboxedCommand('Get-ChildItem', NO_SANDBOX, { cwd: 'C:\\w', support: win() })).toEqual({
      file: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', 'Get-ChildItem'],
    })
    expect(shellCommand('ls', { kind: 'bash', file: 'bash', args: ['-c'] })).toEqual({ file: 'bash', args: ['-c', 'ls'] })
  })
})

describe('BL-209: finding a shell on Windows', () => {
  const env = { ProgramFiles: 'C:\\Program Files', SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', USERPROFILE: 'C:\\Users\\me' }
  const has = (...files: string[]) => (p: string) => files.includes(p)

  it('POSIX keeps plain bash', () => {
    expect(findShell({ platform: 'linux', env: {} })).toEqual({ kind: 'bash', file: 'bash', args: ['-c'] })
    expect(findShell({ platform: 'darwin', env: {} }).file).toBe('bash')
  })

  it('finds Git Bash next to git on PATH (cmd\\, bin\\ and mingw64\\bin\\ layouts)', () => {
    expect(gitBashCandidates('C:\\Program Files\\Git\\cmd\\git.exe')[0]).toBe('C:\\Program Files\\Git\\bin\\bash.exe')
    expect(gitBashCandidates('D:\\tools\\Git\\mingw64\\bin\\git.exe')[0]).toBe('D:\\tools\\Git\\bin\\bash.exe')
    const s = findShell({ platform: 'win32', env, which: (b) => (b === 'git' ? 'D:\\tools\\Git\\cmd\\git.exe' : undefined), exists: has('D:\\tools\\Git\\bin\\bash.exe') })
    expect(s).toEqual({ kind: 'bash', file: 'D:\\tools\\Git\\bin\\bash.exe', args: ['-c'] })
  })

  it('finds Git Bash in Program Files, per-user installs, and ODE_SHELL first', () => {
    expect(findShell({ platform: 'win32', env, which: () => undefined, exists: has('C:\\Program Files\\Git\\bin\\bash.exe') }).file).toBe('C:\\Program Files\\Git\\bin\\bash.exe')
    expect(findShell({ platform: 'win32', env, which: () => undefined, exists: has('C:\\Users\\me\\AppData\\Local\\Programs\\Git\\bin\\bash.exe') }).file).toBe('C:\\Users\\me\\AppData\\Local\\Programs\\Git\\bin\\bash.exe')
    expect(
      findShell({ platform: 'win32', env: { ...env, ODE_SHELL: 'E:\\msys64\\usr\\bin\\bash.exe' }, which: () => undefined, exists: has('E:\\msys64\\usr\\bin\\bash.exe', 'C:\\Program Files\\Git\\bin\\bash.exe') }).file,
    ).toBe('E:\\msys64\\usr\\bin\\bash.exe')
  })

  it('never picks the WSL launcher (System32\\bash.exe), and falls back to Windows PowerShell', () => {
    const ps = path.win32.join('C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const s = findShell({ platform: 'win32', env, which: (b) => (b === 'bash' ? 'C:\\Windows\\System32\\bash.exe' : undefined), exists: has(ps, 'C:\\Windows\\System32\\bash.exe') })
    expect(s).toEqual({ kind: 'powershell', file: ps, args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command'] })
  })

  it('tells the model which shell it has on Windows (and says nothing elsewhere)', () => {
    expect(shellPromptLine({ kind: 'powershell', file: 'powershell.exe', args: [] }, 'win32')).toMatch(/PowerShell syntax/)
    expect(shellPromptLine({ kind: 'bash', file: 'C:\\Git\\bin\\bash.exe', args: ['-c'] }, 'win32')).toMatch(/Git Bash/)
    expect(shellPromptLine({ kind: 'bash', file: 'bash', args: ['-c'] }, 'linux')).toBeUndefined()
    expect(typeof buildSystemPrompt).toBe('function')
  })

  it('doesn’t detach (console windows) on Windows; still detaches on POSIX for group kill', () => {
    expect(commandSpawnOptions('win32')).toEqual({ detached: false, windowsHide: true })
    expect(commandSpawnOptions('linux')).toEqual({ detached: true, windowsHide: true })
  })
})
