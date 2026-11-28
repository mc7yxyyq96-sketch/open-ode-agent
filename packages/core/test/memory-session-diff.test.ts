import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSession, ScriptedMockModel, type AgentEvent, type SessionOptions } from '../src'
import {
  addMemory,
  deleteMemory,
  diffMemorySnapshots,
  loadMemorySessionChanges,
  MEMORY_SESSIONS_MAX,
  memorySessionChangesFor,
  memorySessionsFile,
  memorySnapshot,
  recordMemorySessionChange,
  updateMemory,
} from '../src/memory'

let home: string
let cwd: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-session-diff-'))
  cwd = path.join(home, 'repo')
  fs.mkdirSync(cwd)
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))
const drain = async (events: AsyncIterable<AgentEvent>) => { const out: AgentEvent[] = []; for await (const e of events) out.push(e); return out }
const session = (turns: string[], extra: Partial<SessionOptions> = {}) =>
  createSession({ cwd, home, model: new ScriptedMockModel({ turns: turns.map((text) => [{ text }]) }), memory: true, skillDirs: [], ...extra })

describe('BL-330b memory diff per chat', () => {
  it('real mock-provider chat: a replaced automatic "next step" note shows up as removed (was invisible before)', async () => {
    const s = session(['完成。', '好的。'])
    await drain(s.send('项目约定：使用 pnpm，不用 npm\n下次继续：补上登录边界测试'))
    let log = loadMemorySessionChanges(home)
    expect(log).toHaveLength(1)
    expect(log[0]!.sessionId).toBe(s.id)
    expect(log[0]!.project).toBe(cwd)
    expect(log[0]!.added.map((i) => i.text).sort()).toEqual(['[convention] 使用 pnpm，不用 npm', '[next-step] 补上登录边界测试'])
    expect(log[0]!.added.every((i) => i.auto)).toBe(true)
    await drain(s.send('下次继续：先修购物车价格四舍五入'))
    log = loadMemorySessionChanges(home)
    // same chat: merged; the first next-step was added and replaced within the chat, so it cancels out
    expect(log).toHaveLength(1)
    expect(log[0]!.turns).toBe(2)
    expect(log[0]!.added.map((i) => i.text).sort()).toEqual(['[convention] 使用 pnpm，不用 npm', '[next-step] 先修购物车价格四舍五入'])
    expect(log[0]!.removed).toEqual([])
    // a second chat replacing it again records the removal against that chat
    const s2 = session(['行。'])
    await drain(s2.send('下次继续：写结账页测试'))
    log = loadMemorySessionChanges(home)
    expect(log.map((e) => e.sessionId)).toEqual([s2.id, s.id])
    expect(log[0]!.added.map((i) => i.text)).toEqual(['[next-step] 写结账页测试'])
    expect(log[0]!.removed.map((i) => i.text)).toEqual(['[next-step] 先修购物车价格四舍五入'])
    expect(fs.statSync(memorySessionsFile(home)).mode & 0o777).toBe(0o600)
  })

  it('a turn that changes nothing writes no file; memory off or a sub-agent preamble records nothing', async () => {
    await drain(session(['完成。']).send('你好'))
    expect(fs.existsSync(memorySessionsFile(home))).toBe(false)
    await drain(session(['完成。'], { memory: false }).send('项目约定：使用 pnpm'))
    await drain(session(['完成。'], { agentPreamble: 'sub' } as Partial<SessionOptions>).send('项目约定：使用 yarn'))
    expect(loadMemorySessionChanges(home)).toEqual([])
  })

  it('diff: added / removed / edited (text only), merges across turns, add+remove cancels, edit keeps first before', () => {
    const a = addMemory(home, { text: 'likes tea', scope: 'user', source: 'user' }).memory
    const b = addMemory(home, { text: 'uses tabs', scope: 'project', cwd, source: 'user' }).memory
    let before = memorySnapshot(home)
    updateMemory(home, a.id, { text: 'likes green tea' })
    updateMemory(home, b.id, { pinned: true })
    const c = addMemory(home, { text: 'cats', scope: 'user', source: 'agent' }).memory
    let d = diffMemorySnapshots(before, memorySnapshot(home))
    expect(d.added.map((i) => i.id)).toEqual([c.id])
    expect(d.edited).toEqual([{ id: a.id, text: 'likes green tea', scope: 'user', before: 'likes tea' }])
    expect(d.removed).toEqual([])
    recordMemorySessionChange(home, { sessionId: 'x', diff: d })
    before = memorySnapshot(home)
    updateMemory(home, a.id, { text: 'likes oolong' })
    deleteMemory(home, c.id)
    deleteMemory(home, b.id)
    recordMemorySessionChange(home, { sessionId: 'x', diff: diffMemorySnapshots(before, memorySnapshot(home)) })
    const [e] = loadMemorySessionChanges(home)
    expect(e!.turns).toBe(2)
    expect(e!.added).toEqual([])
    expect(e!.edited).toEqual([{ id: a.id, text: 'likes oolong', scope: 'user', before: 'likes tea' }])
    expect(e!.removed.map((i) => i.text)).toEqual(['uses tabs'])
    // editing back to the original text drops the edit; restore of the removed one cancels the removal
    before = memorySnapshot(home)
    updateMemory(home, a.id, { text: 'likes tea' })
    recordMemorySessionChange(home, { sessionId: 'x', diff: diffMemorySnapshots(before, memorySnapshot(home)) })
    expect(loadMemorySessionChanges(home)[0]!.edited).toEqual([])
  })

  it('caps chats and items, clips long text, filters by cwd, survives a broken file', () => {
    const item = (i: number, scope: 'user' | 'project' = 'user', project?: string) => ({ id: `m${i}`, text: 'x'.repeat(400), scope, ...(project ? { project } : {}) })
    for (let i = 0; i < MEMORY_SESSIONS_MAX + 3; i++)
      recordMemorySessionChange(home, { sessionId: `s${i}`, at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), diff: diffMemorySnapshots(new Map(), new Map([[`m${i}`, item(i)]])) })
    const log = loadMemorySessionChanges(home)
    expect(log).toHaveLength(MEMORY_SESSIONS_MAX)
    expect(log[0]!.sessionId).toBe(`s${MEMORY_SESSIONS_MAX + 2}`)
    expect(log[0]!.added[0]!.text.length).toBe(300)
    const many = new Map(Array.from({ length: 30 }, (_, i) => [`p${i}`, item(i, 'project', cwd)] as const))
    recordMemorySessionChange(home, { sessionId: 'big', diff: diffMemorySnapshots(new Map(), many) })
    const big = loadMemorySessionChanges(home).find((e) => e.sessionId === 'big')!
    expect(big.added).toHaveLength(20)
    expect(memorySessionChangesFor([big], path.join(home, 'other'))).toEqual([])
    expect(memorySessionChangesFor([big], path.join(cwd, 'src'))).toHaveLength(1)
    fs.writeFileSync(memorySessionsFile(home), '{not json')
    expect(loadMemorySessionChanges(home)).toEqual([])
  })
})
