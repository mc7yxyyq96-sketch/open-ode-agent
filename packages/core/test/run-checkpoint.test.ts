// BL-301a: run checkpoint + crash repair
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ModelMessage } from 'ai'
import { afterEach, describe, expect, it } from 'vitest'
import { createSession, cutTurnWentOutside, dismissInterrupted, INTERRUPTED_NOTE, RECOVERY_CHECK_NOTE, INTERRUPTED_RESULT, interruptedRun, MemorySessionStore, orphanToolCalls, ScriptedMockModel, type AgentEvent, type RunMarker } from '../src'

const dirs: string[] = []
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'runcp-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

const call = (id: string, name = 'Read'): ModelMessage => ({ role: 'assistant', content: [{ type: 'text', text: 'working' }, { type: 'tool-call', toolCallId: id, toolName: name, input: { file_path: 'a.txt' } }] })
const result = (id: string, name = 'Read'): ModelMessage => ({ role: 'tool', content: [{ type: 'tool-result', toolCallId: id, toolName: name, output: { type: 'text', value: 'ok' } }] })
const marker = (over: Partial<RunMarker> = {}): RunMarker => ({ runId: 'r1', pid: 999999, startedAt: 't0', updatedAt: 't1', userIndex: 0, step: 2, phase: 'tools', pending: ['c1'], prompt: 'fix the bug', ...over })

describe('orphanToolCalls', () => {
  it('finds tool calls of the last assistant message that have no result', () => {
    expect(orphanToolCalls([{ role: 'user', content: 'hi' }, call('c1')]).map((c) => c.toolCallId)).toEqual(['c1'])
    expect(orphanToolCalls([{ role: 'user', content: 'hi' }, call('c1'), result('c1')])).toEqual([])
  })
  it('only the unanswered calls of a parallel step', () => {
    const two: ModelMessage = { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'a', toolName: 'Read', input: {} }, { type: 'tool-call', toolCallId: 'b', toolName: 'Bash', input: {} }] }
    expect(orphanToolCalls([{ role: 'user', content: 'x' }, two, result('a')]).map((c) => [c.toolCallId, c.toolName])).toEqual([['b', 'Bash']])
  })
  it('a user message after the assistant message means nothing is pending', () => {
    expect(orphanToolCalls([call('c1'), { role: 'user', content: 'next' }])).toEqual([])
    expect(orphanToolCalls([])).toEqual([])
  })
})

describe('interruptedRun', () => {
  const msgs = [{ role: 'user', content: 'hi' } as ModelMessage, call('c1')]
  it('a marker of a dead process is an interrupted run', () => {
    const r = interruptedRun({ run: marker() }, msgs, { pid: 1, alive: () => false })
    expect(r).toMatchObject({ runId: 'r1', step: 2, phase: 'tools', prompt: 'fix the bug', pending: [{ toolCallId: 'c1', toolName: 'Read' }] })
  })
  it('a marker of another live process is not a crash', () => {
    expect(interruptedRun({ run: marker() }, msgs, { pid: 1, alive: () => true })).toBeUndefined()
  })
  it('a turn running right now is not a crash', () => {
    expect(interruptedRun({ run: marker({ pid: process.pid }) }, msgs, { live: true })).toBeUndefined()
  })
  it('orphan tool calls without any marker still count', () => {
    expect(interruptedRun({}, msgs)?.pending).toHaveLength(1)
    expect(interruptedRun({}, [{ role: 'user', content: 'hi' }])).toBeUndefined()
  })
})

describe('session checkpoint', () => {
  it('writes the marker while a turn runs and clears it when the turn ends', async () => {
    const store = new MemorySessionStore()
    const dir = tmp()
    fs.writeFileSync(path.join(dir, 'a.txt'), 'hello')
    const model = new ScriptedMockModel([{ text: 'reading', toolCalls: [{ name: 'Read', input: { file_path: path.join(dir, 'a.txt') } }] }, { text: 'done' }])
    const s = createSession({ model, cwd: dir, skillDirs: [], store, sessionId: 's1', permissionMode: 'bypassPermissions' } as never)
    const seen: Array<RunMarker | undefined> = []
    for await (const e of s.send('read a.txt')) {
      if (e.type === 'tool.call' || e.type === 'tool.result' || e.type === 'message.done') seen.push(store.get('s1')!.meta.run)
    }
    expect(seen.every((m) => m && m.pid === process.pid && m.prompt === 'read a.txt')).toBe(true)
    expect(seen.some((m) => m?.phase === 'tools' && m.pending.length === 1 && m.step === 1)).toBe(true)
    expect(store.get('s1')!.meta.run).toBeUndefined()
    expect(s.interrupted()).toBeUndefined()
  })

  it('clears the marker when the turn is aborted', async () => {
    const store = new MemorySessionStore()
    const ac = new AbortController()
    const s = createSession({ model: new ScriptedMockModel([{ text: 'one' }]), cwd: tmp(), skillDirs: [], store, sessionId: 's2' })
    for await (const e of s.send('hi', { signal: ac.signal })) if (e.type === 'message.done') ac.abort()
    expect(store.get('s2')!.meta.run).toBeUndefined()
  })

  it('after a crash: closes the orphan tool call, tells the model, and runs the next turn', async () => {
    const store = new MemorySessionStore()
    const dir = tmp()
    // what a killed process leaves: user message, assistant message with a tool call, no result, marker of a dead pid
    store.create({ id: 's3', cwd: dir, model: 'mock', createdAt: new Date().toISOString() })
    store.append('s3', { role: 'user', content: 'fix the bug' }, call('c1', 'Bash'))
    store.updateMeta('s3', { run: marker({ pid: 999999 }) })
    const model = new ScriptedMockModel([{ text: 'checked, carrying on' }])
    const s = createSession({ model, cwd: dir, skillDirs: [], store, sessionId: 's3' })
    expect(s.interrupted()).toMatchObject({ prompt: 'fix the bug', phase: 'tools', pending: [{ toolCallId: 'c1', toolName: 'Bash' }] })
    const events: AgentEvent[] = []
    for await (const e of s.send('continue please')) events.push(e)
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
    const msgs = store.get('s3')!.messages
    expect(msgs[2]).toMatchObject({ role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c1', output: { value: INTERRUPTED_RESULT } }] })
    expect(msgs[3]!.role).toBe('user')
    expect(JSON.stringify(msgs[3])).toContain(INTERRUPTED_NOTE)
    // the model saw a tool result for every tool call
    expect(JSON.stringify(model.calls[0].prompt)).toContain('Interrupted')
    expect(orphanToolCalls(msgs)).toEqual([])
    expect(store.get('s3')!.meta.run).toBeUndefined()
    expect(s.interrupted()).toBeUndefined()
  })

  it('a clean chat gets no interruption note', async () => {
    const store = new MemorySessionStore()
    const s = createSession({ model: new ScriptedMockModel([{ text: 'a' }, { text: 'b' }]), cwd: tmp(), skillDirs: [], store, sessionId: 's4' })
    for await (const _ of s.send('one'));
    for await (const _ of s.send('two'));
    expect(JSON.stringify(store.get('s4')!.messages)).not.toContain(INTERRUPTED_NOTE)
  })
})

describe('dismissInterrupted (BL-301b)', () => {
  const mk = (run?: RunMarker, extra: ModelMessage[] = []) => {
    const store = new MemorySessionStore()
    store.create({ id: 's', cwd: '/x', model: 'mock/scripted', createdAt: 't' } as any)
    store.append('s', { role: 'user', content: 'go' }, call('c1'), ...extra)
    if (run) store.updateMeta('s', { run })
    return store
  }
  it('closes the orphan call and drops the marker', () => {
    const store = mk(marker())
    expect(dismissInterrupted(store, 's', { pid: 1, alive: () => false })).toBe(true)
    const s = store.get('s')!
    expect(s.meta.run).toBeUndefined()
    expect(orphanToolCalls(s.messages)).toEqual([])
    expect(JSON.stringify(s.messages.at(-1))).toContain(INTERRUPTED_RESULT)
    expect(dismissInterrupted(store, 's', { pid: 1, alive: () => false })).toBe(false)
  })
  it('leaves a live process\'s turn and a running turn alone', () => {
    const store = mk(marker())
    expect(dismissInterrupted(store, 's', { pid: 1, alive: () => true })).toBe(false)
    expect(dismissInterrupted(store, 's', { live: true })).toBe(false)
    expect(store.get('s')!.meta.run).toBeDefined()
  })
  it('a marker with nothing pending is just cleared; a healthy chat and unknown id are no-ops', () => {
    const store = mk(marker({ pending: [] }), [result('c1')])
    expect(dismissInterrupted(store, 's', { pid: 1, alive: () => false })).toBe(true)
    expect(store.get('s')!.meta.run).toBeUndefined()
    expect(store.get('s')!.messages).toHaveLength(3)
    expect(dismissInterrupted(mk(undefined, [result('c1')]), 's')).toBe(false)
    expect(dismissInterrupted(mk(), 'nope')).toBe(false)
  })
})

describe('SA-04 recovery note: check before repeating outside actions', () => {
  const push = (id: string, command: string): ModelMessage => ({ role: 'assistant', content: [{ type: 'tool-call', toolCallId: id, toolName: 'Bash', input: { command } }] })
  const crash = (msgs: ModelMessage[]) => {
    const store = new MemorySessionStore()
    const dir = tmp()
    store.create({ id: 'sa4', cwd: dir, model: 'mock', createdAt: new Date().toISOString() })
    store.append('sa4', ...msgs)
    store.updateMeta('sa4', { run: marker({ pid: 999999, userIndex: msgs.findIndex((m) => m.role === 'user') }) })
    return { store, dir }
  }
  const nextTurnNote = async (msgs: ModelMessage[]) => {
    const { store, dir } = crash(msgs)
    const s = createSession({ model: new ScriptedMockModel([{ text: 'checked' }]), cwd: dir, skillDirs: [], store, sessionId: 'sa4' })
    for await (const _ of s.send('continue')) void _
    return JSON.stringify(store.get('sa4')!.messages.find((m, i) => i > 0 && m.role === 'user' && JSON.stringify(m).includes('continue')))
  }

  it('a cut turn that pushed gets the extra note after a fake crash (pid 999999)', async () => {
    const note = await nextTurnNote([{ role: 'user', content: 'ship it' }, push('p1', 'git push origin main'), result('p1', 'Bash'), push('p2', 'npm test')])
    expect(note).toContain(INTERRUPTED_NOTE)
    expect(note).toContain(RECOVERY_CHECK_NOTE)
  })

  it('only local work: the old note alone', async () => {
    const note = await nextTurnNote([{ role: 'user', content: 'fix' }, push('p1', 'npm test')])
    expect(note).toContain(INTERRUPTED_NOTE)
    expect(note).not.toContain(RECOVERY_CHECK_NOTE)
  })

  it('cutTurnWentOutside looks only at the cut turn; sending MCP tools count', () => {
    const before: ModelMessage[] = [{ role: 'user', content: 'old' }, push('o1', 'git push'), result('o1', 'Bash'), { role: 'user', content: 'new' }, push('n1', 'ls')]
    expect(cutTurnWentOutside(before, 3)).toBe(false)
    expect(cutTurnWentOutside(before)).toBe(false)
    expect(cutTurnWentOutside(before, 0)).toBe(true)
    const mcp: ModelMessage = { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'm', toolName: 'mcp__slack__send_message', input: { text: 'hi' } }] }
    expect(cutTurnWentOutside([{ role: 'user', content: 'x' }, mcp])).toBe(true)
  })
})
