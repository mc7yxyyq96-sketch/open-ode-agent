import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSession, JsonlSessionStore, ScriptedMockModel, type MockStep } from '@ode/core'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient, ApiError } from '../src'

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples/mcp-inventory/server.mjs')
let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-home-'))
  fs.mkdirSync(path.join(dir, '.ode', 'skills', 'stock-report'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.ode', 'skills', 'stock-report', 'SKILL.md'), '---\nname: stock-report\ndescription: How to write stock reports\n---\nUse a table.\n')
  fs.writeFileSync(
    path.join(dir, '.ode', 'settings.json'),
    JSON.stringify({ mcpServers: { inventory: { command: process.execPath, args: [SERVER] }, ghost: { command: path.join(dir, 'no-such-binary') } } }),
  )
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

async function boot(script: MockStep[], extra: Record<string, unknown> = {}) {
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50, mcpConnectTimeoutMs: 10_000, ...extra })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}

function untilDone(c: AgentClient, id: string, approve = true) {
  return new Promise<WireEvent[]>((resolve) => {
    const ev: WireEvent[] = []
    const sub = c.subscribe(id, (e) => {
      ev.push(e)
      if (e.type === 'permission.request' && approve) void c.answer(id, e.requestId, { decision: 'approve' })
      if (e.type === 'done') {
        sub.close()
        resolve(ev)
      }
    })
  })
}

describe('phase 3 API', () => {
  it('reports MCP status and skills, and runs an MCP tool and the Skill tool in a turn', async () => {
    const c = await boot([
      { toolCalls: [{ name: 'Skill', input: { name: 'stock-report' } }] },
      { toolCalls: [{ name: 'mcp__inventory__get_stock', input: { skus: ['PEN-05'] } }] },
      { text: 'PEN-05 is low.' },
    ])
    const m = await c.mcpStatus(dir)
    expect(m.configFiles.at(-1)).toContain('settings.local.json')
    const byName = Object.fromEntries(m.servers.map((s) => [s.name, s]))
    expect(byName.inventory.status).toBe('connected')
    expect(byName.inventory.tools.map((t) => t.name)).toContain('mcp__inventory__get_stock')
    expect(byName.ghost.status).toBe('failed')
    expect(byName.ghost.error).toBeTruthy()
    expect((await c.skills(dir)).filter((s) => !s.root?.endsWith('skills-builtin')).map((s) => s.name)).toEqual(['stock-report'])

    const s = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    const done = untilDone(c, s.id)
    await c.send(s.id, 'stock report please')
    const ev = await done
    const reqs = ev.filter((e) => e.type === 'permission.request') as any[]
    expect(reqs.map((r) => r.name)).toEqual(['mcp__inventory__get_stock'])
    const results = ev.filter((e) => e.type === 'tool.result') as any[]
    expect(results[0].output).toContain('Use a table.')
    expect(results[1].output).toContain('"sku": "PEN-05"')

    const again = await c.restartMcp(dir, 'inventory')
    expect(again.servers.find((x) => x.name === 'inventory')!.status).toBe('connected')
  }, 30_000)

  it('migrates JSONL sessions, searches and deletes', async () => {
    const legacy = path.join(home, '.ode', 'sessions')
    const js = new JsonlSessionStore(legacy)
    const old = createSession({ model: new ScriptedMockModel([{ text: 'legacy answer' }]), cwd: dir, skillDirs: [], store: js })
    for await (const _ of old.send('a question about invoices')) {
    }
    const c = await boot([{ text: 'new answer' }])
    const list = await c.listSessions()
    expect(list.map((s) => s.id)).toEqual([old.id])
    expect(list[0].messageCount).toBe(2)
    expect((await c.getSession(old.id)).messages).toHaveLength(2)
    const hits = await c.searchSessions('INVOICES')
    expect(hits.map((h) => h.id)).toEqual([old.id])
    expect(hits[0].snippet).toContain('invoices')
    expect(await c.searchSessions('nothing-like-this')).toEqual([])
    await c.deleteSession(old.id)
    expect(await c.listSessions()).toEqual([])
    await expect(c.deleteSession(old.id)).rejects.toBeInstanceOf(ApiError)
    expect(fs.existsSync(path.join(home, '.ode', 'sessions.db'))).toBe(true)
  }, 30_000)
})
