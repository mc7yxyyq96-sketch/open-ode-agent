import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { auditLogPath, formatAuditLine, createSession, MemorySessionStore, readPermissionAudit, ScriptedMockModel, type AgentEvent } from '../src'

// BL-222: built-in safety checks ask every time; "always" can't apply, so the request says so and offers no rule
describe('safety-check approvals have no "always"', () => {
  it('marks the request safety, sends no suggested rule, and approve_always only approves this one call', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-safety-'))
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-safety-home-'))
    const file = auditLogPath(home)
    const s = createSession({
      model: new ScriptedMockModel([
        { toolCalls: [{ name: 'Bash', input: { command: 'rm -rf build' } }] },
        { toolCalls: [{ name: 'Bash', input: { command: 'rm -rf build' } }] },
        { toolCalls: [{ name: 'Bash', input: { command: 'echo hi' } }] },
        { text: 'done' },
      ]),
      cwd: dir,
      home,
      skillDirs: [],
      store: new MemorySessionStore(),
      permissionAudit: { file },
    })
    const asks: Array<Extract<AgentEvent, { type: 'permission.request' }>> = []
    for await (const e of s.send('go')) {
      if (e.type !== 'permission.request') continue
      asks.push(e)
      s.respond(e.requestId, 'approve_always')
    }
    expect(asks.map((a) => a.reason)).toEqual(['dangerous command: recursive force delete (rm -rf)', 'dangerous command: recursive force delete (rm -rf)', 'commands require approval'])
    expect(asks[0]).toMatchObject({ safety: true })
    expect(asks[0]!.suggestedRule).toBeUndefined()
    expect(asks[2]!.safety).toBeUndefined()
    expect(asks[2]!.suggestedRule).toBe('Bash(echo hi*)')
    const entries = readPermissionAudit(file, { sessionId: s.id })
    expect(entries[0]).toMatchObject({ subject: 'rm -rf build', outcome: 'allowed', asked: true })
    expect(entries[0]!.rule).toBeUndefined()
    // BL-224: the audit says what happened: approved once (no rule), tagged as a safety check
    expect(entries[0]).toMatchObject({ answer: 'once', safety: true })
    expect(entries[1]).toMatchObject({ answer: 'once', safety: true })
    expect(entries[2]).toMatchObject({ answer: 'always' })
    expect(entries[2]!.safety).toBeUndefined()
    expect(entries[2]).toMatchObject({ rule: 'Bash(echo hi*)' })
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(home, { recursive: true, force: true })
  })
  it('BL-224: the readable audit line tags safety checks, and an old "always" on one reads as once', () => {
    const base = { at: '2026-11-01T19:00:00.000Z', sessionId: 's', toolCallId: 't', tool: 'Bash', kind: 'exec' as const, subject: 'rm -rf build', outcome: 'allowed' as const, by: 'user' as const, reason: 'dangerous command: recursive force delete (rm -rf)', mode: 'default', asked: true }
    expect(formatAuditLine({ ...base, answer: 'once', safety: true })).toBe('19:00:00  allowed     Bash  rm -rf build  — you (once) · dangerous command: recursive force delete (rm -rf) · safety check')
    expect(formatAuditLine({ ...base, answer: 'always', safety: true })).toContain('— you (once) ·')
    expect(formatAuditLine({ ...base, subject: 'npm test', reason: 'commands require approval', answer: 'always', rule: 'Bash(npm test*)' })).toBe('19:00:00  allowed     Bash  npm test  — you (always) · commands require approval · added Bash(npm test*)')
  })
})
