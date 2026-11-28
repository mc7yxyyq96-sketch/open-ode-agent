import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { appendPermissionAudit, readPermissionAudit, rotatedAuditPath, AUDIT_MAX_BYTES, type PermissionAuditEntry } from '../src'

const entry = (sessionId: string, i: number): PermissionAuditEntry => ({
  at: new Date(Date.UTC(2026, 9, 29, 12, 0, i)).toISOString(),
  sessionId,
  toolCallId: `t${i}`,
  tool: 'Bash',
  kind: 'exec',
  subject: `echo ${i} ${'x'.repeat(100)}`,
  outcome: 'allowed',
  by: 'user',
  reason: 'commands require approval',
  asked: true,
  answer: 'once',
  mode: 'default',
})

describe('permission audit log rotation (BL-097b)', () => {
  it('rotates to permissions.1.jsonl past the cap and keeps one older generation', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-audit-rot-'))
    const file = path.join(dir, 'permissions.jsonl')
    expect(rotatedAuditPath(file)).toBe(path.join(dir, 'permissions.1.jsonl'))
    expect(AUDIT_MAX_BYTES).toBeGreaterThan(1024 * 1024)
    const sink = { file, maxBytes: 2000 }
    for (let i = 0; i < 40; i++) appendPermissionAudit(sink, entry(i % 2 ? 'a' : 'b', i))
    const live = fs.statSync(file).size
    const old = fs.statSync(rotatedAuditPath(file)).size
    expect(live).toBeLessThanOrEqual(2000)
    expect(old).toBeLessThanOrEqual(2000)
    expect(fs.readdirSync(dir).sort()).toEqual(['permissions.1.jsonl', 'permissions.jsonl'])
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    // reads stitch the rotated generation in front of the live one, oldest first, still per session
    const a = readPermissionAudit(file, { sessionId: 'a' })
    expect(a.every((e) => e.sessionId === 'a')).toBe(true)
    const ids = a.map((e) => Number(e.toolCallId.slice(1)))
    expect(ids).toEqual([...ids].sort((x, y) => x - y))
    expect(ids.at(-1)).toBe(39)
    expect(a.length).toBeGreaterThan(fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.includes('"sessionId":"a"')).length)
    // the limit keeps the newest
    expect(readPermissionAudit(file, { sessionId: 'a', limit: 2 }).map((e) => e.toolCallId)).toEqual(['t37', 't39'])
  })
  it('does not rotate below the cap or when the file is missing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-audit-rot-'))
    const file = path.join(dir, 'logs', 'permissions.jsonl')
    for (let i = 0; i < 3; i++) appendPermissionAudit({ file }, entry('s', i))
    expect(fs.existsSync(rotatedAuditPath(file))).toBe(false)
    expect(readPermissionAudit(file, { sessionId: 's' })).toHaveLength(3)
  })
})
