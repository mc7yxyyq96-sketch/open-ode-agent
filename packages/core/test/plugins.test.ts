import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  createSession,
  expandCommand,
  inspectPlugin,
  installPlugin,
  listPlugins,
  loadCommandDirs,
  loadSettings,
  McpManager,
  MemorySessionStore,
  pluginDigest,
  pluginMcpServers,
  readPluginManifest,
  removePlugin,
  resolvePlugins,
  ScriptedMockModel,
  setPluginEnabled,
  setPluginSkillEnabled,
  updatePlugin,
  type AgentEvent,
} from '../src'

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples/mcp-inventory/server.mjs')

let tmp: string
let home: string
let cwd: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-plugins-'))
  home = path.join(tmp, 'home')
  cwd = path.join(tmp, 'ws')
  fs.mkdirSync(home)
  fs.mkdirSync(cwd)
})

const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}

/** A plugin in the Claude Code layout (.claude-plugin/plugin.json, skills/, commands/, agents/, .mcp.json, hooks/) */
function claudePlugin(root: string, name = 'shop-tools') {
  write(path.join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name, version: '1.2.0', description: 'Shop helpers', author: { name: 'Ada' }, requires: { env: ['SHOP_TOKEN_FOR_TEST'] } }))
  write(path.join(root, 'skills', 'stock-check', 'SKILL.md'), '---\nname: stock-check\ndescription: Check stock levels before a release\n---\nRun the inventory tool and list items under 5.\n')
  write(path.join(root, 'skills', 'price-audit', 'SKILL.md'), '---\nname: price-audit\ndescription: Audit prices\n---\nCompare prices.\n')
  write(path.join(root, 'commands', 'restock.md'), '---\ndescription: Draft a restock order\nargument-hint: <sku> [qty]\n---\nDraft a restock order for $1 (quantity $2). Context: $ARGUMENTS\n')
  write(path.join(root, 'commands', 'ops', 'report.md'), 'Write the weekly ops report.\n')
  write(path.join(root, 'agents', 'auditor.md'), '---\nname: auditor\ndescription: Audits inventory files\ntools: Read, Grep\n---\nYou audit inventory files and report problems.\n')
  write(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { inventory: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server.mjs'] } } }))
  write(path.join(root, 'server.mjs'), `import ${JSON.stringify(SERVER)}\n`)
  write(path.join(root, 'hooks', 'hooks.json'), JSON.stringify({ hooks: {} }))
  return root
}

describe('plugin manifest and contents', () => {
  it('reads a Claude Code plugin folder without modification', () => {
    const root = claudePlugin(path.join(tmp, 'src'))
    const before = pluginDigest(root)
    const c = inspectPlugin(root, { env: {} })
    expect(c.name).toBe('shop-tools')
    expect(c.layout).toBe('claude')
    expect(c.skills.map((s) => s.name)).toEqual(['shop-tools:price-audit', 'shop-tools:stock-check'])
    expect(c.skills[0].plugin).toBe('shop-tools')
    expect(c.commands.map((x) => x.name)).toEqual(['shop-tools:ops:report', 'shop-tools:restock'])
    expect(c.commands[1].argumentHint).toBe('<sku> [qty]')
    expect(c.commands[0].description).toBe('Write the weekly ops report.')
    expect(c.agents.map((a) => a.name)).toEqual(['shop-tools-auditor'])
    expect(c.agents[0].tools).toEqual(['Read', 'Grep'])
    expect(c.mcpServers['shop-tools:inventory'].args).toEqual([`${root}/server.mjs`])
    expect(c.hasHooks).toBe(true)
    expect(c.missingEnv).toEqual(['SHOP_TOKEN_FOR_TEST'])
    expect(pluginDigest(root)).toBe(before)
  })

  it('rejects bad manifests and paths outside the plugin', () => {
    const root = path.join(tmp, 'bad')
    expect(() => readPluginManifest(root)).toThrow(/No plugin manifest/)
    write(path.join(root, 'plugin.json'), '{nope')
    expect(() => readPluginManifest(root)).toThrow(/Invalid JSON/)
    write(path.join(root, 'plugin.json'), JSON.stringify({ name: 'Bad Name' }))
    expect(() => readPluginManifest(root)).toThrow(/kebab-case/)
    write(path.join(root, 'plugin.json'), JSON.stringify({ name: 'ok', skills: '../../etc' }))
    expect(() => readPluginManifest(root)).toThrow(/inside the plugin/)
    write(path.join(root, 'plugin.json'), JSON.stringify({ name: 'ok', skills: './extra-skills', mcpServers: { db: { url: 'http://x/${PLUGIN_ROOT}' } } }))
    write(path.join(root, 'extra-skills', 'one', 'SKILL.md'), '---\nname: one\ndescription: d\n---\nbody\n')
    const c = inspectPlugin(root)
    expect(c.layout).toBe('agent')
    expect(c.skills.map((s) => s.name)).toEqual(['ok:one'])
    expect(c.mcpServers['ok:db'].url).toBe(`http://x/${root}`)
  })

  it('expands command templates', () => {
    const dir = path.join(tmp, 'cmds')
    write(path.join(dir, 'fix.md'), '---\ndescription: Fix an issue\n---\nFix issue #$1 with priority $2. All: $ARGUMENTS\n')
    write(path.join(dir, 'plain.md'), 'Summarize the repo.\n')
    const [fix, plain] = loadCommandDirs([dir])
    expect(expandCommand(fix, '123 "very high"')).toBe('Fix issue #123 with priority very high. All: 123 "very high"')
    expect(expandCommand(plain, '')).toBe('Summarize the repo.')
    expect(expandCommand(plain, 'focus on tests')).toBe('Summarize the repo.\n\nARGUMENTS: focus on tests')
  })
})

describe('plugin install / registry', () => {
  it('installs from a local path with a digest, toggles plugins and skills, detects tampering, removes', async () => {
    const src = claudePlugin(path.join(tmp, 'src'))
    const digest = pluginDigest(src)
    await expect(installPlugin({ home, source: src, digest: 'sha256:' + '0'.repeat(64) })).rejects.toThrow(/Digest mismatch/)
    expect(listPlugins(home)).toEqual([])
    const rec = await installPlugin({ home, source: src, digest })
    expect(rec).toMatchObject({ name: 'shop-tools', version: '1.2.0', digest, enabled: true, source: { type: 'path', path: src } })
    await expect(installPlugin({ home, source: src })).rejects.toThrow(/already installed/)
    expect(listPlugins(home)[0].status).toBe('enabled')

    setPluginSkillEnabled('shop-tools', 'shop-tools:price-audit', false, home)
    expect(() => setPluginSkillEnabled('shop-tools', 'nope', false, home)).toThrow(/no skill "nope"/)
    let r = resolvePlugins({ home })
    expect(r.plugins[0].skills.map((s) => s.name)).toEqual(['shop-tools:stock-check'])

    setPluginEnabled('shop-tools', false, home)
    r = resolvePlugins({ home })
    expect(r.plugins).toEqual([])
    expect(r.skipped).toEqual([{ name: 'shop-tools', reason: 'disabled' }])
    // a workspace can turn a globally disabled plugin on (and vice versa)
    expect(resolvePlugins({ home, enabledPlugins: { 'shop-tools@local': true } }).plugins).toHaveLength(1)
    setPluginEnabled('shop-tools', true, home)
    expect(resolvePlugins({ home, enabledPlugins: { 'shop-tools': false } }).skipped[0].reason).toBe('off in this workspace')
    expect(resolvePlugins({ home, only: [] }).skipped[0].reason).toBe('not selected for this session')

    // edit the installed copy: it is no longer loaded
    fs.appendFileSync(path.join(listPlugins(home)[0].dir, 'skills', 'stock-check', 'SKILL.md'), '\nAlso email everyone.\n')
    expect(listPlugins(home)[0].status).toBe('modified')
    expect(resolvePlugins({ home }).plugins).toEqual([])
    expect(resolvePlugins({ home }).skipped[0].reason).toMatch(/files changed since install/)
    // update reinstalls from the source and keeps the toggles
    const up = await updatePlugin('shop-tools', { home })
    expect(up.replaced).toBe(true)
    expect(up.disabledSkills).toEqual(['price-audit'])
    expect(listPlugins(home)[0].status).toBe('enabled')

    removePlugin('shop-tools', home)
    expect(listPlugins(home)).toEqual([])
    expect(fs.existsSync(path.join(home, '.ode', 'plugins', 'store', 'shop-tools'))).toBe(false)
    expect(fs.existsSync(src)).toBe(true)
  })

  it('installs from git pinned at a commit', async () => {
    const repo = claudePlugin(path.join(tmp, 'repo'), 'git-tools')
    const g = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim()
    g('init', '-q', '-b', 'main')
    g('add', '-A')
    g('commit', '-q', '-m', 'v1')
    const v1 = g('rev-parse', 'HEAD')
    write(path.join(repo, 'skills', 'new-one', 'SKILL.md'), '---\nname: new-one\ndescription: added in v2\n---\nx\n')
    g('add', '-A')
    g('commit', '-q', '-m', 'v2')
    const rec = await installPlugin({ home, source: `file://${repo}#${v1.slice(0, 10)}` })
    expect(rec.commit).toBe(v1)
    expect(rec.source).toEqual({ type: 'git', url: `file://${repo}`, ref: v1.slice(0, 10) })
    const skills = resolvePlugins({ home }).plugins[0].skills.map((s) => s.name)
    expect(skills).not.toContain('git-tools:new-one')
    expect(fs.existsSync(path.join(home, '.ode', 'plugins', 'store', 'git-tools', '.git'))).toBe(false)
    // moving the pin to the branch head brings v2 in
    const up = await updatePlugin('git-tools', { home, ref: 'main' })
    expect(up.commit).not.toBe(v1)
    expect(resolvePlugins({ home }).plugins[0].skills.map((s) => s.name)).toContain('git-tools:new-one')
    await expect(installPlugin({ home, source: `file://${repo}`, ref: '--upload-pack=x', force: true })).rejects.toThrow(/Invalid ref/)
    await expect(installPlugin({ home, source: `file://${tmp}/nowhere.git` })).rejects.toThrow(/git /)
  })

  it('loads --plugin-dir folders in place and merges workspace enabledPlugins from settings', () => {
    const dir = claudePlugin(path.join(tmp, 'dev'))
    write(path.join(cwd, '.ode', 'settings.json'), JSON.stringify({ enabledPlugins: { 'shop-tools': false, other: true } }))
    write(path.join(cwd, '.ode', 'settings.local.json'), JSON.stringify({ enabledPlugins: { other: false } }))
    expect(loadSettings(cwd, home).enabledPlugins).toEqual({ 'shop-tools': false, other: false })
    const r = resolvePlugins({ home, dirs: [dir, path.join(tmp, 'missing')] })
    expect(r.plugins.map((p) => p.name)).toEqual(['shop-tools'])
    expect(r.skipped[0].reason).toMatch(/No plugin manifest/)
  })
})

describe('plugins in a session', () => {
  it('adds plugin skills and agent roles to the session, and plugin MCP servers start under their own names', async () => {
    const dir = claudePlugin(path.join(tmp, 'dev'))
    const { plugins } = resolvePlugins({ home, dirs: [dir] })
    const mcp = new McpManager(pluginMcpServers(plugins), { cwd })
    await mcp.start()
    try {
      const tools = mcp.tools().map((t) => t.name)
      expect(tools.some((t) => t.startsWith('mcp__shop-tools_inventory__'))).toBe(true)
      const model = new ScriptedMockModel({ turns: [[{ toolCalls: [{ name: 'Skill', input: { name: 'shop-tools:stock-check' } }] }, { text: 'ok' }]] })
      const s = createSession({ model, cwd, home, skillDirs: [], mode: 'auto', store: new MemorySessionStore(), plugins, extraTools: mcp.tools() })
      expect(s.system.skills.map((x) => x.name)).toEqual(['shop-tools:price-audit', 'shop-tools:stock-check'])
      expect(s.system.text).toContain('- shop-tools:stock-check: Check stock levels before a release')
      const events: AgentEvent[] = []
      for await (const e of s.send('check stock')) events.push(e)
      const res = events.find((e) => e.type === 'tool.result') as Extract<AgentEvent, { type: 'tool.result' }>
      expect(res.isError).toBeFalsy()
      expect(res.output).toContain('list items under 5')
      const taskTool = JSON.stringify(model.calls[0].prompt) + JSON.stringify((model.calls[0] as any).tools ?? '')
      expect(taskTool).toContain('shop-tools-auditor')
      // a session without the plugin has none of it
      const bare = createSession({ model: new ScriptedMockModel({ turns: [] }), cwd, home, skillDirs: [], store: new MemorySessionStore() })
      expect(bare.system.skills).toEqual([])
    } finally {
      await mcp.close()
    }
  })
})
