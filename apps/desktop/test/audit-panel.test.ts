import { describe, expect, it } from 'vitest'
import type { PermissionAuditResponse } from '@ode/server'
import { auditBadge, auditCounts, auditTime, exportNotice, filterAudit, fmtWait, outcomeChip, ruleOf, shortSubject, whoLabel, type AuditEntry } from '../src/renderer/src/lib/audit-panel'

const e = (o: Partial<AuditEntry>): AuditEntry => ({
  at: '2026-10-29T18:40:00.000Z',
  sessionId: 's',
  toolCallId: 't',
  tool: 'Bash',
  kind: 'exec',
  subject: 'npm test',
  outcome: 'allowed',
  by: 'user',
  reason: 'commands require approval',
  mode: 'default',
  ...o,
})

const log: AuditEntry[] = [
  e({ toolCallId: '1', asked: true, answer: 'always', rule: 'Bash(npm test*)', waitedMs: 1200 }),
  e({ toolCallId: '2', tool: 'Edit', kind: 'edit', subject: 'src/greet.js', asked: true, answer: 'once', waitedMs: 640 }),
  e({ toolCallId: '3', subject: 'git status --short', by: 'rule', reason: 'allowed by rule Bash(git status*)' }),
  e({ toolCallId: '4', subject: 'rm -rf dist', outcome: 'denied', asked: true, answer: 'deny', message: 'keep the cache', waitedMs: 75_000 }),
  e({ toolCallId: '5', subject: 'git push origin main', outcome: 'denied', by: 'rule', reason: 'denied by rule Bash(git push*)' }),
  e({ toolCallId: '6', subject: 'npm test', by: 'session-rule', reason: 'allowed by session rule Bash(npm test*)' }),
  e({ toolCallId: '7', subject: 'deploy.sh', outcome: 'denied', by: 'hook', reason: 'blocked by PreToolUse hook' }),
  e({ toolCallId: '8', subject: 'sleep 100', outcome: 'interrupted', asked: true }),
]

describe('permission audit panel logic (BL-097b)', () => {
  it('filters newest first and counts each filter', () => {
    expect(filterAudit(log, 'all').map((x) => x.toolCallId)).toEqual(['8', '7', '6', '5', '4', '3', '2', '1'])
    expect(filterAudit(log, 'denied').map((x) => x.toolCallId)).toEqual(['8', '7', '5', '4'])
    expect(filterAudit(log, 'asked').map((x) => x.toolCallId)).toEqual(['8', '4', '2', '1'])
    expect(filterAudit(log, 'auto').map((x) => x.toolCallId)).toEqual(['7', '6', '5', '3'])
    expect(auditCounts(log)).toEqual({ all: 8, denied: 4, asked: 4, auto: 4, safety: 0 })
    expect(auditCounts([])).toEqual({ all: 0, denied: 0, asked: 0, auto: 0, safety: 0 })
  })
  it('labels the outcome and who decided', () => {
    expect(log.map((x) => outcomeChip(x).label)).toEqual(['Allowed', 'Allowed', 'Allowed', 'Denied', 'Denied', 'Allowed', 'Blocked', 'Stopped'])
    expect(outcomeChip(log[3]!).tone).toBe('err')
    expect(outcomeChip(log[7]!).tone).toBe('warn')
    expect(log.map(whoLabel)).toEqual(['You · always', 'You · once', 'Settings rule', 'You · denied', 'Settings rule', 'Session rule', 'Hook', 'You · stopped'])
  })
  it('formats wait times, rules and local times', () => {
    expect(fmtWait(undefined)).toBeUndefined()
    expect(fmtWait(640)).toBe('0.6s')
    expect(fmtWait(12_400)).toBe('12s')
    expect(fmtWait(75_000)).toBe('1m 15s')
    expect(ruleOf(log[0]!)).toBe('Bash(npm test*)')
    expect(ruleOf(log[2]!)).toBe('Bash(git status*)')
    expect(ruleOf(log[1]!)).toBeUndefined()
    expect(auditTime('2026-10-29T18:40:05.000Z', 'en-GB')).toMatch(/^\d\d:\d\d:05$/)
    expect(auditTime('nope')).toBe('nope')
    expect(shortSubject('/p/src/a.ts, /p/b.ts, /other/c.ts', '/p')).toBe('src/a.ts, b.ts, /other/c.ts')
    expect(shortSubject('npm test', undefined)).toBe('npm test')
  })
  it('tab badge and export toast text', () => {
    const r: PermissionAuditResponse = { sessionId: 's', entries: log, summary: { total: 8, allowed: 4, denied: 3, asked: 4, byUser: 4, safety: 0 } }
    expect(auditBadge(undefined)).toEqual({ n: '', warn: false })
    expect(auditBadge({ ...r, entries: [] })).toEqual({ n: '', warn: false })
    expect(auditBadge(r)).toEqual({ n: '8', warn: true })
    expect(auditBadge({ ...r, summary: { ...r.summary, denied: 0 } }).warn).toBe(false)
    expect(exportNotice('Exported to /tmp/x.md', 0)).toBe('Exported to /tmp/x.md')
    expect(exportNotice('Exported to /tmp/x.md', 1)).toBe('Exported to /tmp/x.md · 1 secret redacted')
    expect(exportNotice('Copied “A” as Markdown', 3)).toBe('Copied “A” as Markdown · 3 secrets redacted')
  })
})
