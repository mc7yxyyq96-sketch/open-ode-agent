import type { PluginSummary } from '@ode/server'
import { describe, expect, it } from 'vitest'
import { cliHints, pluginState } from '../src/renderer/src/lib/extensions'
import { hookRows, hooksView, installTrustLabel, trustNote, trustPrompt } from '../src/renderer/src/lib/plugin-hooks'

const cmds: PluginSummary['hookCommands'] = [
  { event: 'PreToolUse', matcher: 'Bash', command: 'node guard.cjs', supported: true },
  { event: 'PostToolUse', matcher: 'Edit|Write', command: 'node format.cjs', supported: true },
  { event: 'Notification', command: 'notify-send hi', supported: false },
]
const pl = (over: Partial<PluginSummary> = {}) =>
  ({ name: 'repo-guard', source: '/s', enabled: true, status: 'enabled', missingEnv: [], hooks: 'untrusted', hookCommands: cmds, digest: 'sha256:1', ...over }) as PluginSummary

describe('plugin hook trust view (BL-080c)', () => {
  it('has nothing to show without hooks', () => {
    expect(hooksView(pl({ hooks: 'none', hookCommands: [] }))).toBeUndefined()
    expect(installTrustLabel([])).toBeUndefined()
  })
  it('offers trust when untrusted or changed, and untrust when trusted', () => {
    expect(hooksView(pl())).toMatchObject({ tone: 'off', label: 'Not trusted', action: 'trust' })
    expect(hooksView(pl({ hooks: 'changed' }))).toMatchObject({ tone: 'warn', label: 'Paused', action: 'trust' })
    expect(hooksView(pl({ hooks: 'trusted' }))).toMatchObject({ tone: 'ok', label: 'Trusted', action: 'untrust', actionLabel: 'Stop running hooks' })
    expect(hooksView(pl({ hooks: 'trusted' }))!.text).toMatch(/^Its 3 hooks run/)
  })
  it('does not offer trust for a broken install', () => {
    expect(hooksView(pl({ status: 'modified' }))?.action).toBeUndefined()
  })
  it('lists every command and flags events this app does not run', () => {
    const rows = hookRows(cmds)
    expect(rows.map((r) => [r.event, r.matcher, r.runs])).toEqual([
      ['PreToolUse', 'Bash', true],
      ['PostToolUse', 'Edit|Write', true],
      ['Notification', 'any tool', false],
    ])
    expect(rows[2].note).toBe('not run by this app')
  })
  it('asks with a count of commands that would actually run', () => {
    const p = trustPrompt(pl())
    expect(p.title).toBe("Run repo-guard's hooks?")
    expect(p.body).toMatch(/^These 2 commands run/)
    expect(trustPrompt(pl({ hookCommands: [cmds[0]] })).body).toMatch(/^This command runs/)
    expect(trustNote('repo-guard', true)).toMatch(/trusted/)
    expect(trustNote('repo-guard', false)).toMatch(/no longer run/)
    expect(installTrustLabel(cmds)).toMatch(/its 3 hooks/)
  })
  it('surfaces paused hooks as a plugin warning and adds the CLI trust hint', () => {
    expect(pluginState(pl({ hooks: 'changed' }))).toMatchObject({ tone: 'warn', label: 'Hooks paused' })
    expect(pluginState(pl({ hooks: 'trusted' }))).toMatchObject({ tone: 'ok' })
    expect(cliHints(pl())).toContain('agent plugin trust repo-guard')
    expect(cliHints(pl({ hooks: 'trusted' }))).toContain('agent plugin untrust repo-guard')
    expect(cliHints(pl({ hooks: 'none' }))).toHaveLength(2)
  })
})
