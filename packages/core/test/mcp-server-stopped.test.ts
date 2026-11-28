// An MCP server that stops on its own (crash, exit) after it was connected is started again on the next call or the
// next chat, instead of every later call saying "not connected" until Restart on the MCP page.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { McpManager } from '../src'

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/crashy-mcp.mjs')
const ctx = () => ({ cwd: os.tmpdir(), readFiles: new Set<string>() })

function setup(env: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-stopped-'))
  const starts = path.join(dir, 'starts')
  const m = new McpManager({ crashy: { command: process.execPath, args: [SERVER], env: { STARTS_FILE: starts, ...env } } }, { cwd: dir, connectTimeoutMs: 10_000 })
  const count = () => (fs.existsSync(starts) ? fs.readFileSync(starts, 'utf8').split('\n').filter(Boolean).length : 0)
  return { m, count }
}
const tool = (m: McpManager, n: string) => m.tools().find((t) => t.name === `mcp__crashy__${n}`)!
const status = (m: McpManager) => m.status()[0]!
async function stopped(m: McpManager) {
  for (let i = 0; i < 200 && status(m).status === 'connected'; i++) await new Promise((r) => setTimeout(r, 20))
}

describe('MCP server that stops on its own', () => {
  it('a call that was running says the server stopped; the next call starts it again and works', async () => {
    const { m, count } = setup()
    await m.start()
    const ping = tool(m, 'ping')
    const first = await ping.execute({}, ctx())
    expect(first.output).toMatch(/^pong \d+$/)
    const died = await tool(m, 'die').execute({}, ctx())
    expect(died.isError).toBe(true)
    expect(died.output).toContain('MCP server "crashy" stopped while running "die" (crashy: out of memory)')
    expect(died.output).toContain('check whether this one already took effect')
    expect(status(m).status).toBe('failed')
    // the chat's own tool (built before the crash) reaches a new process
    const again = await ping.execute({}, ctx())
    expect(again.isError).toBe(false)
    expect(again.output).toMatch(/^pong \d+$/)
    expect(again.output).not.toBe(first.output)
    expect(status(m).status).toBe('connected')
    expect(count()).toBe(2)
    await m.close()
  }, 30_000)

  it('a new chat (start again) gets the server started again and its tools', async () => {
    const { m, count } = setup()
    await m.start()
    await tool(m, 'die').execute({}, ctx())
    await stopped(m)
    await m.start()
    expect(status(m).status).toBe('connected')
    expect(m.tools().map((t) => t.name)).toEqual(['mcp__crashy__ping', 'mcp__crashy__die'])
    expect((await tool(m, 'ping').execute({}, ctx())).output).toMatch(/^pong/)
    expect(count()).toBe(2)
    await m.close()
  }, 30_000)

  it('when it cannot be started again the call says why and how to fix it, and does not retry at once', async () => {
    const { m, count } = setup({ FAIL_FROM: '1' })
    await m.start()
    const ping = tool(m, 'ping')
    await tool(m, 'die').execute({}, ctx())
    await stopped(m)
    const r = await ping.execute({}, ctx())
    expect(r.isError).toBe(true)
    expect(r.output).toContain('MCP server "crashy" stopped (crashy: out of memory) and could not be started again')
    expect(r.output).toContain('cannot open its data file')
    expect(r.output).toContain('Check it on the MCP page (Restart)')
    expect(count()).toBe(2)
    // right after a failed try: no new process, same plain answer
    const r2 = await ping.execute({}, ctx())
    expect(r2.output).toContain('could not be started again')
    expect(count()).toBe(2)
    // the tools stay in the list so a later call can still bring it back
    expect(m.tools().map((t) => t.name)).toContain('mcp__crashy__ping')
    await m.close()
  }, 30_000)

  it('after close (Restart / settings changed) a stopped server is not started again by an old chat', async () => {
    const { m, count } = setup()
    await m.start()
    const ping = tool(m, 'ping')
    await tool(m, 'die').execute({}, ctx())
    await stopped(m)
    await m.close()
    const r = await ping.execute({}, ctx())
    expect(r.output).toContain('was restarted (or the MCP settings changed)')
    await m.start()
    expect(count()).toBe(1)
  }, 30_000)

  it('Restart on the MCP page clears the stopped state', async () => {
    const { m, count } = setup()
    await m.start()
    await tool(m, 'die').execute({}, ctx())
    await stopped(m)
    await m.restart('crashy')
    expect(status(m).status).toBe('connected')
    expect((await tool(m, 'ping').execute({}, ctx())).output).toMatch(/^pong/)
    expect(count()).toBe(2)
    await m.close()
  }, 30_000)
})
