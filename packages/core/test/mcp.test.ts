import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createSession,
  expandEnv,
  loadSettings,
  mcpToolName,
  McpManager,
  PermissionEngine,
  ScriptedMockModel,
  type AgentEvent,
} from '../src'

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples/mcp-inventory/server.mjs')

describe('MCP config', () => {
  it('merges mcpServers from ~/.ode, .mcp.json and .ode/settings*.json', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-home-'))
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-cwd-'))
    fs.mkdirSync(path.join(home, '.ode'))
    fs.mkdirSync(path.join(cwd, '.ode'))
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ mcpServers: { a: { command: 'user-a' }, b: { command: 'user-b' } } }))
    fs.writeFileSync(path.join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { b: { command: 'project-b' }, c: { type: 'http', url: 'http://x/mcp' } } }))
    fs.writeFileSync(path.join(cwd, '.ode', 'settings.local.json'), JSON.stringify({ mcpServers: { c: { url: 'http://local/mcp' } }, permissions: { allow: ['mcp__a'] } }))
    const s = loadSettings(cwd, home)
    expect(s.mcpServers).toEqual({ a: { command: 'user-a' }, b: { command: 'project-b' }, c: { url: 'http://local/mcp' } })
    expect(s.permissions?.allow).toEqual(['mcp__a'])
  })

  it('expands ${VAR} and ${VAR:-default}', () => {
    expect(expandEnv('Bearer ${TOKEN} ${MISSING:-none} ${EMPTY}', { TOKEN: 't1' })).toBe('Bearer t1 none ')
  })

  it('names tools mcp__server__tool with safe characters', () => {
    expect(mcpToolName('my server', 'get.stock')).toBe('mcp__my_server__get_stock')
  })
})

describe('MCP permission rules', () => {
  const e = (rules: any, mode: any = 'default') => new PermissionEngine({ cwd: '/w', rules, mode })
  const subj = (tool: string) => ({ tool, kind: 'exec' as const })
  it('asks by default, allows in auto, denies in plan', () => {
    expect(e({}).evaluate(subj('mcp__inv__get_stock')).decision).toBe('ask')
    expect(e({}, 'acceptEdits').evaluate(subj('mcp__inv__get_stock')).decision).toBe('ask')
    expect(e({}, 'auto').evaluate(subj('mcp__inv__get_stock')).decision).toBe('allow')
    expect(e({}, 'plan').evaluate(subj('mcp__inv__get_stock')).decision).toBe('deny')
  })
  it('supports server-level, wildcard and exact rules; deny wins', () => {
    expect(e({ allow: ['mcp__inv'] }).evaluate(subj('mcp__inv__get_stock')).decision).toBe('allow')
    expect(e({ allow: ['mcp__inv__*'] }).evaluate(subj('mcp__inv__list_products')).decision).toBe('allow')
    expect(e({ allow: ['mcp__inv__*'] }).evaluate(subj('mcp__other__x')).decision).toBe('ask')
    expect(e({ allow: ['mcp__inv'] }).evaluate(subj('mcp__inventory__x')).decision).toBe('ask')
    expect(e({ allow: ['mcp__inv__*'], deny: ['mcp__inv__get_stock'] }).evaluate(subj('mcp__inv__get_stock')).decision).toBe('deny')
    expect(e({ allow: ['mcp__*'] }, 'plan').evaluate(subj('mcp__inv__get_stock')).decision).toBe('allow')
  })
})

describe('McpManager (example inventory server)', () => {
  let http: ChildProcess
  let httpUrl: string
  beforeAll(async () => {
    http = spawn(process.execPath, [SERVER, '--http', '0'], { stdio: ['ignore', 'pipe', 'inherit'] })
    httpUrl = await new Promise<string>((resolve, reject) => {
      http.stdout!.once('data', (d) => resolve(JSON.parse(String(d)).url))
      http.once('exit', () => reject(new Error('server exited')))
    })
  })
  afterAll(() => {
    http?.kill()
  })

  it('connects over stdio and streamable HTTP, lists tools and reports failures', async () => {
    const changes: number[] = []
    const m = new McpManager(
      {
        inv: { command: process.execPath, args: [SERVER] },
        web: { type: 'http', url: httpUrl },
        broken: { command: process.execPath, args: ['-e', 'console.error("boom: missing config"); process.exit(1)'] },
        off: { command: 'nope', disabled: true },
        bad: {},
      },
      { cwd: os.tmpdir(), connectTimeoutMs: 10_000, onChange: (s) => changes.push(s.length) },
    )
    await m.start()
    const st = Object.fromEntries(m.status().map((s) => [s.name, s]))
    expect(st.inv.status).toBe('connected')
    expect(st.inv.transport).toBe('stdio')
    expect(st.inv.server?.name).toBe('inventory')
    expect(st.inv.tools.map((t) => t.name)).toEqual(['mcp__inv__list_products', 'mcp__inv__get_stock'])
    expect(st.web.status).toBe('connected')
    expect(st.web.transport).toBe('http')
    expect(st.broken.status).toBe('failed')
    expect(st.broken.error).toContain('boom')
    expect(st.off.status).toBe('disabled')
    expect(st.bad.status).toBe('failed')
    expect(changes.length).toBeGreaterThan(0)
    const tools = m.tools()
    expect(tools.map((t) => t.name)).toEqual(['mcp__inv__list_products', 'mcp__inv__get_stock', 'mcp__web__list_products', 'mcp__web__get_stock'])
    const stock = tools.find((t) => t.name === 'mcp__web__get_stock')!
    expect(stock.jsonSchema).toMatchObject({ type: 'object', properties: { skus: { type: 'array' } } })
    const ctx = { cwd: os.tmpdir(), readFiles: new Set<string>() }
    const ok = await stock.execute({ skus: ['MUG-01'] }, ctx)
    expect(JSON.parse(ok.output)).toEqual([{ sku: 'MUG-01', stock: 3, reorderAt: 10, low: true }])
    const bad = await stock.execute({ skus: ['NOPE'] }, ctx)
    expect(bad).toEqual({ output: 'Unknown SKU: NOPE', isError: true })
    await m.close()
  }, 30_000)

  it('runs MCP tools in the agent loop behind the permission prompt', async () => {
    const m = new McpManager({ inventory: { command: process.execPath, args: [SERVER] } }, { cwd: os.tmpdir() })
    await m.start()
    const model = new ScriptedMockModel([
      { toolCalls: [{ name: 'mcp__inventory__get_stock', input: { skus: ['CAP-03'] } }] },
      { toolCalls: [{ name: 'mcp__inventory__list_products', input: { category: 'office' } }] },
      { text: 'CAP-03 is out of stock.' },
    ])
    const s = createSession({ model, cwd: os.tmpdir(), skillDirs: [], extraTools: m.tools(), rules: { deny: ['mcp__inventory__list_products'] } })
    expect(s.system.text).toContain('mcp__inventory__get_stock')
    const events: AgentEvent[] = []
    for await (const e of s.send('what is out of stock?')) {
      events.push(e)
      if (e.type === 'permission.request') s.respond(e.requestId, 'approve')
    }
    const req = events.find((e) => e.type === 'permission.request') as any
    expect(req.name).toBe('mcp__inventory__get_stock')
    expect(req.preview).toContain('CAP-03')
    expect(req.suggestedRule).toBe('mcp__inventory__get_stock')
    const results = events.filter((e) => e.type === 'tool.result') as any[]
    expect(results[0].output).toContain('"stock": 0')
    expect(results[1]).toMatchObject({ isError: true })
    expect(results[1].output).toContain('denied by rule')
    // the model got the JSON schema from the server
    const tools = (model.calls[0] as any).tools
    expect(JSON.stringify(tools)).toContain('skus')
    await m.close()
  }, 30_000)
})
