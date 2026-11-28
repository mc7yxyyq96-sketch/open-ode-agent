import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addMemory, exportMemories, importMemories, loadMemories, memoriesFor, memoriesMarkdown, parseMemoryImport } from '../src/memory'

// BL-MODE-7 + BL-166: a memory kept to Assistant (life memory) or Coding chats stays kept there after export → import
// (moving to a new computer, restoring a backup). Before, `space` was dropped and every such memory reached every chat.
let from: string
let to: string
let proj: string
beforeEach(() => {
  from = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-space-from-'))
  to = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-space-to-'))
  proj = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-space-proj-'))
})
afterEach(() => {
  for (const d of [from, to, proj]) fs.rmSync(d, { recursive: true, force: true })
})
const now = new Date('2026-11-12T20:00:00Z')
const seed = () => {
  addMemory(from, { text: 'My daughter is allergic to peanuts', space: 'assistant' })
  addMemory(from, { text: 'Always run the linter before a commit', space: 'coding' })
  addMemory(from, { text: 'Answer in Chinese' })
  addMemory(from, { text: 'This repo uses pnpm', scope: 'project', cwd: proj })
}
const where = (home: string) => Object.fromEntries(loadMemories(home).map((m) => [m.text, m.scope === 'project' ? 'project' : (m.space ?? 'both')]))
const expected = { 'My daughter is allergic to peanuts': 'assistant', 'Always run the linter before a commit': 'coding', 'Answer in Chinese': 'both', 'This repo uses pnpm': 'project' }

describe('memory import keeps Assistant / Coding chats (space)', () => {
  it('a JSON export imported on another computer keeps each memory to its kind of chat', () => {
    seed()
    const r = importMemories(to, JSON.stringify(exportMemories(from, now)), { now })
    expect(r.added).toHaveLength(4)
    expect(where(to)).toEqual(expected)
    // the life memory does not show up in a Coding chat, the coding habit not in an Assistant chat
    expect(memoriesFor(to, proj, 'coding').map((m) => m.text)).not.toContain('My daughter is allergic to peanuts')
    expect(memoriesFor(to, proj, 'assistant').map((m) => m.text)).not.toContain('Always run the linter before a commit')
  })

  it('a Markdown export writes Assistant chats / Coding chats sections and imports them back the same', () => {
    seed()
    const md = memoriesMarkdown(loadMemories(from), { now })
    expect(md).toContain('## Everywhere\n\n- Answer in Chinese\n')
    expect(md).toContain('## Assistant chats\n\n- My daughter is allergic to peanuts\n')
    expect(md).toContain('## Coding chats\n\n- Always run the linter before a commit\n')
    expect(md).not.toMatch(/## Everywhere\n\n[^#]*peanuts/)
    importMemories(to, md, { now })
    expect(where(to)).toEqual(expected)
  })

  it('reads the Chinese section names too, and a section after it resets the space', () => {
    const md = ['## 助手对话', '- 每周五晚上去健身房', '## 编程对话', '- 提交前先跑测试', '## 所有地方', '- 回答用中文'].join('\n')
    const p = parseMemoryImport(md)
    expect(p.entries.map((e) => [e.text, e.space ?? 'both'])).toEqual([
      ['每周五晚上去健身房', 'assistant'],
      ['提交前先跑测试', 'coding'],
      ['回答用中文', 'both'],
    ])
  })

  it('a memory imported as a project memory gets no space; forcing "everywhere" keeps it', () => {
    seed()
    const text = JSON.stringify(exportMemories(from, now))
    importMemories(to, text, { scope: 'project', cwd: proj, now })
    expect(loadMemories(to).every((m) => m.scope === 'project' && m.space === undefined)).toBe(true)
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-space-other-'))
    try {
      importMemories(other, text, { scope: 'user', now })
      expect(Object.fromEntries(loadMemories(other).map((m) => [m.text, m.space ?? 'both']))).toMatchObject({ 'My daughter is allergic to peanuts': 'assistant', 'This repo uses pnpm': 'both' })
    } finally {
      fs.rmSync(other, { recursive: true, force: true })
    }
  })

  it('older files and a wrong space value import as before (both kinds of chat)', () => {
    const r = importMemories(to, JSON.stringify([{ text: 'Likes tea', space: 'kitchen' }, { text: 'Uses vim', scope: 'project', project: proj, space: 'coding' }]), { now })
    expect(r.added.map((m) => [m.text, m.space ?? 'both'])).toEqual([
      ['Likes tea', 'both'],
      ['Uses vim', 'both'],
    ])
    const md = importMemories(from, '# notes\n## Everywhere\n- Plain one\n', { now })
    expect(md.added[0]!.space).toBeUndefined()
  })
})
