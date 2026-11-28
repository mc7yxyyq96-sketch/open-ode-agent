// An MCP tool call that takes longer than its server's timeout says so plainly (how long, that it may have done part of
// the work, where to raise it) instead of "MCP error -32001: Request timed out"; a tool that keeps reporting progress is
// not cut off; "timeout": 120 means two minutes, not 0.12 s.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { McpManager } from '../src'
import { callTimeoutMs, maxTotalMs, timedOut, timeoutMessage } from '../src/mcp/call-timeout'

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/slow-mcp.mjs')
const ctx = () => ({ cwd: os.tmpdir(), readFiles: new Set<string>() })

function setup(timeout: number | string | undefined, wait: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-timeout-'))
  const cancels = path.join(dir, 'cancels')
  const m = new McpManager(
    { slow: { command: process.execPath, args: [SERVER], env: { WAIT_MS: String(wait), CANCEL_FILE: cancels }, ...(timeout !== undefined ? { timeout: timeout as number } : {}) } },
    { cwd: dir, connectTimeoutMs: 10_000 },
  )
  const cancelled = () => (fs.existsSync(cancels) ? fs.readFileSync(cancels, 'utf8').split('\n').filter(Boolean).length : 0)
  return { m, cancelled }
}
const tool = (m: McpManager, n: string) => m.tools().find((t) => t.name === `mcp__slow__${n}`)!

describe('MCP tool call that takes too long', () => {
  it('says how long it waited, that the call may have done part of the work and where to raise the timeout; the server is told to cancel and stays usable', async () => {
    const { m, cancelled } = setup(1000, 3000)
    await m.start()
    const t0 = Date.now()
    const r = await tool(m, 'slow').execute({}, ctx())
    expect(Date.now() - t0).toBeLessThan(2800)
    expect(r.isError).toBe(true)
    expect(r.output).toContain('MCP server "slow" did not answer "slow" within 1 s')
    expect(r.output).toContain('told the server to cancel it')
    expect(r.output).toContain('check before repeating it')
    expect(r.output).toContain('set "timeout" (in ms, now 1000) for "slow" in the MCP settings')
    expect(r.output).not.toMatch(/-32001|Request timed out/)
    for (let i = 0; i < 50 && cancelled() === 0; i++) await new Promise((res) => setTimeout(res, 20))
    expect(cancelled()).toBe(1)
    // the connection is fine: the next call works and the server is still connected
    expect((await tool(m, 'quick').execute({}, ctx())).output).toBe('quick done')
    expect(m.status()[0]!.status).toBe('connected')
    await m.close()
  }, 30_000)

  it('a tool that keeps reporting progress goes on past the timeout and its answer comes back', async () => {
    const { m, cancelled } = setup(1000, 2500)
    await m.start()
    const r = await tool(m, 'steady').execute({}, ctx())
    expect(r.isError).toBe(false)
    expect(r.output).toMatch(/^steady done \d+$/)
    expect(Number(r.output.split(' ').pop())).toBeGreaterThan(10)
    expect(cancelled()).toBe(0)
    await m.close()
  }, 30_000)

  it('"timeout": 2 (meant as seconds) waits two seconds instead of failing every call at once', async () => {
    const { m } = setup(2, 800)
    await m.start()
    const r = await tool(m, 'slow').execute({}, ctx())
    expect(r.isError).toBe(false)
    expect(r.output).toBe('slow done')
    await m.close()
  }, 30_000)

  it('reads the timeout setting: ms, small numbers <= 300 as seconds, 500..999 as ms, unit strings, nonsense → 60 s', () => {
    expect(callTimeoutMs({})).toBe(60_000)
    expect(callTimeoutMs({ timeout: 90_000 })).toBe(90_000)
    expect(callTimeoutMs({ timeout: 120 })).toBe(120_000)
    expect(callTimeoutMs({ timeout: 300 })).toBe(300_000)
    expect(callTimeoutMs({ timeout: 500 })).toBe(500)
    expect(callTimeoutMs({ timeout: 800 })).toBe(800)
    expect(callTimeoutMs({ timeout: 0.5 })).toBe(500)
    expect(callTimeoutMs({ timeout: '500ms' as unknown as number })).toBe(500)
    expect(callTimeoutMs({ timeout: '120s' as unknown as number })).toBe(120_000)
    expect(callTimeoutMs({ timeout: '300000' as unknown as number })).toBe(300_000)
    for (const bad of [0, -5, Number.NaN, 'soon', '', null, true]) expect(callTimeoutMs({ timeout: bad as unknown as number })).toBe(60_000)
    expect(maxTotalMs(1_000)).toBe(10_000)
    expect(maxTotalMs(5_000)).toBe(50_000)
    expect(maxTotalMs(60_000)).toBe(600_000)
    expect(maxTotalMs(120_000)).toBe(1_200_000)
    expect(timeoutMessage('srv', 'op', 'quiet', 120_000, 120)).toContain('configured 120 → 120000 ms')
  })

  it('tells the quiet timeout from the "still working with progress" limit, and leaves other errors alone', () => {
    expect(timedOut({ code: -32001, message: 'MCP error -32001: Request timed out', data: { timeout: 60000 } })).toBe('quiet')
    expect(timedOut({ code: -32001, message: 'MCP error -32001: Maximum total timeout exceeded', data: { maxTotalTimeout: 600000, totalElapsed: 600010 } })).toBe('total')
    expect(timedOut({ code: -32603, message: 'internal' })).toBeUndefined()
    expect(timedOut({ code: -32001, message: 'Session not found' })).toBeUndefined()
    expect(timedOut(new Error('fetch failed'))).toBeUndefined()
    const total = timeoutMessage('build', 'compile', 'total', 60_000)
    expect(total).toContain('"compile" on MCP server "build" was still working after 10 min (it kept reporting progress)')
    expect(total).toContain('set "timeout" (in ms, now 60000) for "build"')
    expect(timeoutMessage('x', 'y', 'quiet', 300_000)).toContain('within 5 min')
  })
})
