import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  addMemory,
  deleteMemory,
  loadMemories,
  memoryTagChangePlan,
  memoryTagTally,
  memoryUndoFile,
  memoryUndoSummary,
  restoreMemoryTags,
  settleMemoryUndo,
  updateMemory,
  readMemoryUndo,
  renameMemoryTag,
  saveMemoryUndo,
  undoMemoryChange,
} from '../src'

// BL-174: the last terminal memory change, kept for `agent memory undo`
let home: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-mem-undo-'))
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))
const at = new Date('2026-10-31T20:00:00Z')

describe('memory undo', () => {
  it('puts forgotten memories back exactly, once, and only within 24 hours', () => {
    const a = addMemory(home, { text: 'Prefer tabs', scope: 'user', pinned: true, tags: ['style'] }).memory
    const b = addMemory(home, { text: 'Use vitest', scope: 'user' }).memory
    deleteMemory(home, a.id)
    deleteMemory(home, b.id)
    saveMemoryUndo(home, { kind: 'forget', at: at.toISOString(), items: [a, b] })
    expect(fs.statSync(memoryUndoFile(home)).mode & 0o777).toBe(0o600)
    expect(readMemoryUndo(home, new Date(at.getTime() + 3_600_000))).toMatchObject({ kind: 'forget' })
    // b comes back by hand first → counted as already there
    addMemory(home, { text: 'Use vitest', scope: 'user' })
    const r = undoMemoryChange(home, new Date(at.getTime() + 60_000))!
    expect(r).toMatchObject({ restored: 1, duplicates: 1, failed: [] })
    expect(loadMemories(home).find((m) => m.id === a.id)).toMatchObject({ pinned: true, tags: ['style'], text: 'Prefer tabs' })
    expect(loadMemories(home)).toHaveLength(2)
    // used up
    expect(undoMemoryChange(home, at)).toBeUndefined()
    expect(fs.existsSync(memoryUndoFile(home))).toBe(false)
    // too old → dropped
    saveMemoryUndo(home, { kind: 'forget', at: at.toISOString(), items: [a] })
    expect(readMemoryUndo(home, new Date(at.getTime() + 25 * 3_600_000))).toBeUndefined()
    expect(fs.existsSync(memoryUndoFile(home))).toBe(false)
    // broken file → nothing, and it is removed; empty entries are not saved
    fs.writeFileSync(memoryUndoFile(home), '{"kind":"forget","at":"x"}')
    expect(readMemoryUndo(home, at)).toBeUndefined()
    saveMemoryUndo(home, { kind: 'forget', at: at.toISOString(), items: [] })
    expect(fs.existsSync(memoryUndoFile(home))).toBe(false)
  })

  it('undoes a tag change and plans/tallies tags', () => {
    addMemory(home, { text: 'one', scope: 'user', tags: ['tests', 'ci'] })
    addMemory(home, { text: 'two', scope: 'user', tags: ['tests', 'testing'] })
    addMemory(home, { text: 'three', scope: 'user', tags: ['testing'] })
    const items = loadMemories(home)
    expect(memoryTagTally(items)).toEqual([
      { tag: 'testing', count: 2 },
      { tag: 'tests', count: 2 },
      { tag: 'ci', count: 1 },
    ])
    expect(memoryTagChangePlan(items, '#Tests', 'testing')).toEqual({ from: 'tests', to: 'testing', action: 'merge', count: 2, both: 1 })
    expect(memoryTagChangePlan(items, 'ci', 'build')).toMatchObject({ action: 'rename', count: 1 })
    expect(memoryTagChangePlan(items, 'ci', '')).toMatchObject({ action: 'remove' })
    expect(memoryTagChangePlan(items, 'ci', 'CI')).toMatchObject({ action: 'same' })
    expect(memoryTagChangePlan(items, 'nope', 'x')).toMatchObject({ action: 'missing', count: 0 })
    const r = renameMemoryTag(home, 'tests', 'testing', at)
    saveMemoryUndo(home, { kind: 'tags', at: at.toISOString(), action: 'merge', from: 'tests', to: 'testing', before: r.before })
    expect(memoryTagTally(loadMemories(home))).toEqual([
      { tag: 'testing', count: 3 },
      { tag: 'ci', count: 1 },
    ])
    expect(undoMemoryChange(home, at)).toMatchObject({ restored: 2, entry: { kind: 'tags', action: 'merge' } })
    expect(loadMemories(home).map((m) => m.tags)).toEqual([['tests', 'ci'], ['tests', 'testing'], ['testing']])
  })
})

// BL-178: one journal for the terminal and the app
describe('memory undo: where it was made, settling and the summary', () => {
  it('keeps a known `via`, drops an unknown one, and summarises without paths', () => {
    const a = addMemory(home, { text: 'Prefer tabs', scope: 'user' }).memory
    saveMemoryUndo(home, { kind: 'forget', at: at.toISOString(), items: [a], via: 'app' })
    const e = readMemoryUndo(home, at)!
    expect(e.via).toBe('app')
    expect(memoryUndoSummary(e)).toEqual({ kind: 'forget', count: 1, preview: ['Prefer tabs'], at: at.toISOString(), expiresAt: '2026-11-01T20:00:00.000Z', via: 'app' })
    const raw = JSON.parse(fs.readFileSync(memoryUndoFile(home), 'utf8'))
    fs.writeFileSync(memoryUndoFile(home), JSON.stringify({ ...raw, via: 'somewhere' }))
    expect(readMemoryUndo(home, at)!.via).toBeUndefined()
    expect(memoryUndoSummary(readMemoryUndo(home, at)!).via).toBe('terminal')
    const long = 'x'.repeat(200)
    expect(memoryUndoSummary({ kind: 'edit', at: at.toISOString(), before: { ...a, text: long } }).preview[0]).toHaveLength(120)
  })

  it('settles a tag change once the tags are back, and an edit once the memory is as it was', () => {
    const a = addMemory(home, { text: 'Lint first', scope: 'user', tags: ['lint'] }).memory
    const r = renameMemoryTag(home, 'lint', 'checks', at)
    saveMemoryUndo(home, { kind: 'tags', at: at.toISOString(), action: 'rename', from: 'lint', to: 'checks', before: r.before, via: 'app' })
    const s = memoryUndoSummary(readMemoryUndo(home, at)!, new Map([[a.id, a.text]]))
    expect(s).toMatchObject({ kind: 'tags', action: 'rename', from: 'lint', to: 'checks', count: 1, preview: ['Lint first'] })
    expect(settleMemoryUndo(home, loadMemories(home), at)).toBe(false)
    restoreMemoryTags(home, r.before)
    expect(settleMemoryUndo(home, loadMemories(home), at)).toBe(true)
    expect(readMemoryUndo(home, at)).toBeUndefined()
    const was = loadMemories(home)[0]!
    updateMemory(home, a.id, { text: 'Lint and format first' })
    saveMemoryUndo(home, { kind: 'edit', at: at.toISOString(), before: was })
    expect(settleMemoryUndo(home, loadMemories(home), at)).toBe(false)
    updateMemory(home, a.id, { text: 'Lint first' })
    expect(settleMemoryUndo(home, loadMemories(home), at)).toBe(true)
  })
})
