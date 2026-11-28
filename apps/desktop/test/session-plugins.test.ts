import { describe, expect, it } from 'vitest'
import type { PluginSummary } from '@ode/server'
import { defaultPick, DEFAULT_KEY, newSessionPlugins, normalizePick, pickChip, pickNotice, pickRows, pluginFacts, reasonLabel, samePick, saveDefaultPick, togglePick } from '../src/renderer/src/lib/session-plugins'

const plug = (name: string, o: Partial<PluginSummary> = {}): PluginSummary => ({
  name,
  version: '1.0.0',
  description: `${name} plugin`,
  source: `/src/${name}`,
  installedAt: '2026-10-29T00:00:00Z',
  enabled: true,
  status: 'enabled',
  disabledSkills: [],
  skills: [],
  commands: [],
  agents: [],
  mcpServers: [],
  hasHooks: false,
  missingEnv: [],
  keywords: [],
  ...o,
})

const res = {
  installed: [plug('shop-tools', { skills: ['a', 'b'], commands: ['c'], agents: ['x'] }), plug('legacy-lint', { enabled: false, status: 'disabled' }), plug('docs-kit', { skills: ['d'] })],
  loaded: ['docs-kit', 'shop-tools'],
  skipped: [{ name: 'legacy-lint', reason: 'disabled' }],
}

const mem = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }
}

describe('session plugin picker (BL-080d)', () => {
  it('facts and reasons read well', () => {
    expect(pluginFacts(res.installed[0]!)).toBe('2 skills · 1 command · 1 agent')
    expect(pluginFacts(plug('empty'))).toBe('Nothing to load')
    expect(reasonLabel('disabled')).toBe('Off in Extensions')
    expect(reasonLabel('off in this workspace')).toBe('Off in this workspace')
  })

  it('rows: available first by name, unavailable never on', () => {
    const rows = pickRows(res, null)
    expect(rows.map((r) => [r.name, r.on, r.available])).toEqual([
      ['docs-kit', true, true],
      ['shop-tools', true, true],
      ['legacy-lint', false, false],
    ])
    expect(rows[2]!.reason).toBe('Off in Extensions')
    expect(pickRows(res, ['shop-tools', 'legacy-lint']).map((r) => r.on)).toEqual([false, true, false])
  })

  it('toggle narrows, and picking everything goes back to null', () => {
    const rows = pickRows(res, null)
    const one = togglePick(rows, null, 'docs-kit')
    expect(one).toEqual(['shop-tools'])
    expect(togglePick(pickRows(res, one), one, 'shop-tools')).toEqual([])
    expect(togglePick(pickRows(res, one), one, 'docs-kit')).toBeNull()
    // unavailable plugins can't be toggled
    expect(togglePick(rows, one, 'legacy-lint')).toBe(one)
    expect(normalizePick(rows, ['legacy-lint', 'docs-kit'])).toEqual(['docs-kit'])
  })

  it('samePick treats undefined as null and ignores order', () => {
    expect(samePick(undefined, null)).toBe(true)
    expect(samePick(['a', 'b'], ['b', 'a'])).toBe(true)
    expect(samePick([], null)).toBe(false)
    expect(samePick(['a'], ['a', 'b'])).toBe(false)
  })

  it('chip labels', () => {
    expect(pickChip([], null)).toBeNull()
    expect(pickChip(pickRows(res, null), null)).toMatchObject({ label: '2 plugins', short: '2', narrowed: false })
    expect(pickChip(pickRows(res, ['shop-tools']), ['shop-tools'])).toMatchObject({ label: '1 of 2 plugins', short: '1/2', narrowed: true })
    expect(pickChip(pickRows(res, []), [])).toMatchObject({ label: 'No plugins', narrowed: true })
    const off = { installed: [plug('legacy-lint', { status: 'disabled', enabled: false })], loaded: [], skipped: [{ name: 'legacy-lint', reason: 'disabled' }] }
    expect(pickChip(pickRows(off, null), null)?.label).toBe('Plugins off')
  })

  it('notice says what changed', () => {
    const rows = pickRows(res, null)
    expect(pickNotice(rows, null, ['shop-tools'])).toBe('Plugins removed docs-kit — applies from the next message')
    expect(pickNotice(rows, [], null)).toBe('Plugins added docs-kit, shop-tools — applies from the next message')
    expect(pickNotice(rows, null, null)).toBe('')
  })

  it('default pick per folder in storage, minus plugins removed since', () => {
    const s = mem()
    expect(defaultPick(s, '/p')).toBeUndefined()
    saveDefaultPick(s, '/p', ['shop-tools', 'gone'])
    saveDefaultPick(s, '/q', [])
    expect(defaultPick(s, '/p')).toEqual(['shop-tools', 'gone'])
    expect(defaultPick(s, '/q')).toEqual([])
    expect(newSessionPlugins(defaultPick(s, '/p'), ['shop-tools', 'docs-kit'])).toEqual(['shop-tools'])
    expect(newSessionPlugins(undefined, ['shop-tools'])).toBeUndefined()
    saveDefaultPick(s, '/p', null)
    expect(defaultPick(s, '/p')).toBeUndefined()
    s.setItem(DEFAULT_KEY, 'not json')
    expect(defaultPick(s, '/q')).toBeUndefined()
  })
})
