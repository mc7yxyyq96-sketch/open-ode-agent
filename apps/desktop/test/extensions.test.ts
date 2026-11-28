import { describe, expect, it } from 'vitest'
import type { McpResponse, PluginSummary, PluginsResponse, RoleSummary, SkillSummary } from '@ode/server'
import { attentionItems, buildCatalog, cliHints, countByCategory, displayName, filterCatalog, monogram, opProgress, opSteps, opSummary, parseSourceInput, pluginState, previewFacts, previewNotice, shortSource, skillDiff, skillOrigin, tintOf, toggleNote, withSkillToggled } from '../src/renderer/src/lib/extensions'

const plugin = (over: Partial<PluginSummary> = {}): PluginSummary => ({
  name: 'shop-tools',
  version: '1.4.0',
  description: 'Stock and pricing helpers',
  source: '/home/u/src/shop-tools',
  installedAt: '2026-10-29T10:00:00Z',
  enabled: true,
  status: 'enabled',
  disabledSkills: [],
  skills: ['shop-tools:pricing', 'shop-tools:restock'],
  commands: ['shop-tools:restock'],
  agents: ['shop-tools-auditor'],
  mcpServers: ['shop-tools:catalog'],
  hasHooks: false,
  hooks: 'none',
  hookCommands: [],
  digest: 'sha256:abc',
  missingEnv: [],
  keywords: ['commerce'],
  examples: ['Which products drop below their reorder point?'],
  skillInfo: [
    { name: 'pricing', description: 'Suggest prices', enabled: true },
    { name: 'restock', description: 'Plan restocking', enabled: true },
  ],
  commandInfo: [{ name: 'shop-tools:restock', description: 'Reorder report' }],
  agentInfo: [{ name: 'shop-tools-auditor', description: 'Audits stock', tools: ['Read', 'Grep'] }],
  errors: [],
  ...over,
})

const skills: SkillSummary[] = [
  { name: 'stock-report', description: 'Low-stock report', path: '/w/proj/.ode/skills/stock-report/SKILL.md', root: '/w/proj/.ode/skills' },
  { name: 'shop-tools:pricing', description: 'Suggest prices', path: '/p/skills/pricing/SKILL.md', plugin: 'shop-tools' },
  { name: 'mine', description: 'User skill', path: '/home/u/.ode/skills/mine/SKILL.md', root: '/home/u/.ode/skills' },
]
const mcp: McpResponse = {
  cwd: '/w/proj',
  configFiles: [],
  servers: [
    { name: 'shop-tools:catalog', target: 'node catalog.mjs', status: 'connected', server: { name: 'catalog', version: '1.0.0' }, tools: [{ name: 'mcp__catalog__find', tool: 'find', description: 'Find', readOnly: true } as any] },
    { name: 'inventory', target: 'node inv.mjs', status: 'failed', error: 'spawn ENOENT\nmore', tools: [] },
  ],
}
const roles: RoleSummary[] = [
  { name: 'explore', description: 'Fast read-only search', source: 'builtin', tools: ['Read', 'Grep', 'Glob'] },
  { name: 'shop-tools-auditor', description: 'Audits stock', source: 'plugin', plugin: 'shop-tools', tools: ['Read'], model: 'deepseek-chat' },
]

describe('BL-081 extensions catalog', () => {
  it('names, monograms and tints', () => {
    expect(displayName('shop-tools')).toBe('Shop Tools')
    expect(displayName('docs_kit')).toBe('Docs Kit')
    expect(displayName('shop-tools:pricing')).toBe('Pricing')
    expect(monogram('shop-tools')).toBe('ST')
    expect(monogram('explore')).toBe('EX')
    expect(tintOf('shop-tools')).toBe(tintOf('shop-tools'))
    for (const n of ['a', 'bb', 'shop-tools', 'docs-kit', 'z']) expect(tintOf(n)).toBeGreaterThanOrEqual(1), expect(tintOf(n)).toBeLessThanOrEqual(6)
  })

  it('plugin state covers broken, off, off-here, needs setup and on', () => {
    expect(pluginState(plugin({ status: 'modified' }))).toMatchObject({ tone: 'err', label: 'Modified' })
    expect(pluginState(plugin({ status: 'missing', problem: 'gone' }))).toEqual({ tone: 'err', label: 'Missing', note: 'gone' })
    expect(pluginState(plugin({ status: 'invalid' })).tone).toBe('err')
    expect(pluginState(plugin({ enabled: false, status: 'disabled' }))).toEqual({ tone: 'off', label: 'Off' })
    expect(pluginState(plugin(), { loaded: [], skipped: [{ name: 'shop-tools', reason: 'not in enabledPlugins' }] })).toEqual({ tone: 'off', label: 'Off here', note: 'not in enabledPlugins' })
    const setup = pluginState(plugin({ missingEnv: ['SHOP_API_TOKEN'] }), { loaded: ['shop-tools'] })
    expect(setup).toMatchObject({ tone: 'warn', label: 'Needs setup' })
    expect(setup.note).toContain('SHOP_API_TOKEN')
    expect(pluginState(plugin(), { loaded: ['shop-tools'] })).toEqual({ tone: 'ok', label: 'On' })
  })

  it('skill origin: plugin, project, user, other', () => {
    expect(skillOrigin(skills[0]!, '/w/proj', '/home/u')).toBe('Project')
    expect(skillOrigin(skills[1]!, '/w/proj', '/home/u')).toBe('Plugin · shop-tools')
    expect(skillOrigin(skills[2]!, '/w/proj', '/home/u')).toBe('User')
    expect(skillOrigin({ name: 'x', description: '', path: '/opt/x/SKILL.md' }, '/w/proj', '/home/u')).toBe('Other')
  })

  const res: PluginsResponse = { installed: [plugin({ missingEnv: ['SHOP_API_TOKEN'] })], loaded: ['shop-tools'] }
  const items = buildCatalog({ plugins: res, skills, mcp, roles, cwd: '/w/proj', home: '/home/u', used: new Set(['stock-report']) })

  it('builds one ordered catalog with facts and statuses', () => {
    expect(items.map((i) => i.id)).toEqual(['plugin:shop-tools', 'skill:stock-report', 'skill:shop-tools:pricing', 'skill:mine', 'mcp:shop-tools:catalog', 'mcp:inventory', 'agent:explore', 'agent:shop-tools-auditor'])
    const p = items[0]!
    expect(p).toMatchObject({ title: 'Shop Tools', origin: 'v1.4.0', tone: 'warn', status: 'Needs setup', keywords: ['commerce'] })
    expect(p.facts).toEqual(['2 skills', '1 command', '1 agent', '1 MCP server'])
    expect(items[1]).toMatchObject({ status: 'Loaded', origin: 'Project' })
    expect(items[2]).toMatchObject({ title: 'pricing', plugin: 'shop-tools', status: 'Ready' })
    expect(items[4]).toMatchObject({ title: 'catalog', plugin: 'shop-tools', tone: 'ok', status: 'Connected', facts: ['1 tool'], description: 'catalog v1.0.0 · stdio' })
    expect(items[5]).toMatchObject({ tone: 'err', status: 'Failed', description: 'spawn ENOENT', origin: 'Workspace' })
    expect(items[6]).toMatchObject({ origin: 'Built-in', status: '', facts: ['3 tools'] })
    expect(items[7]).toMatchObject({ title: 'auditor', origin: 'Plugin · shop-tools', status: 'deepseek-chat' })
    expect(buildCatalog({})).toEqual([])
  })

  it('counts, attention and filtering', () => {
    expect(countByCategory(items)).toEqual({ all: 8, plugins: 1, skills: 3, mcp: 2, agents: 2 })
    expect(attentionItems(items).map((i) => i.id)).toEqual(['plugin:shop-tools', 'mcp:inventory'])
    expect(filterCatalog(items, 'skills', '').map((i) => i.name)).toEqual(['stock-report', 'shop-tools:pricing', 'mine'])
    // name prefix ranks above description matches; every term must match
    expect(filterCatalog(items, 'all', 'stock').map((i) => i.id)).toEqual(['skill:stock-report', 'plugin:shop-tools', 'agent:shop-tools-auditor'])
    expect(filterCatalog(items, 'all', 'stock audits').map((i) => i.id)).toEqual(['agent:shop-tools-auditor'])
    // keywords and MCP tool names are searchable
    expect(filterCatalog(items, 'all', 'COMMERCE').map((i) => i.id)).toEqual(['plugin:shop-tools'])
    expect(filterCatalog(items, 'mcp', 'find').map((i) => i.id)).toEqual(['mcp:shop-tools:catalog'])
    expect(filterCatalog(items, 'agents', 'nothing-like-this')).toEqual([])
  })

  it('optimistic skill toggle, notes and hints', () => {
    const off = withSkillToggled(plugin(), 'pricing', false)
    expect(off.disabledSkills).toEqual(['pricing'])
    expect(off.skills).toEqual(['shop-tools:restock'])
    expect(off.skillInfo.find((s) => s.name === 'pricing')?.enabled).toBe(false)
    const on = withSkillToggled(off, 'pricing', true)
    expect(on.disabledSkills).toEqual([])
    expect(on.skills).toEqual(['shop-tools:pricing', 'shop-tools:restock'])
    expect(toggleNote(plugin(), false)).toContain('MCP servers change after the app restarts')
    expect(toggleNote(plugin(), true, 'pricing')).toBe('shop-tools:pricing turned on. New turns pick it up.')
    expect(cliHints(plugin())).toEqual(['agent plugin verify', 'agent plugin update shop-tools'])
    expect(shortSource('/home/u/src/x', '/home/u')).toBe('~/src/x')
    expect(shortSource('https://github.com/a/b.git#v1')).toBe('github.com/a/b.git#v1')
  })
})

describe('BL-080b add / update / remove helpers', () => {
  it('classifies the source field like the server does', () => {
    expect(parseSourceInput('')).toMatchObject({ kind: 'empty' })
    expect(parseSourceInput(' https://github.com/acme/shop.git#v1.4.0 ')).toEqual({ kind: 'git', source: 'https://github.com/acme/shop.git', ref: 'v1.4.0', label: 'Git · v1.4.0' })
    expect(parseSourceInput('git@github.com:acme/shop.git')).toMatchObject({ kind: 'git', label: 'Git · default branch' })
    expect(parseSourceInput('file:///tmp/shop#main', 'dev')).toMatchObject({ kind: 'git', source: 'file:///tmp/shop', ref: 'dev' })
    expect(parseSourceInput('https://x.test/p.git#0123456789abcdef0123')).toMatchObject({ label: 'Git · 0123456789ab' })
    expect(parseSourceInput('https://x.test/p.git#--upload-pack=x')).toMatchObject({ kind: 'invalid' })
    expect(parseSourceInput('https://x.test/p.git', 'a b').error).toMatch(/not a valid/)
    expect(parseSourceInput('/srv/plugins/docs')).toMatchObject({ kind: 'path', source: '/srv/plugins/docs', label: 'Folder' })
    expect(parseSourceInput('~/plugins/docs')).toMatchObject({ kind: 'path' })
    expect(parseSourceInput('plugins/docs')).toMatchObject({ kind: 'invalid', error: expect.stringMatching(/absolute/) })
  })

  it('turns an op into stepper rows and a progress fraction', () => {
    const at = '2026-10-29T00:00:00Z'
    const plan = ['fetch', 'checkout', 'read', 'copy', 'verify', 'save'] as const
    const step = (s: (typeof plan)[number], message = '') => ({ step: s, label: s, message, at })
    const base = { plan: [...plan], steps: [] as ReturnType<typeof step>[], status: 'running' as const }
    expect(opSteps(base).map((r) => r.state)).toEqual(['active', 'pending', 'pending', 'pending', 'pending', 'pending'])
    expect(opSteps(base)[0]!.label).toBe('Fetch source')
    const mid = { ...base, steps: [step('fetch'), step('checkout', 'main @ abc1234')] }
    expect(opSteps(mid).map((r) => r.state)).toEqual(['done', 'active', 'pending', 'pending', 'pending', 'pending'])
    expect(opSteps(mid)[1]!.message).toBe('main @ abc1234')
    expect(opProgress(mid)).toBeCloseTo(1.5 / 6)
    const failed = { ...mid, status: 'failed' as const }
    expect(opSteps(failed).map((r) => r.state)).toEqual(['done', 'failed', 'pending', 'pending', 'pending', 'pending'])
    const done = { ...base, status: 'done' as const, steps: plan.map((p) => step(p)) }
    expect(opSteps(done).every((r) => r.state === 'done')).toBe(true)
    expect(opProgress(done)).toBe(1)
  })

  it('summarises previews and finished ops', () => {
    const pv = { name: 'shop-tools', version: '1.4.0', files: 7, skills: [{ name: 'a', description: '' }, { name: 'b', description: '' }], commands: [{ name: 'shop-tools:restock', description: '' }], agents: [], mcpServers: [], hookCommands: [{ event: 'Stop', command: 'x' }] }
    expect(previewFacts(pv)).toEqual(['2 skills', '1 command', '1 hook', '7 files'])
    expect(previewNotice(pv)).toBeUndefined()
    expect(previewNotice({ ...pv, installed: { version: '1.4.0', source: '/x', digest: 'd', sameDigest: true } })).toMatchObject({ tone: 'ok', needsForce: true })
    expect(previewNotice({ ...pv, installed: { version: '1.3.0', source: '/x', digest: 'd', sameDigest: false } })?.text).toMatch(/\(v1\.3\.0\)\. Installing replaces it with v1\.4\.0/)
    const pl = { ...plugin(), version: '1.5.0', commit: 'b' }
    expect(opSummary({ kind: 'install', status: 'done', plugin: pl, replaced: false })).toBe('shop-tools v1.5.0 installed. New turns can use it.')
    expect(opSummary({ kind: 'update', status: 'done', plugin: pl, previous: { version: '1.4.0', commit: 'a' } })).toBe('shop-tools updated from v1.4.0 to v1.5.0.')
    expect(opSummary({ kind: 'update', status: 'done', plugin: pl, previous: { version: '1.5.0', commit: 'b' } })).toBe('shop-tools is up to date.')
    expect(opSummary({ kind: 'install', status: 'failed', error: 'Digest mismatch' })).toBe('Digest mismatch')
    expect(opSummary({ kind: 'update', status: 'running' })).toBe('Updating…')
    expect(skillDiff(['p:a', 'p:b'], ['p:b', 'p:c'])).toEqual({ added: ['p:c'], removed: ['p:a'] })
  })
})
