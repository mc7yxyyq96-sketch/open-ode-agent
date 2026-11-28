// An MCP server that did not connect when Open Ode Agent started it (not running yet, broken until fixed) is tried again by a
// new chat, the MCP page and the next message (not more than every 10 s), instead of showing "failed" until Restart.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { McpManager } from '../src'

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/crashy-mcp.mjs')
const ctx = () => ({ cwd: os.tmpdir(), readFiles: new Set<string>() })
const status = (m: McpManager) => m.status()[0]!
let offset = 0
/** move the clock on (the 10 s / 60 s pauses) */
function later(ms: number) {
  offset += ms
}
afterEach(() => {
  offset = 0
  vi.restoreAllMocks()
})
const realNow = Date.now
function clock() {
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset)
}

function broken() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-never-'))
  const starts = path.join(dir, 'starts')
  const flag = path.join(dir, 'broken')
  fs.writeFileSync(flag, '')
  const m = new McpManager({ crashy: { command: process.execPath, args: [SERVER], env: { STARTS_FILE: starts, FAIL_WHILE: flag } } }, { cwd: dir, connectTimeoutMs: 10_000 })
  const count = () => (fs.existsSync(starts) ? fs.readFileSync(starts, 'utf8').split('\n').filter(Boolean).length : 0)
  return { m, count, fix: () => fs.rmSync(flag) }
}

describe('MCP server that did not connect at start', () => {
  it('a new chat (start again) tries it again after 10 s and gets its tools', async () => {
    clock()
    const { m, count, fix } = broken()
    await m.start()
    expect(status(m).status).toBe('failed')
    expect(status(m).error).toContain('cannot open its data file')
    expect(m.tools()).toEqual([])
    fix()
    // right away: no new try (a server that fails at once is not started for every chat)
    await m.start()
    expect(count()).toBe(1)
    expect(status(m).status).toBe('failed')
    later(10_500)
    const before = m.version
    await m.start()
    expect(status(m).status).toBe('connected')
    expect(status(m).error).toBeUndefined()
    expect(m.version).toBe(before + 1)
    expect(m.tools().map((t) => t.name)).toEqual(['mcp__crashy__ping', 'mcp__crashy__die'])
    expect((await m.tools()[0]!.execute({}, ctx())).output).toMatch(/^pong \d+$/)
    expect(count()).toBe(2)
    await m.close()
  }, 30_000)

  it('still broken: each try says why, not more than every 10 s', async () => {
    clock()
    const { m, count } = broken()
    await m.start()
    const v = await m.retryFailed()
    expect(count()).toBe(1)
    later(10_500)
    expect(await m.retryFailed()).toBe(v)
    expect(count()).toBe(2)
    expect(status(m).status).toBe('failed')
    expect(status(m).error).toContain('cannot open its data file')
    expect(await m.retryFailed()).toBe(v)
    expect(count()).toBe(2)
    await m.close()
    later(10_500)
    await m.start()
    expect(count()).toBe(2)
  }, 30_000)

  it('a remote server that was not running yet is connected once it is', async () => {
    clock()
    // find a free port, then leave it closed
    const probe = http.createServer()
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r))
    const port = (probe.address() as AddressInfo).port
    await new Promise((r) => probe.close(r))
    const m = new McpManager({ remote: { url: `http://127.0.0.1:${port}/mcp` } }, { cwd: os.tmpdir(), connectTimeoutMs: 5_000 })
    await m.start()
    expect(status(m).status).toBe('failed')
    expect(status(m).error).toContain('ECONNREFUSED')
    const server = http.createServer(async (req, res) => {
      let body = ''
      for await (const ch of req) body += ch
      const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      const s = new McpServer({ name: 'remote', version: '1.0.0' })
      s.tool('ping', 'ping', async () => ({ content: [{ type: 'text', text: 'pong' }] }))
      await s.connect(t)
      await t.handleRequest(req, res, body ? JSON.parse(body) : undefined)
    })
    await new Promise<void>((r) => server.listen(port, '127.0.0.1', r))
    try {
      later(10_500)
      const v = await m.retryFailed()
      expect(v).toBe(1)
      expect(status(m).status).toBe('connected')
      expect((await m.tools()[0]!.execute({}, ctx())).output).toBe('pong')
    } finally {
      await m.close()
      server.closeAllConnections()
      await new Promise((r) => server.close(r))
    }
  }, 30_000)

  it('a server that timed out is tried again after 60 s, and a chat waits for it at most 3 s', async () => {
    clock()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-never-'))
    const starts = path.join(dir, 'starts')
    // starts, never answers
    const script = `require('fs').appendFileSync(${JSON.stringify(starts)}, 'x\\n'); setInterval(() => {}, 1000)`
    const m = new McpManager({ slow: { command: process.execPath, args: ['-e', script] } }, { cwd: dir, connectTimeoutMs: 4_000 })
    const count = () => (fs.existsSync(starts) ? fs.readFileSync(starts, 'utf8').split('\n').filter(Boolean).length : 0)
    await m.start()
    expect(status(m).error).toMatch(/timed out/)
    later(10_500)
    await m.start()
    expect(count()).toBe(1)
    later(50_000)
    const t0 = realNow()
    await m.start()
    const waited = realNow() - t0
    expect(waited).toBeGreaterThanOrEqual(2_900)
    expect(waited).toBeLessThan(3_900)
    // still trying in the background
    expect(status(m).status).toBe('connecting')
    for (let i = 0; i < 100 && status(m).status === 'connecting'; i++) await new Promise((r) => setTimeout(r, 50))
    expect(status(m).error).toMatch(/timed out/)
    expect(count()).toBe(2)
    await m.close()
  }, 30_000)

  it('a config error or a switched-off server is not tried again; Restart still works', async () => {
    clock()
    const { m: ok, fix } = broken()
    const m = new McpManager({ bad: {} as any, off: { command: 'nope-not-a-command', disabled: true } }, { cwd: os.tmpdir() })
    await m.start()
    later(10_500)
    await m.start()
    expect(m.status().map((s) => s.status)).toEqual(['failed', 'disabled'])
    expect(await m.retryFailed()).toBe(0)
    await ok.start()
    fix()
    await ok.restart('crashy')
    expect(status(ok).status).toBe('connected')
    // Restart is not counted as "connected again" (the MCP page rebuilds chats itself)
    expect(ok.version).toBe(0)
    await ok.close()
    await m.close()
  }, 30_000)
})
