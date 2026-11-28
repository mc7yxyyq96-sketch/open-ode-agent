import { describe, expect, it } from 'vitest'
import { filterAuditEntries, parseAuditSince, summarizeAudit, type PermissionAuditEntry } from '../src/permission/audit'

// BL-226: filters and summary behind `agent permissions log`
const base: PermissionAuditEntry = { at: '2026-11-01T18:00:00.000Z', sessionId: 'aaaa1111', toolCallId: '1', tool: 'Bash', kind: 'exec', subject: 'npm test', outcome: 'allowed', by: 'rule', reason: 'allowed by rule Bash(npm test*)', mode: 'default' }
const log: PermissionAuditEntry[] = [
  base,
  { ...base, toolCallId: '2', subject: 'rm -rf build', outcome: 'denied', by: 'user', answer: 'deny', asked: true, safety: true, reason: 'dangerous command: recursive force delete (rm -rf)', at: '2026-11-01T19:00:00.000Z' },
  { ...base, toolCallId: '3', sessionId: 'bbbb2222', tool: 'Edit', kind: 'edit', subject: 'src/app.ts', by: 'user', answer: 'once', asked: true, reason: 'file edits require approval', at: '2026-10-30T10:00:00.000Z' },
  { ...base, toolCallId: '4', sessionId: 'bbbb2222', tool: 'mcp__github__create_issue', kind: 'exec', subject: 'Bug', outcome: 'interrupted', by: 'user', reason: 'commands require approval', message: 'Not Now' },
]
const ids = (l: PermissionAuditEntry[]) => l.map((e) => e.toolCallId)

describe('audit query (BL-226)', () => {
  it('summary counts safety checks', () => {
    expect(summarizeAudit(log)).toEqual({ total: 4, allowed: 2, denied: 1, asked: 2, byUser: 3, safety: 1 })
  })
  it('filters by outcome, asked, safety, tool (mcp = any MCP tool), session prefix, time and text', () => {
    expect(ids(filterAuditEntries(log, {}))).toEqual(['1', '2', '3', '4'])
    expect(ids(filterAuditEntries(log, { outcome: 'denied' }))).toEqual(['2'])
    expect(ids(filterAuditEntries(log, { asked: true }))).toEqual(['2', '3'])
    expect(ids(filterAuditEntries(log, { safety: true }))).toEqual(['2'])
    expect(ids(filterAuditEntries(log, { tool: 'bash' }))).toEqual(['1', '2'])
    expect(ids(filterAuditEntries(log, { tool: 'mcp' }))).toEqual(['4'])
    expect(ids(filterAuditEntries(log, { session: 'bbbb' }))).toEqual(['3', '4'])
    expect(ids(filterAuditEntries(log, { since: Date.parse('2026-11-01T18:30:00Z') }))).toEqual(['2'])
    expect(ids(filterAuditEntries(log, { text: 'NOT NOW' }))).toEqual(['4'])
    expect(ids(filterAuditEntries(log, { text: 'rm -rf' }))).toEqual(['2'])
    expect(ids(filterAuditEntries(log, { asked: true, tool: 'Edit' }))).toEqual(['3'])
  })
  it('reads --since values', () => {
    const now = new Date(2026, 10, 1, 15, 30).getTime()
    expect(parseAuditSince('30m', now)).toBe(now - 30 * 60_000)
    expect(parseAuditSince('2h', now)).toBe(now - 2 * 3_600_000)
    expect(parseAuditSince('3d', now)).toBe(now - 3 * 86_400_000)
    expect(parseAuditSince('1w', now)).toBe(now - 7 * 86_400_000)
    expect(parseAuditSince(' 2 hours ', now)).toBe(now - 2 * 3_600_000)
    expect(parseAuditSince('today', now)).toBe(new Date(2026, 10, 1).getTime())
    expect(parseAuditSince('Yesterday', now)).toBe(new Date(2026, 9, 31).getTime())
    expect(parseAuditSince('2026-10-30', now)).toBe(new Date(2026, 9, 30).getTime())
    expect(parseAuditSince('2026-10-30T09:15', now)).toBe(new Date(2026, 9, 30, 9, 15).getTime())
    expect(parseAuditSince('2026-02-31', now)).toBeUndefined()
    expect(parseAuditSince('soon', now)).toBeUndefined()
    expect(parseAuditSince('', now)).toBeUndefined()
  })
})
