import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { appendMcpHealth, readMcpHealth } from '../src'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-health-'))

describe('BL-383c MCP health history', () => {
  it('appends capped history per server and scrubs secrets from errors', () => {
    const home = tmp()
    expect(readMcpHealth(home, 'slack')).toEqual([])
    appendMcpHealth(home, 'slack', { ok: false, ms: 12, error: 'needs a key (xoxb-1234567890abcdef)', at: '2026-11-06T12:00:00.000Z' })
    appendMcpHealth(home, 'slack', { ok: true, ms: 340, at: '2026-11-06T12:01:00.000Z' })
    const hist = readMcpHealth(home, 'slack') as Array<{ ok: boolean; error?: string }>
    expect(hist).toHaveLength(2)
    expect(hist[0]!.error).toContain('[redacted]')
    expect(hist[0]!.error).not.toContain('xoxb-1234567890abcdef')
    expect(hist[1]).toMatchObject({ ok: true, ms: 340 })
    for (let i = 0; i < 20; i++) appendMcpHealth(home, 'slack', { ok: i % 2 === 0, ms: i, at: new Date(Date.UTC(2026, 10, 6, 12, 2, i)).toISOString() })
    expect((readMcpHealth(home, 'slack') as unknown[]).length).toBe(15)
    const file = fs.readFileSync(path.join(home, '.ode', 'mcp', 'health.json'), 'utf8')
    expect(file).not.toMatch(/xoxb-|ghp_|BSA[A-Z0-9]/)
  })
})
