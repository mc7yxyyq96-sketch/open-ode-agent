import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  auditLogPath,
  createSession,
  formatAuditLine,
  MemorySessionStore,
  readPermissionAudit,
  REDACTED,
  registerSecret,
  ScriptedMockModel,
  SqliteSessionStore,
  summarizeAudit,
  unregisterSecret,
  type AgentEvent,
  type ApprovalDecision,
  type MockScript,
  type PermissionAuditEntry,
  type Session,
} from '../src'

let dir: string
let home: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-audit-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-audit-home-'))
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n')
})
afterEach(() => unregisterSecret())

async function run(s: Session, prompt: string, answer: (e: Extract<AgentEvent, { type: 'permission.request' }>) => [ApprovalDecision, string?] = () => ['approve']) {
  const events: AgentEvent[] = []
  for await (const e of s.send(prompt)) {
    events.push(e)
    if (e.type === 'permission.request') s.respond(e.requestId, ...answer(e))
  }
  return events
}

function make(script: MockScript, extra: Partial<Parameters<typeof createSession>[0]> = {}) {
  const file = auditLogPath(home)
  const s = createSession({ model: new ScriptedMockModel(script), cwd: dir, home, skillDirs: [], store: new MemorySessionStore(), permissionAudit: { file }, ...extra })
  return { s, file }
}

describe('permission audit trail', () => {
  it('records prompts with the answer, rule-based allows, session rules and denials; skips plain reads', async () => {
    const { s, file } = make(
      [
        { toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }] },
        { toolCalls: [{ name: 'Bash', input: { command: 'echo one' } }] },
        { toolCalls: [{ name: 'Bash', input: { command: 'echo one again' } }] },
        { toolCalls: [{ name: 'Edit', input: { file_path: 'a.txt', old_string: 'one', new_string: 'two' } }] },
        { toolCalls: [{ name: 'Bash', input: { command: 'git status' } }] },
        { toolCalls: [{ name: 'Bash', input: { command: 'rm -rf build' } }] },
        { text: 'done' },
      ],
      { rules: { allow: ['Bash(git status*)'], deny: ['Bash(rm -rf*)'] } },
    )
    await run(s, 'go', (e) => (e.name === 'Edit' ? ['deny', 'not that file'] : ['approve_always']))
    const entries = readPermissionAudit(file, { sessionId: s.id })
    expect(entries.map((e) => [e.tool, e.outcome, e.by])).toEqual([
      ['Bash', 'allowed', 'user'],
      ['Bash', 'allowed', 'session-rule'],
      ['Edit', 'denied', 'user'],
      ['Bash', 'allowed', 'rule'],
      ['Bash', 'denied', 'rule'],
    ])
    expect(entries[0]).toMatchObject({ subject: 'echo one', asked: true, answer: 'always', rule: 'Bash(echo one*)', reason: 'commands require approval', mode: 'default' })
    expect(entries[0]!.waitedMs).toBeGreaterThanOrEqual(0)
    expect(entries[1]).toMatchObject({ reason: 'allowed by rule Bash(echo one*)' })
    expect(entries[2]).toMatchObject({ answer: 'deny', message: 'not that file', subject: path.join(dir, 'a.txt'), kind: 'edit' })
    expect(entries[4]).toMatchObject({ subject: 'rm -rf build', reason: 'denied by rule Bash(rm -rf*)' })
    expect(entries.every((e) => typeof e.at === 'string' && e.sessionId === s.id)).toBe(true)
    expect(summarizeAudit(entries)).toEqual({ total: 5, allowed: 3, denied: 2, asked: 2, byUser: 2, safety: 0 })
    expect(formatAuditLine(entries[0]!)).toMatch(/allowed\s+Bash {2}echo one {2}— you \(always\) · commands require approval · added Bash\(echo one\*\)/)
    expect((fs.statSync(file).mode & 0o777).toString(8)).toBe('600')
  })

  it('records mode decisions (plan denies, auto allows) and a stopped prompt', async () => {
    const plan = make([{ toolCalls: [{ name: 'Write', input: { file_path: 'b.txt', content: 'x' } }] }, { text: 'ok' }], { mode: 'plan', planTool: false })
    await run(plan.s, 'go')
    expect(readPermissionAudit(plan.file, { sessionId: plan.s.id })).toMatchObject([{ tool: 'Write', outcome: 'denied', by: 'mode', reason: 'plan mode is read-only', mode: 'plan' }])

    const auto = make([{ toolCalls: [{ name: 'Bash', input: { command: 'echo hi' } }] }, { text: 'ok' }], { mode: 'auto' })
    await run(auto.s, 'go')
    expect(readPermissionAudit(auto.file, { sessionId: auto.s.id })).toMatchObject([{ tool: 'Bash', outcome: 'allowed', by: 'mode', reason: 'auto mode' }])

    const stop = make([{ toolCalls: [{ name: 'Bash', input: { command: 'echo wait' } }] }, { text: 'ok' }])
    const ac = new AbortController()
    for await (const e of stop.s.send('go', { signal: ac.signal })) if (e.type === 'permission.request') ac.abort()
    expect(readPermissionAudit(stop.file, { sessionId: stop.s.id })).toMatchObject([{ outcome: 'interrupted', by: 'user', asked: true }])
  })

  it('a PreToolUse hook block is recorded with its reason', async () => {
    const { s, file } = make([{ toolCalls: [{ name: 'Bash', input: { command: 'echo blocked' } }] }, { text: 'ok' }], {
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo "no shell today" >&2; exit 2' }] }] },
    })
    await run(s, 'go')
    expect(readPermissionAudit(file, { sessionId: s.id })).toMatchObject([{ outcome: 'denied', by: 'hook', message: 'no shell today' }])
  })

  it('sub-agent decisions are filed under the parent session with the role', async () => {
    const { s, file } = make(
      {
        turns: [[{ toolCalls: [{ name: 'Task', input: { description: 'build it', prompt: 'run the build', subagent_type: 'build' } }] }, { text: 'ok' }]],
        subagents: [{ match: 'run the build', steps: [{ toolCalls: [{ name: 'Bash', input: { command: 'echo building' } }] }, { text: 'built' }] }],
      },
      { mode: 'auto' },
    )
    await run(s, 'go')
    const entries = readPermissionAudit(file, { sessionId: s.id })
    expect(entries.find((e) => e.agent === 'build')).toMatchObject({ tool: 'Bash', subject: 'echo building', sessionId: s.id })
  })

  it('subjects and messages are redacted; a callback sink gets the same entries', async () => {
    const seen: PermissionAuditEntry[] = []
    const key = 'sk-' + 'Z'.repeat(32)
    const { s, file } = make([{ toolCalls: [{ name: 'Bash', input: { command: `curl -H "Authorization: Bearer ${key}" https://x` } }] }, { text: 'ok' }], {
      permissionAudit: { file: auditLogPath(home), write: (e) => seen.push(e) },
    })
    await run(s, 'go', () => ['deny', `don't send ${key}`])
    const raw = fs.readFileSync(file, 'utf8')
    expect(raw).not.toContain(key)
    expect(raw).toContain(REDACTED)
    expect(seen).toHaveLength(1)
    expect(seen[0]!.message).toBe(`don't send ${REDACTED}`)
  })

  it('persists session-scoped Always Allow rules in session.meta across session recreation and clears removed ones', async () => {
    const dbFile = path.join(dir, 'sessions.db')
    const store = new SqliteSessionStore(dbFile)
    const auditFile = auditLogPath(home)
    const s1 = createSession({
      model: new ScriptedMockModel([{ toolCalls: [{ name: 'Bash', input: { command: 'echo build-1' } }] }, { text: 'ok' }]),
      cwd: dir,
      home,
      skillDirs: [],
      store,
      permissionAudit: { file: auditFile },
    })
    await run(s1, 'step 1', () => ['approve_always'])
    expect(store.get(s1.id)!.meta.sessionRules).toEqual(['Bash(echo build-1*)'])
    store.close()

    // Reopen SQLite + recreate AgentSession for the same sessionId: no second prompt, still audited as session-rule
    const store2 = new SqliteSessionStore(dbFile)
    let prompted = false
    const s2 = createSession({
      model: new ScriptedMockModel({
        turns: [[], [{ toolCalls: [{ name: 'Bash', input: { command: 'echo build-1 --fast' } }] }, { text: 'ok2' }]],
      }),
      cwd: dir,
      home,
      skillDirs: [],
      store: store2,
      sessionId: s1.id,
      permissionAudit: { file: auditFile },
    })
    await run(s2, 'step 2', () => {
      prompted = true
      return ['deny']
    })
    expect(prompted).toBe(false)
    const entries = readPermissionAudit(auditFile, { sessionId: s1.id })
    expect(entries).toHaveLength(2)
    expect(entries[1]).toMatchObject({ tool: 'Bash', outcome: 'allowed', by: 'session-rule', reason: 'allowed by rule Bash(echo build-1*)' })

    // Removing the rule via setRules clears it from session.meta too
    s2.permissions.setRules({ allow: [], ask: [], deny: [] })
    expect(store2.get(s1.id)!.meta.sessionRules).toBeUndefined()
    store2.close()
  })
})

describe('tool output redaction', () => {
  it('known secret values never reach the model or the transcript; fake-format keys in files stay', async () => {
    const real = 'realvaultkey-' + 'q'.repeat(20)
    registerSecret(real)
    const fakeFormat = 'sk-' + 'F'.repeat(30)
    fs.writeFileSync(path.join(dir, '.secrets.txt'), `real=${real}\nfixture=${fakeFormat}\n`)
    const model = new ScriptedMockModel([{ toolCalls: [{ name: 'Bash', input: { command: 'cat .secrets.txt' } }] }, { text: 'ok' }])
    const s = createSession({ model, cwd: dir, home, skillDirs: [], mode: 'auto', store: new MemorySessionStore() })
    const events = await run(s, 'go')
    const result = events.find((e) => e.type === 'tool.result') as Extract<AgentEvent, { type: 'tool.result' }>
    expect(result.output).toContain(`real=${REDACTED}`)
    expect(result.output).toContain(fakeFormat)
    expect(JSON.stringify(model.calls[1]!.prompt)).not.toContain(real)
    expect(JSON.stringify(s.messages())).not.toContain(real)

    const off = createSession({ model: new ScriptedMockModel([{ toolCalls: [{ name: 'Bash', input: { command: 'cat .secrets.txt' } }] }, { text: 'ok' }]), cwd: dir, home, skillDirs: [], mode: 'auto', redactToolOutput: false })
    const ev2 = await run(off, 'go')
    expect((ev2.find((e) => e.type === 'tool.result') as any).output).toContain(real)
  })
})
