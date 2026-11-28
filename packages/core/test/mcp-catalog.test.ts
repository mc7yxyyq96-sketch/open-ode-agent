import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  MCP_PRESETS,
  MCP_PRESET_CATEGORIES,
  checkMcpServer,
  hasMcpSecret,
  isPresetEntry,
  mcpPreset,
  mcpSecretEnv,
  presetConfig,
  presetEntry,
  presetSecrets,
  presetState,
  setPresetEnabled,
} from '../src'

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples/mcp-inventory/server.mjs')
const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-catalog-'))

describe('BL-383 MCP catalog presets', () => {
  it('every preset is pinned, unique, categorised and says what it can touch', () => {
    expect(MCP_PRESETS.length).toBeGreaterThanOrEqual(11)
    expect(new Set(MCP_PRESETS.map((p) => p.id)).size).toBe(MCP_PRESETS.length)
    expect(new Set(MCP_PRESETS.map((p) => p.server)).size).toBe(MCP_PRESETS.length)
    for (const p of MCP_PRESETS) {
      expect(p.version, p.id).toMatch(/^\d+\.\d+\.\d+$/)
      expect(p.homepage, p.id).toMatch(/^https:\/\/github\.com\//)
      expect(MCP_PRESET_CATEGORIES, p.id).toContain(p.category)
      expect(['npx', 'uvx', 'http'], p.id).toContain(p.runner)
      expect(p.access.length, p.id).toBeGreaterThan(5)
      expect(p.description.length, p.id).toBeLessThan(260)
      const cfg = JSON.stringify(presetConfig(p, {}, '/h'))
      // settings never hold a secret value — only ${ENV} placeholders when a key is required
      expect(cfg, p.id).not.toMatch(/ghp_[A-Za-z0-9]|xoxb-|BSA[A-Za-z0-9]{8,}/)
      const need = presetSecrets(p)
      if (need.length) {
        for (const s of need) {
          expect(s.env, p.id).toMatch(/^[A-Z][A-Z0-9_]+$/)
          expect(s.vaultId, p.id).toMatch(/^cx_/)
          expect(cfg, p.id).toContain(`\${${s.env}}`)
        }
      } else {
        expect(cfg, p.id).not.toMatch(/KEY|TOKEN|SECRET/)
      }
      if (p.runner === 'http') {
        expect(p.url, p.id).toMatch(/^https:\/\//)
        expect(presetConfig(p).type).toBe('http')
      }
    }
    // the Playwright preset (bots' browser, BL-263) keeps its id and shape
    expect(presetConfig(mcpPreset('playwright')!).args?.[1]).toMatch(/^@playwright\/mcp@/)
  })

  it('starts uvx presets with pkg==version and gives data files a path under ~/.ode/mcp', () => {
    const time = mcpPreset('time')!
    expect(presetConfig(time)).toEqual({ command: 'uvx', args: [`mcp-server-time==${time.version}`] })
    const mem = mcpPreset('memory')!
    expect(presetConfig(mem, {}, '/home/u')).toEqual({
      command: 'npx',
      args: ['-y', `@modelcontextprotocol/server-memory@${mem.version}`],
      env: { MEMORY_FILE_PATH: path.join('/home/u', '.ode', 'mcp', 'memory.jsonl') },
    })
    expect(isPresetEntry(time, { command: 'uvx', args: ['mcp-server-time==1.0.0'] })).toBe(true)
    expect(isPresetEntry(time, { command: 'npx', args: ['mcp-server-time'] })).toBe(false)
    expect(isPresetEntry(time, { command: 'uvx', args: ['other'] })).toBe(false)
  })

  it('adds and removes a uvx preset like the npx one; a hand-edited entry is what a check starts', () => {
    const home = tmpHome()
    expect(setPresetEnabled(home, 'git', true)).toMatchObject({ enabled: true, custom: false })
    const saved = JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))
    expect(saved.mcpServers.git).toEqual({ command: 'uvx', args: [`mcp-server-git==${mcpPreset('git')!.version}`] })
    expect(setPresetEnabled(home, 'memory', true)).toMatchObject({ enabled: true })
    const mem = JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8')).mcpServers.memory
    expect(mem.env.MEMORY_FILE_PATH).toBe(path.join(home, '.ode', 'mcp', 'memory.jsonl'))
    expect(setPresetEnabled(home, 'git', false).enabled).toBe(false)
    // not added: the check starts the preset's own entry
    expect(presetEntry(mcpPreset('git')!, home)).toEqual({ command: 'uvx', args: [`mcp-server-git==${mcpPreset('git')!.version}`] })
    // hand-edited and switched off: the check still starts the user's entry (switched on just for the test)
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ mcpServers: { git: { command: 'node', args: ['mine.js'], disabled: true } } }))
    expect(presetState(mcpPreset('git')!, home)).toMatchObject({ enabled: false, custom: true })
    expect(presetEntry(mcpPreset('git')!, home)).toEqual({ command: 'node', args: ['mine.js'], disabled: false })
  })

  it('checkMcpServer starts one server, lists its tools and stops it; failures come back, never throw', async () => {
    const ok = await checkMcpServer('inv', { command: process.execPath, args: [SERVER] }, { cwd: os.tmpdir(), timeoutMs: 10_000 })
    expect(ok).toMatchObject({ ok: true, server: { name: 'inventory' } })
    expect(ok.tools.map((t) => t.tool)).toEqual(['list_products', 'get_stock'])
    expect(ok.ms).toBeGreaterThanOrEqual(0)
    const bad = await checkMcpServer('b', { command: process.execPath, args: ['-e', 'console.error("boom: no uv"); process.exit(1)'] }, { cwd: os.tmpdir(), timeoutMs: 10_000 })
    expect(bad.ok).toBe(false)
    expect(bad.error).toContain('boom')
    expect(bad.tools).toEqual([])
    // a disabled entry is still tested (the user asked for it)
    expect((await checkMcpServer('inv', { command: process.execPath, args: [SERVER], disabled: true }, { cwd: os.tmpdir(), timeoutMs: 10_000 })).ok).toBe(true)
  })
})

describe('BL-383b keyed + remote HTTP catalog presets', () => {
  it('GitHub is remote HTTP with ${GITHUB_TOKEN}; Brave Search is stdio with ${BRAVE_API_KEY}; neither writes a value', () => {
    const gh = mcpPreset('github')!
    expect(gh).toMatchObject({ runner: 'http', secret: { env: 'GITHUB_TOKEN', vaultId: 'cx_github' } })
    expect(presetConfig(gh)).toEqual({
      type: 'http',
      url: 'https://api.githubcopilot.com/mcp/',
      headers: { Authorization: 'Bearer ${GITHUB_TOKEN}' },
    })
    expect(isPresetEntry(gh, { type: 'http', url: 'https://api.githubcopilot.com/mcp/' })).toBe(true)
    expect(isPresetEntry(gh, { type: 'http', url: 'https://example.com/mcp/' })).toBe(false)

    const brave = mcpPreset('brave-search')!
    expect(brave.secret?.vaultId).toBe('cx_web')
    expect(presetConfig(brave)).toEqual({
      command: 'npx',
      args: ['-y', `@modelcontextprotocol/server-brave-search@${brave.version}`],
      env: { BRAVE_API_KEY: '${BRAVE_API_KEY}' },
    })
    const home = tmpHome()
    expect(setPresetEnabled(home, 'github', true).enabled).toBe(true)
    expect(setPresetEnabled(home, 'brave-search', true).enabled).toBe(true)
    const saved = JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))
    expect(JSON.stringify(saved)).not.toMatch(/ghp_|BSA[A-Z0-9]/)
    expect(saved.mcpServers.github.headers.Authorization).toBe('Bearer ${GITHUB_TOKEN}')
    expect(saved.mcpServers['brave-search'].env.BRAVE_API_KEY).toBe('${BRAVE_API_KEY}')
  })

  it('hasMcpSecret / mcpSecretEnv read vault or alt env names, never invent values', () => {
    const gh = mcpPreset('github')!
    expect(hasMcpSecret(gh, undefined, {})).toBe(false)
    expect(hasMcpSecret(gh, undefined, { GITHUB_TOKEN: 't' })).toBe(true)
    expect(hasMcpSecret(gh, undefined, { GH_TOKEN: 't' })).toBe(true)
    expect(hasMcpSecret(gh, (id) => (id === 'cx_github' ? 'vault' : undefined), {})).toBe(true)
    expect(hasMcpSecret(mcpPreset('time')!, undefined, {})).toBe(true)

    // alt env wins into the canonical name; process env already set → nothing copied
    expect(mcpSecretEnv(undefined, { BRAVE_SEARCH_API_KEY: 'from-alt' })).toEqual({ BRAVE_API_KEY: 'from-alt' })
    expect(mcpSecretEnv((id) => (id === 'cx_github' ? 'vault-tok' : undefined), {})).toEqual({ GITHUB_TOKEN: 'vault-tok' })
    expect(mcpSecretEnv((id) => (id === 'cx_github' ? 'vault-tok' : undefined), { GITHUB_TOKEN: 'env-wins' })).toEqual({})
    // values are never serialised into a preset config
    expect(JSON.stringify(presetConfig(gh))).not.toContain('vault-tok')
  })
})


describe('BL-383c Slack multi-secret + helpers', () => {
  it('Slack needs bot token + team id; settings only store placeholders', () => {
    const slack = mcpPreset('slack')!
    expect(presetSecrets(slack).map((s) => s.env)).toEqual(['SLACK_BOT_TOKEN', 'SLACK_TEAM_ID'])
    expect(presetSecrets(slack).map((s) => s.vaultId)).toEqual(['cx_slack_bot', 'cx_slack_team'])
    expect(presetConfig(slack)).toEqual({
      command: 'npx',
      args: ['-y', `@modelcontextprotocol/server-slack@${slack.version}`],
      env: { SLACK_BOT_TOKEN: '${SLACK_BOT_TOKEN}', SLACK_TEAM_ID: '${SLACK_TEAM_ID}' },
    })
    expect(hasMcpSecret(slack, undefined, {})).toBe(false)
    expect(hasMcpSecret(slack, undefined, { SLACK_BOT_TOKEN: 'xoxb-x' })).toBe(false)
    expect(hasMcpSecret(slack, undefined, { SLACK_BOT_TOKEN: 'xoxb-x', SLACK_TEAM_ID: 'T1' })).toBe(true)
    expect(
      hasMcpSecret(slack, (id) => (id === 'cx_slack_bot' ? 'xoxb-v' : id === 'cx_slack_team' ? 'T9' : undefined), {}),
    ).toBe(true)
    expect(mcpSecretEnv((id) => (id === 'cx_slack_bot' ? 'tok' : id === 'cx_slack_team' ? 'T9' : undefined), {})).toMatchObject({
      SLACK_BOT_TOKEN: 'tok',
      SLACK_TEAM_ID: 'T9',
    })
    const home = tmpHome()
    expect(setPresetEnabled(home, 'slack', true).enabled).toBe(true)
    const saved = JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))
    expect(JSON.stringify(saved)).not.toMatch(/xoxb-|T01234567/)
    expect(saved.mcpServers.slack.env).toEqual({ SLACK_BOT_TOKEN: '${SLACK_BOT_TOKEN}', SLACK_TEAM_ID: '${SLACK_TEAM_ID}' })
  })
})
