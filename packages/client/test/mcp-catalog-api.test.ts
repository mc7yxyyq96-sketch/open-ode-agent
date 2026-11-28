import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import type { McpServerConfig } from '@ode/core'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples/mcp-inventory/server.mjs')
const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

describe('BL-383 MCP catalog API', () => {
  it('lists the catalog with categories and runners, and tests a server once', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-catalog-api-'))
    const bin = path.join(home, 'bin')
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin, 'npx'), '')
    const s = await startServer({ home, env: { PATH: [bin, process.env.PATH].join(path.delimiter) }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)

    const list = await c.mcpPresets()
    expect(list.npx).toBe(true)
    expect(typeof list.uvx).toBe('boolean')
    expect(list.presets.length).toBeGreaterThanOrEqual(8)
    expect(list.presets[0]).toMatchObject({ id: 'playwright', category: 'browser', runner: 'npx' })
    expect(list.presets.find((p) => p.id === 'time')).toMatchObject({ runner: 'uvx', category: 'time', enabled: false })
    expect(new Set(list.presets.map((p) => p.category)).size).toBeGreaterThanOrEqual(6)

    // a hand-edited entry under the preset's name is what the test starts (here: the local example server)
    fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ mcpServers: { time: { command: process.execPath, args: [SERVER] } } }))
    const [a, b] = await Promise.all([c.checkMcpPreset('time'), c.checkMcpPreset('time')])
    expect(a).toMatchObject({ id: 'time', ok: true, server: { name: 'inventory' } })
    expect(a.tools.map((t) => t.tool)).toEqual(['list_products', 'get_stock'])
    expect(a.target).toContain('server.mjs')
    expect(b).toEqual(a) // the second click shares the first run
    expect(await c.checkMcpPreset('nope').catch((e) => String(e))).toMatch(/unknown preset/)

    // a broken entry reports why instead of throwing
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ mcpServers: { time: { command: process.execPath, args: ['-e', 'console.error("boom: uv missing"); process.exit(1)'] } } }))
    const bad = await c.checkMcpPreset('time')
    expect(bad.ok).toBe(false)
    expect(bad.error).toContain('boom')

  }, 30_000)

})

describe('BL-383b keyed presets + check-all', () => {
  it('lists needsKey/hasKey (never the value) and refuses a keyed check without a key', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-catalog-keyed-'))
    const bin = path.join(home, 'bin')
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin, 'npx'), '')
    const keys = new Map<string, string>()
    const s = await startServer({
      home,
      env: { PATH: [bin, process.env.PATH].join(path.delimiter) },
      connectionKeys: keys,
      heartbeatMs: 50,
      mcpCheckServer: async (name: string, config: McpServerConfig) => {
        // fake: succeed for http github when Authorization is expanded; else fail
        const auth = config.headers?.Authorization ?? ''
        if (name === 'github') {
          if (!auth || auth.includes('${') || auth.endsWith('Bearer ')) return { ok: false, ms: 1, error: 'no token', tools: [] }
          if (auth.includes('SECRET_TOKEN_VALUE')) return { ok: true, ms: 2, server: { name: 'github', version: '1' }, tools: [{ tool: 'get_me', description: 'me' }] }
          return { ok: false, ms: 1, error: 'bad token', tools: [] }
        }
        return { ok: true, ms: 1, server: { name, version: '1' }, tools: [{ tool: 't', description: '' }] }
      },
    })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)

    const list = await c.mcpPresets()
    const gh = list.presets.find((p) => p.id === 'github')!
    const brave = list.presets.find((p) => p.id === 'brave-search')!
    expect(gh).toMatchObject({ needsKey: true, hasKey: false, runner: 'http', secret: { vaultId: 'cx_github', env: 'GITHUB_TOKEN' } })
    expect(brave).toMatchObject({ needsKey: true, hasKey: false, secret: { vaultId: 'cx_web' } })
    expect(JSON.stringify(list)).not.toMatch(/SECRET_TOKEN_VALUE|ghp_/)

    const missing = await c.checkMcpPreset('github')
    expect(missing.ok).toBe(false)
    expect(missing.error).toMatch(/needs a key/)

    keys.set('cx_github', 'SECRET_TOKEN_VALUE')
    const list2 = await c.mcpPresets()
    expect(list2.presets.find((p) => p.id === 'github')).toMatchObject({ hasKey: true })
    expect(JSON.stringify(list2)).not.toContain('SECRET_TOKEN_VALUE')

    const ok = await c.checkMcpPreset('github')
    expect(ok).toMatchObject({ ok: true, tools: [{ tool: 'get_me' }] })
    expect(JSON.stringify(ok)).not.toContain('SECRET_TOKEN_VALUE')

    // check-all: keyed without key → skipped; others use the fake
    keys.delete('cx_github')
    const all = await c.checkAllMcpPresets()
    expect(all.results.length).toBe(list.presets.length)
    expect(all.skipped).toBeGreaterThanOrEqual(1)
    expect(all.results.find((r) => r.id === 'github')?.error).toMatch(/needs a key/)
  }, 30_000)
})


describe('BL-383c Slack multi-secret + workspace off + health', () => {
  it('lists Slack secrets, toggles workspace off, and records health without leaking secrets', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-catalog-383c-'))
    const project = path.join(home, 'proj')
    fs.mkdirSync(project, { recursive: true })
    const bin = path.join(home, 'bin')
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin, 'npx'), '')
    const keys = new Map<string, string>()
    const s = await startServer({
      home,
      env: { PATH: [bin, process.env.PATH].join(path.delimiter) },
      connectionKeys: keys,
      heartbeatMs: 50,
      mcpCheckServer: async (name) => ({ ok: name !== 'slack', ms: 5, error: name === 'slack' ? 'auth xoxb-SHOULD-NOT-LEAK' : undefined, tools: name === 'slack' ? [] : [{ tool: 't', description: '' }] }),
    })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)

    const list = await c.mcpPresets(project)
    const slack = list.presets.find((p) => p.id === 'slack')!
    expect(slack).toMatchObject({ needsKey: true, hasKey: false, workspaceOff: false })
    expect(slack.secrets?.map((x) => x.vaultId)).toEqual(['cx_slack_bot', 'cx_slack_team'])
    expect(JSON.stringify(list)).not.toMatch(/xoxb-[A-Za-z0-9]|SECRET_TOKEN|ghp_[A-Za-z0-9]/)

    await c.setMcpPreset('time', true)
    const off = await c.setMcpPresetWorkspace('time', project, true)
    expect(off.presets.find((p) => p.id === 'time')).toMatchObject({ enabled: true, workspaceOff: true })
    const local = JSON.parse(fs.readFileSync(path.join(project, '.ode', 'settings.local.json'), 'utf8'))
    expect(local.mcp.off).toEqual(['time'])
    // global user settings still has the entry (not removed)
    const user = JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))
    expect(user.mcpServers.time).toBeTruthy()
    expect(user.mcpServers.time.disabled).toBeFalsy()

    keys.set('cx_slack_bot', 'xoxb-fake')
    keys.set('cx_slack_team', 'TFAKE')
    const checked = await c.checkMcpPreset('slack')
    expect(checked.ok).toBe(false)
    expect(checked.health?.length).toBeGreaterThanOrEqual(1)
    expect(JSON.stringify(checked)).not.toContain('xoxb-SHOULD-NOT-LEAK')
    expect(JSON.stringify(checked)).not.toContain('xoxb-fake')
    expect(checked.error ?? '').not.toContain('xoxb-SHOULD-NOT-LEAK')
  }, 30_000)
})
