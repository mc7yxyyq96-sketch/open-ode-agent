import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MockStep } from '@ode/core'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient } from '../src'

// An MCP server that was not working when Open Ode Agent started (broken until fixed, not running yet) stayed "failed" until
// Restart on the MCP page, and a chat opened meanwhile never got its tools. Now the next message tries it again
// (not more than every 10 s) and the chat gets its tools once it connects.
const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../core/test/fixtures/crashy-mcp.mjs')
let dir: string
let home: string
let flag: string
let offset = 0
const realNow = Date.now
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-nc-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-nc-home-'))
  flag = path.join(dir, 'broken')
  fs.writeFileSync(flag, '')
  fs.mkdirSync(path.join(dir, '.ode'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.ode', 'settings.json'), JSON.stringify({ mcpServers: { crashy: { command: process.execPath, args: [SERVER], env: { FAIL_WHILE: flag } } } }))
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset)
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  offset = 0
  vi.restoreAllMocks()
})

async function boot(...turns: MockStep[][]) {
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns } as any }, heartbeatMs: 50, mcpConnectTimeoutMs: 10_000 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}

function turn(c: AgentClient, id: string, text: string) {
  return new Promise<WireEvent[]>((resolve, reject) => {
    const ev: WireEvent[] = []
    const sub = c.subscribe(id, (e) => {
      ev.push(e)
      if (e.type === 'permission.request') void c.answer(id, e.requestId, { decision: 'approve' }).catch(reject)
      if (e.type === 'done') {
        sub.close()
        resolve(ev)
      }
    })
    void c.send(id, text).catch(reject)
  })
}

const ping = { toolCalls: [{ name: 'mcp__crashy__ping', input: {} }] }
const results = (ev: WireEvent[]) => ev.filter((e) => e.type === 'tool.result') as Array<WireEvent & { output: string; isError?: boolean }>

describe('MCP server that did not connect when the app started', () => {
  it('a chat opened while it was broken gets its tools at the next message once it works', async () => {
    const c = await boot([ping, { text: 'first' }], [ping, { text: 'second' }])
    const s = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    const first = await turn(c, s.id, 'ping please')
    expect(results(first)[0].isError).toBe(true)
    expect((await c.mcpStatus(dir)).servers[0].status).toBe('failed')
    fs.rmSync(flag)
    offset += 10_500
    const second = await turn(c, s.id, 'again please')
    expect(results(second)[0].isError).toBeFalsy()
    expect(results(second)[0].output).toMatch(/^pong \d+$/)
    expect((await c.mcpStatus(dir)).servers[0].status).toBe('connected')
  }, 40_000)

  it('opening the MCP page tries it again (after 10 s) and shows it connected', async () => {
    const c = await boot([{ text: 'hi' }])
    expect((await c.mcpStatus(dir)).servers[0].status).toBe('failed')
    fs.rmSync(flag)
    expect((await c.mcpStatus(dir)).servers[0].status).toBe('failed')
    offset += 10_500
    const after = (await c.mcpStatus(dir)).servers[0]
    expect(after.status).toBe('connected')
    expect(after.tools.map((t) => t.tool)).toEqual(['ping', 'die'])
  }, 40_000)
})
