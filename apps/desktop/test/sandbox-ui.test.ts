import { applyEvent, emptyState } from '@ode/client'
import type { SandboxResponse } from '@ode/server'
import { describe, expect, it } from 'vitest'
import { planComposerBar } from '../src/renderer/src/lib/composer-bar'
import {
  backendStatus,
  chosenMode,
  defaultOff,
  isEscalation,
  modeTag,
  outsideSandboxReason,
  sandboxChip,
  SANDBOX_MODE_ORDER,
  savedNote,
  tildePath,
  workspacePath,
  workspaceTightened,
} from '../src/renderer/src/lib/sandbox'

const res = (
  o: { mode?: SandboxResponse['policy']['mode']; network?: boolean; user?: SandboxResponse['user']; support?: Partial<SandboxResponse['support']>; source?: SandboxResponse['source']; default?: SandboxResponse['default'] } = {},
): SandboxResponse => ({
  policy: { mode: o.mode ?? 'workspace-write', network: o.network ?? false, writableRoots: ['/w'] },
  source: o.source ?? 'settings',
  default: o.default ?? { mode: 'workspace-write' },
  user: o.user ?? { mode: o.mode ?? 'workspace-write', network: o.network },
  support: { available: true, backend: 'bubblewrap', path: '/usr/bin/bwrap', ...o.support },
  layout: { writable: ['/w', '/tmp'], protect: ['/w/.ode', '/w/.git/hooks'] },
  settingsFile: '/home/me/.ode/settings.json',
})

describe('sandbox chip (BL-091b)', () => {
  it('names the mode, network and broken setups', () => {
    expect(sandboxChip(undefined)).toBeUndefined()
    expect(sandboxChip(res())).toMatchObject({ label: 'Sandboxed', tone: 'on' })
    expect(sandboxChip(res())!.title).toContain('network off (bubblewrap)')
    expect(sandboxChip(res({ network: true }))).toMatchObject({ label: 'Sandboxed · net', tone: 'on' })
    expect(sandboxChip(res({ mode: 'read-only' }))).toMatchObject({ label: 'Read-only', tone: 'ro' })
    expect(sandboxChip(res({ mode: 'full' }))).toMatchObject({ label: 'No sandbox', tone: 'off' })
    // off wins over "unavailable": nothing is blocked
    expect(sandboxChip(res({ mode: 'full', support: { available: false, reason: 'no bwrap' } }))!.tone).toBe('off')
    const bad = sandboxChip(res({ support: { available: false, reason: 'bubblewrap is not installed' } }))!
    expect(bad).toMatchObject({ label: 'Sandbox unavailable', tone: 'warn' })
    expect(bad.title).toContain('bubblewrap is not installed')
  })

  it('goes icon-only together with the mode chip in a narrow composer', () => {
    const base = { mode: 'Accept edits', model: 'deepseek-chat', think: '', ring: '00%', usage: '', deliver: false }
    expect(planComposerBar({ ...base, width: 700, sandbox: 'Sandboxed' }).modeCompact).toBe(false)
    let at = 0
    for (let w = 700; w > 200; w -= 2)
      if (planComposerBar({ ...base, width: w, sandbox: 'Sandboxed' }).modeCompact) {
        at = w
        break
      }
    let without = 0
    for (let w = 700; w > 200; w -= 2)
      if (planComposerBar({ ...base, width: w }).modeCompact) {
        without = w
        break
      }
    // the chip costs room, so the row compacts earlier with it
    expect(at).toBeGreaterThan(without)
  })
})

describe('Settings → Sandbox helpers (BL-091b)', () => {
  it('backend status: ready, unverified, or broken with a copyable fix', () => {
    expect(backendStatus(res().support)).toMatchObject({ tone: 'ok', title: 'bubblewrap is ready', detail: '/usr/bin/bwrap' })
    expect(backendStatus({ available: true, backend: 'seatbelt', unverified: true })).toMatchObject({ tone: 'warn', detail: 'not verified on this platform yet' })
    const broken = backendStatus({ available: false, backend: 'bubblewrap', reason: 'bubblewrap is not installed', fix: 'Install it: sudo apt install bubblewrap (Debian/Ubuntu) or sudo dnf install bubblewrap' })
    expect(broken).toMatchObject({ tone: 'bad', title: 'bubblewrap can’t run here', detail: 'bubblewrap is not installed', command: 'sudo apt install bubblewrap' })
    expect(backendStatus({ available: false, backend: 'none', reason: 'Windows' })).toMatchObject({ tone: 'bad', title: 'No OS sandbox on this system', command: undefined })
  })

  it('safest useful mode first; workspace settings that tighten are called out', () => {
    expect(SANDBOX_MODE_ORDER[0]).toBe('workspace-write')
    expect(workspaceTightened(res())).toBeUndefined()
    expect(workspaceTightened({ ...res({ mode: 'read-only' }), user: { mode: 'workspace-write' } })).toContain('mode read-only')
    expect(workspaceTightened({ ...res({ network: false }), user: { mode: 'workspace-write', network: true } })).toContain('network off')
    // nothing set by you = the machine's default; a workspace stricter than that is called out
    expect(workspaceTightened({ ...res(), user: {} })).toBeUndefined()
    expect(workspaceTightened({ ...res(), user: {}, default: { mode: 'full', reason: 'no bwrap' } })).toContain('workspace write')
  })

  it('paths read relative to the workspace or the home folder', () => {
    expect(workspacePath('/w', '/w', '/home/me')).toBe('.')
    expect(workspacePath('/w/.ode', '/w/', '/home/me')).toBe('./.ode')
    expect(workspacePath('/home/me/.cache', '/w', '/home/me')).toBe('~/.cache')
    expect(workspacePath('/tmp', '/w', '/home/me')).toBe('/tmp')
    expect(tildePath('/home/me', '/home/me/')).toBe('~')
    expect(tildePath('/home/meow/x', '/home/me')).toBe('/home/meow/x')
  })

  it('saved notes', () => {
    expect(savedNote({ mode: 'full' }, { mode: 'full' })).toContain('Sandbox off')
    expect(savedNote({ mode: 'read-only' }, { mode: 'read-only' })).toBe('Sandbox: read-only. Applies from the next message.')
    expect(savedNote({ network: true }, { mode: 'workspace-write', network: true })).toBe('Network on inside the sandbox')
    expect(savedNote({ mode: 'workspace-write' }, {})).toContain('Sandbox off') // server cleared it
  })
})

describe('"outside the sandbox" approvals (BL-091b)', () => {
  it('the live request carries the agent’s reason; it is an allow-once escalation', () => {
    let st = emptyState()
    st = applyEvent(st, { type: 'tool.call', toolCallId: 't1', name: 'Bash', input: { command: 'touch ../x', outside_sandbox: 'write next to the repo' } } as any)
    st = applyEvent(st, { type: 'permission.request', requestId: 'r1', toolCallId: 't1', name: 'Bash', input: { command: 'touch ../x', outside_sandbox: 'write next to the repo' }, reason: 'outside', preview: '(outside the sandbox) $ touch ../x', outsideSandbox: 'write next to the repo' } as any)
    const t = st.items.find((i) => i.kind === 'tool') as any
    expect(t.status).toBe('awaiting')
    expect(t.permission).toMatchObject({ requestId: 'r1', outsideSandbox: 'write next to the repo' })
    expect(isEscalation(t)).toBe(true)
    expect(outsideSandboxReason(t)).toBe('write next to the repo')
    st = applyEvent(st, { type: 'permission.result', requestId: 'r1', toolCallId: 't1', decision: 'approve' } as any)
    const done = st.items.find((i) => i.kind === 'tool') as any
    expect(done.permission).toMatchObject({ decision: 'approve', outsideSandbox: 'write next to the repo' })
  })

  it('an ordinary request is not an escalation, even if the model filled outside_sandbox with the sandbox off', () => {
    let st = emptyState()
    st = applyEvent(st, { type: 'tool.call', toolCallId: 't1', name: 'Bash', input: { command: 'ls', outside_sandbox: 'x' } } as any)
    st = applyEvent(st, { type: 'permission.request', requestId: 'r1', toolCallId: 't1', name: 'Bash', input: { command: 'ls' }, reason: 'exec', suggestedRule: 'Bash(ls)' } as any)
    const t = st.items.find((i) => i.kind === 'tool') as any
    expect(t.permission).not.toHaveProperty('outsideSandbox')
    expect(isEscalation(t)).toBe(false)
    // reopened history only has the input
    expect(outsideSandboxReason({ input: { outside_sandbox: '  ' } })).toBe('No reason given')
    expect(outsideSandboxReason({ input: {} })).toBeUndefined()
  })
})

describe('sandbox on by default (BL-091c)', () => {
  const broken = { mode: 'full' as const, reason: 'bubblewrap (bwrap) is not installed', fix: 'Install it: sudo apt install bubblewrap · sudo dnf install bubblewrap' }

  it('default vs your choice', () => {
    const d = res({ source: 'default', user: {} })
    expect(chosenMode(d)).toBe('workspace-write')
    expect(modeTag(d, 'workspace-write')).toBe('default')
    expect(modeTag(d, 'full')).toBeUndefined()
    const mine = res({ mode: 'read-only', user: { mode: 'read-only' } })
    expect(chosenMode(mine)).toBe('read-only')
    expect(modeTag(mine, 'read-only')).toBe('yours')
    expect(modeTag(mine, 'workspace-write')).toBeUndefined()
    expect(sandboxChip(d)!.title).toContain('the default')
    expect(sandboxChip(mine)!.title).not.toContain('the default')
  })

  it('says why the default left it off, with a copyable fix; your own "off" is not a warning', () => {
    const off = res({ mode: 'full', source: 'default', user: {}, default: broken, support: { available: false, reason: broken.reason } })
    expect(defaultOff(off)).toEqual({ reason: broken.reason, fix: broken.fix, command: 'sudo apt install bubblewrap' })
    expect(sandboxChip(off)).toMatchObject({ label: 'Sandbox off', tone: 'warn' })
    // the reason is dropped into a sentence, so its own full stop goes
    expect(defaultOff(res({ mode: 'full', source: 'default', user: {}, default: { mode: 'full', reason: 'it broke.' } }))!.reason).toBe('it broke')
    expect(sandboxChip(off)!.title).toContain('not installed')
    expect(modeTag(off, 'full')).toBe('default')
    const picked = res({ mode: 'full', source: 'settings', user: { mode: 'full' }, default: { mode: 'workspace-write' } })
    expect(defaultOff(picked)).toBeUndefined()
    expect(sandboxChip(picked)).toMatchObject({ label: 'No sandbox', tone: 'off' })
  })

  it('reset note', () => {
    expect(savedNote({ mode: null }, { mode: 'workspace-write' })).toBe('Back to the default: workspace write. Applies from the next message.')
    expect(savedNote({ mode: null }, { mode: 'full' })).toContain('stays off')
  })
})
