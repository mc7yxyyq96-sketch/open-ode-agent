// BL-115a: auto-learned memory suggestions, Recall, pinning and the layered prompt (mock model only)
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  acceptMemoryCandidate,
  addMemory,
  clearMemoryCandidates,
  createSession,
  exportMemories,
  extractMemorySuggestions,
  listMemoryCandidates,
  loadMemories,
  loadMemoryFile,
  loadSettings,
  memoryFile,
  memoryPrompt,
  memorySimilarity,
  memoryTokens,
  MEMORY_PROMPT_SHOWN,
  NO_REMEMBER,
  promptMemories,
  RECALL_TOOL,
  recallMemories,
  rejectMemoryCandidate,
  saveMemorySetting,
  ScriptedMockModel,
  suggestMemories,
  updateMemory,
  type AgentEvent,
} from '../src'

let home: string
let proj: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-learn-home-'))
  proj = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-learn-proj-'))
})
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(proj, { recursive: true, force: true })
})

async function drain(it: AsyncIterable<AgentEvent>) {
  const out: AgentEvent[] = []
  for await (const e of it) out.push(e)
  return out
}

describe('memory text matching', () => {
  it('tokenizes English words and Chinese bigrams', () => {
    expect(memoryTokens('Always use the Tabs')).toEqual(['tab'])
    expect(memoryTokens('用中文回答')).toEqual(['用中', '中文', '文回', '回答'])
    expect(memorySimilarity('I prefer tabs over spaces', 'prefer tabs over spaces')).toBeGreaterThan(0.6)
    expect(memorySimilarity('use pnpm', 'answer in Chinese')).toBe(0)
  })
})

describe('extractMemorySuggestions', () => {
  it('finds lasting preferences and facts in English', () => {
    const r = extractMemorySuggestions('From now on I prefer tabs over spaces. Always explain the plan before editing. Fix the bug in parser.ts.')
    expect(r.map((x) => x.text)).toEqual(['From now on I prefer tabs over spaces', 'Always explain the plan before editing'])
    expect(r[0]).toMatchObject({ kind: 'preference', confidence: 0.8, project: false })
    expect(r[1].confidence).toBe(0.7)
    const f = extractMemorySuggestions('btw, we use Vitest and pnpm in this repo.')
    expect(f).toEqual([{ text: 'We use Vitest and pnpm in this repo', kind: 'fact', confidence: 0.5, project: true }])
  })

  it('finds them in Chinese', () => {
    const r = extractMemorySuggestions('以后都用 Tab 缩进，不要用空格。改代码之前一定要先说明计划。我是前端开发。')
    expect(r.map((x) => x.text)).toContain('以后都用 Tab 缩进，不要用空格')
    expect(r.find((x) => x.text === '我是前端开发')).toMatchObject({ kind: 'fact' })
    expect(extractMemorySuggestions('这个项目使用 pnpm 和 Vitest')[0]).toMatchObject({ project: true })
  })

  it('skips questions, one-offs, code, short text and secrets', () => {
    expect(extractMemorySuggestions('Should I always use tabs?')).toEqual([])
    expect(extractMemorySuggestions('For now, always use tabs in this file.')).toEqual([])
    expect(extractMemorySuggestions('这次先用空格吧，以后再说')).toEqual([])
    expect(extractMemorySuggestions('```\n// always use tabs from now on\n```')).toEqual([])
    expect(extractMemorySuggestions('Always.')).toEqual([])
    expect(extractMemorySuggestions('From now on always use the token sk-proj-abcdefghijklmnopqrstuvwx1234')).toEqual([])
    expect(extractMemorySuggestions('Please refactor the payment module and add tests')).toEqual([])
  })

  it('"don\'t remember this" opts the whole message out', () => {
    expect(NO_REMEMBER.test("I prefer tabs, but don't remember this")).toBe(true)
    expect(extractMemorySuggestions("From now on I prefer tabs. Don't remember this though.")).toEqual([])
    expect(extractMemorySuggestions('以后都用 Tab 缩进，这个不要记住')).toEqual([])
    expect(extractMemorySuggestions('Off the record: I always use vim')).toEqual([])
  })

  it('caps at three per message and drops near-duplicates', () => {
    const r = extractMemorySuggestions('Always use pnpm. Always use pnpm please. Never use npm. I prefer short answers. I like dark mode. I hate emojis in commits.')
    expect(r.length).toBe(3)
    expect(r.filter((x) => /pnpm/.test(x.text)).length).toBe(1)
  })
})

describe('suggestMemories / accept / reject', () => {
  it('stores suggestions, bumps a repeated idea from another chat, and accepts into a learned memory', () => {
    const a = suggestMemories(home, { message: 'From now on I prefer tabs over spaces.', cwd: proj, sessionId: 's1' })
    expect(a).toHaveLength(1)
    expect(a[0]).toMatchObject({ created: true, candidate: { scope: 'user', seen: 1, confidence: 0.8, sessionId: 's1' } })
    // same chat repeating itself: not new evidence
    expect(suggestMemories(home, { message: 'From now on I prefer tabs over spaces!', cwd: proj, sessionId: 's1' })).toEqual([])
    const b = suggestMemories(home, { message: 'I prefer tabs over spaces from now on.', cwd: proj, sessionId: 's2' })
    expect(b[0]).toMatchObject({ created: false, candidate: { id: a[0].candidate.id, seen: 2, confidence: 0.95 } })
    expect(listMemoryCandidates(home)).toHaveLength(1)
    // nothing is in the memory list (or a prompt) until accepted
    expect(loadMemories(home)).toEqual([])
    const r = acceptMemoryCandidate(home, a[0].candidate.id, { text: 'Prefer tabs over spaces' })
    expect(r.memory).toMatchObject({ text: 'Prefer tabs over spaces', scope: 'user', source: 'learned', sessionId: 's2' })
    expect(listMemoryCandidates(home)).toEqual([])
    // already a memory: not suggested again
    expect(suggestMemories(home, { message: 'From now on I prefer tabs over spaces.', cwd: proj, sessionId: 's3' })).toEqual([])
  })

  it('project facts are scoped to the folder', () => {
    const [c] = suggestMemories(home, { message: 'This repo uses Vitest for tests.', cwd: proj })
    expect(c.candidate).toMatchObject({ scope: 'project', project: path.resolve(proj) })
    const { memory } = acceptMemoryCandidate(home, c.candidate.id)
    expect(memory).toMatchObject({ scope: 'project', project: path.resolve(proj) })
  })

  it('rejected ideas are not suggested again; clear drops the rest', () => {
    const [c] = suggestMemories(home, { message: 'Always write commit messages in English.', cwd: proj })
    expect(rejectMemoryCandidate(home, c.candidate.id)).toBe(true)
    expect(rejectMemoryCandidate(home, c.candidate.id)).toBe(false)
    expect(suggestMemories(home, { message: 'Always write commit messages in English.', cwd: proj })).toEqual([])
    suggestMemories(home, { message: 'I prefer short answers. 以后都用中文回答。', cwd: proj })
    expect(listMemoryCandidates(home)).toHaveLength(2)
    expect(clearMemoryCandidates(home)).toBe(2)
    expect(listMemoryCandidates(home)).toEqual([])
    expect(() => acceptMemoryCandidate(home, 'cand_nope')).toThrow(/No such suggestion/)
  })

  it('keeps the memory file readable by older builds and private', () => {
    addMemory(home, { text: 'Answer tersely' })
    suggestMemories(home, { message: 'I prefer short answers.', cwd: proj })
    const raw = JSON.parse(fs.readFileSync(memoryFile(home), 'utf8'))
    expect(raw.memories[0].text).toBe('Answer tersely')
    expect(raw.candidates).toHaveLength(1)
    if (process.platform !== 'win32') expect(fs.statSync(memoryFile(home)).mode & 0o777).toBe(0o600)
    // editing memories keeps suggestions
    updateMemory(home, raw.memories[0].id, { text: 'Answer very tersely' })
    expect(loadMemoryFile(home).candidates).toHaveLength(1)
    const ex = exportMemories(home, new Date('2026-10-30T12:00:00Z'))
    expect(ex).toMatchObject({ exportedAt: '2026-10-30T12:00:00.000Z', memories: [{ text: 'Answer very tersely' }], candidates: [{ text: 'I prefer short answers' }] })
  })
})

describe('pinning, Recall and the layered prompt', () => {
  it('pins without changing the edit time; tags are cleaned', () => {
    const { memory } = addMemory(home, { text: 'Use pnpm', tags: ['Package Manager', 'pnpm', 'pnpm'] })
    expect(memory.tags).toEqual(['package-manager', 'pnpm'])
    const p = updateMemory(home, memory.id, { pinned: true })
    expect(p).toMatchObject({ pinned: true })
    expect(p.updatedAt).toBeUndefined()
    expect(updateMemory(home, memory.id, { pinned: false }).pinned).toBeUndefined()
  })

  it('ranks by rare words, tags, pins; CJK works', () => {
    const items = [
      addMemory(home, { text: 'Use pnpm, never npm' }).memory,
      addMemory(home, { text: 'Write commit messages in English, imperative mood', tags: ['git'] }).memory,
      addMemory(home, { text: '回答时使用简体中文' }).memory,
      addMemory(home, { text: 'Use tabs for indentation in TypeScript files' }).memory,
    ]
    expect(recallMemories(items, 'commit message style')[0].memory.text).toMatch(/commit/)
    expect(recallMemories(items, '', { tag: 'git' })).toHaveLength(1)
    expect(recallMemories(items, '中文 回答')[0].memory.text).toBe('回答时使用简体中文')
    expect(recallMemories(items, 'kubernetes')).toEqual([])
    expect(recallMemories(items, 'use', { limit: 1 }).length).toBeLessThanOrEqual(1)
  })

  it('shows everything when few; else pinned + most used, with a Recall hint', () => {
    const now = new Date('2026-01-01T00:00:00Z')
    const items = Array.from({ length: MEMORY_PROMPT_SHOWN + 5 }, (_, i) => ({ id: `m${i}`, text: `memory number ${i}`, scope: 'user' as const, source: 'user' as const, createdAt: now.toISOString(), ...(i === 0 ? { pinned: true } : {}), ...(i === 1 ? { uses: 9 } : {}) }))
    expect(promptMemories(items.slice(0, 5)).hidden).toBe(0)
    const { shown, hidden } = promptMemories(items)
    expect(shown).toHaveLength(MEMORY_PROMPT_SHOWN)
    expect(hidden).toBe(5)
    expect(shown.map((m) => m.id)).toContain('m0')
    expect(shown.map((m) => m.id)).toContain('m1')
    const text = memoryPrompt(items, { tool: true, recall: true })
    expect(text).toContain(`5 more saved memories are not listed here. Call ${RECALL_TOOL}`)
    expect(memoryPrompt(items, { tool: true })).not.toContain(RECALL_TOOL)
  })

  it('the Recall tool searches, counts uses, and needs no approval', async () => {
    addMemory(home, { text: 'Write commit messages in English' })
    addMemory(home, { text: 'Use pnpm in this repo', scope: 'project', cwd: proj })
    const model = new ScriptedMockModel({ turns: [[{ toolCalls: [{ name: RECALL_TOOL, input: { query: 'commit messages' } }] }, { text: 'ok' }]] })
    const s = createSession({ model, cwd: proj, home, skillDirs: [], mode: 'default', memory: true, memoryAutoLearn: false })
    expect(s.tools.get(RECALL_TOOL)).toBeTruthy()
    const ev = await drain(s.send('how do I write commits'))
    expect(ev.some((e) => e.type === 'permission.request')).toBe(false)
    const r = ev.find((e) => e.type === 'tool.result') as any
    expect(r.output).toMatch(/Write commit messages in English/)
    expect(loadMemories(home).find((m) => m.text.startsWith('Write commit'))).toMatchObject({ uses: 1 })
    expect(ev.some((e) => e.type === 'memory.suggested')).toBe(false)
  })
})

describe('auto-learn in a session', () => {
  const say = () => new ScriptedMockModel({ turns: [[{ text: 'Got it.' }], [{ text: 'Sure.' }], [{ text: 'ok' }]] })

  it('suggests at the end of a good turn, before done; never in the prompt until accepted', async () => {
    const s = createSession({ model: say(), cwd: proj, home, skillDirs: [], mode: 'default', memory: true })
    const ev = await drain(s.send('From now on I prefer tabs over spaces.'))
    const i = ev.findIndex((e) => e.type === 'memory.suggested')
    expect(i).toBeGreaterThan(-1)
    expect(ev[i + 1]?.type).toBe('done')
    expect((ev[i] as any).items).toEqual([expect.objectContaining({ text: 'From now on I prefer tabs over spaces', scope: 'user', kind: 'preference', created: true, seen: 1 })])
    await drain(s.send('next'))
    expect(s.system.text).not.toContain('tabs over spaces')
    // remember:false and "don't remember this" opt out
    const ev2 = await drain(s.send('I always want short answers.', { remember: false }))
    expect(ev2.some((e) => e.type === 'memory.suggested')).toBe(false)
    expect(listMemoryCandidates(home)).toHaveLength(1)
  })

  it('off when memory is off, auto-learn is off, or the message opts out', async () => {
    const off = createSession({ model: say(), cwd: proj, home, skillDirs: [], mode: 'default', memory: false })
    expect((await drain(off.send('From now on I prefer tabs over spaces.'))).some((e) => e.type === 'memory.suggested')).toBe(false)
    expect(off.tools.get(RECALL_TOOL)).toBeUndefined()
    const noLearn = createSession({ model: say(), cwd: proj, home, skillDirs: [], mode: 'default', memory: true, memoryAutoLearn: false })
    expect((await drain(noLearn.send('From now on I prefer tabs over spaces.'))).some((e) => e.type === 'memory.suggested')).toBe(false)
    const optOut = createSession({ model: say(), cwd: proj, home, skillDirs: [], mode: 'default', memory: true })
    expect((await drain(optOut.send("From now on I prefer tabs. Don't remember this."))).some((e) => e.type === 'memory.suggested')).toBe(false)
    expect(listMemoryCandidates(home)).toEqual([])
  })

  it('memory.autoLearn is a user setting next to memory.enabled', () => {
    saveMemorySetting(home, { autoLearn: false })
    expect(loadSettings(home, home).memory).toMatchObject({ autoLearn: false })
    saveMemorySetting(home, { enabled: false })
    expect(loadSettings(home, home).memory).toMatchObject({ enabled: false, autoLearn: false })
  })
})
