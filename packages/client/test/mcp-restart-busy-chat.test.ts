import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { MockStep } from '@ode/core'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient } from '../src'

// A chat that was working when the MCP servers were restarted (MCP page → Restart, or a preset added / removed)
// used to keep the closed connection for good: every later MCP call said `MCP server "inventory" is not connected`
// until the app was quit, even though the MCP page showed the server as connected.
const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples/mcp-inventory/server.mjs')
let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-rb-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-rb-home-'))
  fs.mkdirSync(path.join(dir, '.ode'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.ode', 'settings.json'), JSON.stringify({ mcpServers: { inventory: { command: process.execPath, args: [SERVER] } } }))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

/** one list of steps per user message */
async function boot(...turns: MockStep[][]) {
  const script = { turns }
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50, mcpConnectTimeoutMs: 10_000 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}

/** runs one turn; `onAsk` runs before the first approval is answered (approve) */
function turn(c: AgentClient, id: string, text: string, onAsk?: () => Promise<unknown>) {
  return new Promise<WireEvent[]>((resolve, reject) => {
    const ev: WireEvent[] = []
    let asked = false
    const sub = c.subscribe(id, (e) => {
      ev.push(e)
      if (e.type === 'permission.request') {
        const first = !asked
        asked = true
        void (async () => {
          if (first && onAsk) await onAsk()
          await c.answer(id, e.requestId, { decision: 'approve' })
        })().catch(reject)
      }
      if (e.type === 'done') {
        sub.close()
        resolve(ev)
      }
    })
    void c.send(id, text).catch(reject)
  })
}

const stock = { toolCalls: [{ name: 'mcp__inventory__get_stock', input: { skus: ['PEN-05'] } }] }
const results = (ev: WireEvent[]) => ev.filter((e) => e.type === 'tool.result') as Array<WireEvent & { output: string; isError?: boolean }>

describe('MCP restart while a chat is working', () => {
  it('the chat uses the new connection from its next message (restart from the MCP page)', async () => {
    const c = await boot([stock, { text: 'first' }], [stock, { text: 'second' }])
    const s = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    const first = await turn(c, s.id, 'stock please', () => c.restartMcp(dir, 'inventory'))
    // the call that was waiting for approval ran on the closed connection: it says why, not just "not connected"
    expect(results(first)[0].isError).toBe(true)
    expect(results(first)[0].output).toMatch(/restarted/)
    const second = await turn(c, s.id, 'again please')
    expect(results(second)[0].isError).toBeFalsy()
    expect(results(second)[0].output).toContain('"sku": "PEN-05"')
  }, 40_000)

  it('a chat busy with something else picks up the restarted server too', async () => {
    const c = await boot([{ toolCalls: [{ name: 'Bash', input: { command: 'echo hi' } }] }, { text: 'first' }], [stock, { text: 'second' }])
    const s = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    await turn(c, s.id, 'say hi', () => c.restartMcp(dir, 'inventory'))
    const second = await turn(c, s.id, 'stock please')
    expect(results(second)[0].isError).toBeFalsy()
    expect(results(second)[0].output).toContain('"sku": "PEN-05"')
    expect((await c.mcpStatus(dir)).servers[0].status).toBe('connected')
  }, 40_000)

  it('a chat that was working when a catalog server was switched off for the folder keeps its other servers', async () => {
    const c = await boot([stock, { text: 'first' }], [stock, { text: 'second' }])
    const s = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    const first = await turn(c, s.id, 'stock please', () => c.setMcpPresetWorkspace('context7', dir, true))
    expect(results(first)[0].output).toMatch(/MCP settings changed/)
    const second = await turn(c, s.id, 'again please')
    expect(results(second)[0].isError).toBeFalsy()
    expect(results(second)[0].output).toContain('"sku": "PEN-05"')
  }, 40_000)

  it('an idle chat still rebuilds with the restarted server (no change)', async () => {
    const c = await boot([stock, { text: 'first' }], [stock, { text: 'second' }])
    const s = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    await turn(c, s.id, 'stock please')
    await c.restartMcp(dir, 'inventory')
    const second = await turn(c, s.id, 'again please')
    expect(results(second)[0].output).toContain('"sku": "PEN-05"')
  }, 40_000)
})
