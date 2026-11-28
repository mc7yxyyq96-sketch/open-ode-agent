// A remote MCP server (streamable HTTP or SSE) that restarts or is down for a while is reached again, instead of every
// later call failing ("Session not found", "fetch failed") until Restart on the MCP page.
import http from 'node:http'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { McpManager } from '../src'

const ctx = () => ({ cwd: os.tmpdir(), readFiles: new Set<string>() })

/** a stateful remote server; `forget()` = it restarted (old sessions unknown), `down()` / `up()` = not reachable for a while */
async function remote(kind: 'http' | 'sse') {
  let gen = 1
  const calls: string[] = []
  const sessions = new Map<string, StreamableHTTPServerTransport | SSEServerTransport>()
  const build = () => {
    const s = new McpServer({ name: 'remote', version: '1.0.0' })
    s.tool('ping', 'ping', async () => {
      calls.push('ping')
      return { content: [{ type: 'text', text: `pong ${gen}` }] }
    })
    s.tool('hang', 'drops the connection mid-call', async () => {
      calls.push('hang')
      for (const sock of sockets) sock.destroy()
      return { content: [{ type: 'text', text: 'never seen' }] }
    })
    return s
  }
  const sockets = new Set<import('node:net').Socket>()
  const handler = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(req.url!, 'http://x')
    if (kind === 'sse') {
      if (req.method === 'GET' && url.pathname === '/sse') {
        const t = new SSEServerTransport('/messages', res)
        sessions.set(t.sessionId, t)
        await build().connect(t)
        return
      }
      const t = sessions.get(url.searchParams.get('sessionId') ?? '') as SSEServerTransport | undefined
      if (!t) return res.writeHead(404).end('Session not found')
      return t.handlePostMessage(req, res)
    }
    let body = ''
    for await (const ch of req) body += ch
    const json = body ? JSON.parse(body) : undefined
    const id = req.headers['mcp-session-id'] as string | undefined
    let t = id ? (sessions.get(id) as StreamableHTTPServerTransport | undefined) : undefined
    if (!t) {
      if (id || !isInitializeRequest(json)) {
        res.writeHead(404, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null }))
      }
      const nt = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID(), enableJsonResponse: true, onsessioninitialized: (sid) => void sessions.set(sid, nt) })
      await build().connect(nt)
      t = nt
    }
    await t.handleRequest(req, res, json)
  }
  let server = http.createServer(handler)
  server.on('connection', (s) => (sockets.add(s), s.on('close', () => sockets.delete(s))))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  const url = kind === 'sse' ? `http://127.0.0.1:${port}/sse` : `http://127.0.0.1:${port}/mcp`
  const down = async () => {
    server.closeAllConnections()
    await new Promise((r) => server.close(r))
    // down for a while: the client has seen its open connections close
    await new Promise((r) => setTimeout(r, 100))
  }
  return {
    url,
    calls,
    forget() {
      gen++
      sessions.clear()
    },
    down,
    async up() {
      gen++
      sessions.clear()
      server = http.createServer(handler)
      server.on('connection', (s) => (sockets.add(s), s.on('close', () => sockets.delete(s))))
      await new Promise<void>((r) => server.listen(port, '127.0.0.1', r))
    },
    stop: () => down().catch(() => {}),
  }
}

let cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.useRealTimers()
  for (const f of cleanup.reverse()) await f()
  cleanup = []
})

async function setup(kind: 'http' | 'sse') {
  const r = await remote(kind)
  const m = new McpManager({ web: { type: kind, url: r.url } }, { cwd: os.tmpdir(), connectTimeoutMs: 5_000 })
  cleanup.push(r.stop, () => m.close())
  await m.start()
  expect(m.status()[0]!.status).toBe('connected')
  const tool = (n: string) => m.tools().find((t) => t.name === `mcp__web__${n}`)!
  return { r, m, tool, status: () => m.status()[0]! }
}

describe('remote MCP server that restarts or goes away', () => {
  it('http: after the server restarted (old session unknown) the next call connects again and runs once', async () => {
    const { r, tool, status } = await setup('http')
    const ping = tool('ping')
    expect((await ping.execute({}, ctx())).output).toBe('pong 1')
    r.forget()
    const again = await ping.execute({}, ctx())
    expect(again).toMatchObject({ isError: false, output: 'pong 2' })
    expect(r.calls).toEqual(['ping', 'ping'])
    expect(status().status).toBe('connected')
    // and stays usable
    expect((await ping.execute({}, ctx())).output).toBe('pong 2')
  }, 20_000)

  it('sse: after the server restarted (old session unknown) the next call connects again', async () => {
    const { r, tool, status } = await setup('sse')
    const ping = tool('ping')
    expect((await ping.execute({}, ctx())).output).toBe('pong 1')
    r.forget()
    const again = await ping.execute({}, ctx())
    expect(again).toMatchObject({ isError: false, output: 'pong 2' })
    expect(status().status).toBe('connected')
  }, 20_000)

  it('http: while the server is down a call says it cannot be reached; once it is back the next call works', async () => {
    const { r, m, tool, status } = await setup('http')
    const ping = tool('ping')
    await r.down()
    const off = await ping.execute({}, ctx())
    expect(off.isError).toBe(true)
    expect(off.output).toContain('MCP server "web" could not be reached')
    expect(off.output).toContain('ECONNREFUSED')
    expect(off.output).toContain('try again')
    expect(status().status).toBe('failed')
    // the tool stays in new chats
    expect(m.tools().some((t) => t.name === 'mcp__web__ping')).toBe(true)
    await r.up()
    // right after a failed try there is no new one for 10 s (a call says it still cannot be reached)
    expect((await ping.execute({}, ctx())).output).toContain('could not be reached')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 11_000)
    const back = await ping.execute({}, ctx())
    expect(back).toMatchObject({ isError: false, output: 'pong 2' })
    expect(status().status).toBe('connected')
  }, 20_000)

  it('http: when the connection breaks during a call it is not repeated; the next call connects again', async () => {
    const { r, tool, status } = await setup('http')
    const hang = await tool('hang').execute({}, ctx())
    expect(hang.isError).toBe(true)
    expect(hang.output).toContain('MCP server "web" lost the connection while running "hang"')
    expect(hang.output).toContain('check whether this one already took effect')
    expect(r.calls).toEqual(['hang'])
    expect(status().status).toBe('failed')
    r.forget()
    expect(await tool('ping').execute({}, ctx())).toMatchObject({ isError: false, output: 'pong 2' })
    expect(status().status).toBe('connected')
  }, 20_000)

  it('http: a new chat (start again) connects again to a server that restarted', async () => {
    const { r, m, tool, status } = await setup('http')
    await r.down()
    expect((await tool('ping').execute({}, ctx())).isError).toBe(true)
    await r.up()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 11_000)
    await m.start()
    expect(status().status).toBe('connected')
  }, 20_000)
})
