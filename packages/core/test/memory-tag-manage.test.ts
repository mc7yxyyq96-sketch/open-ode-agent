import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { addMemory, loadMemories, MemoryError, removeMemoryTag, renameMemoryTag, restoreMemoryTags } from '../src'

// BL-173: rename / merge / remove a tag on every memory, with Undo
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-tags-'))
  dirs.push(d)
  return d
}
const tagsOf = (home: string) => Object.fromEntries(loadMemories(home).map((m) => [m.text, m.tags ?? []]))
const now = new Date('2026-10-31T23:00:00.000Z')

describe('memory tag rename / merge / remove (BL-173)', () => {
  it('renames in place, merges into an existing tag, and Undo puts tags and times back', () => {
    const home = tmp()
    addMemory(home, { text: 'Prefer pnpm', source: 'user', tags: ['tooling', 'ci'] })
    addMemory(home, { text: 'Vitest only', source: 'user', tags: ['tests', 'tooling'] })
    addMemory(home, { text: 'Cents', source: 'user', tags: ['data'] })
    const orig = loadMemories(home)

    const r = renameMemoryTag(home, ' Tooling ', 'Dev Tools', now)
    expect(r).toMatchObject({ changed: 2, merged: 0, to: 'dev-tools' })
    expect(tagsOf(home)).toEqual({ 'Prefer pnpm': ['dev-tools', 'ci'], 'Vitest only': ['tests', 'dev-tools'], Cents: ['data'] })
    expect(loadMemories(home).find((m) => m.text === 'Prefer pnpm')!.updatedAt).toBe(now.toISOString())

    expect(restoreMemoryTags(home, r.before)).toEqual({ restored: 2 })
    expect(loadMemories(home)).toEqual(orig)

    const m = renameMemoryTag(home, 'tooling', 'tests', now)
    expect(m).toMatchObject({ changed: 2, merged: 1, to: 'tests' })
    expect(tagsOf(home)).toEqual({ 'Prefer pnpm': ['tests', 'ci'], 'Vitest only': ['tests'], Cents: ['data'] })
    restoreMemoryTags(home, m.before)
    expect(loadMemories(home)).toEqual(orig)
  })

  it('removes a tag everywhere (memories stay) and refuses bad input', () => {
    const home = tmp()
    addMemory(home, { text: 'Cents', source: 'user', tags: ['data'] })
    addMemory(home, { text: 'Keys', source: 'user', tags: ['data', 'db'] })
    const r = removeMemoryTag(home, 'data', now)
    expect(r).toMatchObject({ changed: 2, merged: 0, to: '' })
    expect(tagsOf(home)).toEqual({ Cents: [], Keys: ['db'] })
    expect(loadMemories(home).find((x) => x.text === 'Cents')!.tags).toBeUndefined()
    expect(loadMemories(home)).toHaveLength(2)
    restoreMemoryTags(home, r.before)
    expect(tagsOf(home)).toEqual({ Cents: ['data'], Keys: ['data', 'db'] })

    expect(() => renameMemoryTag(home, 'nope', 'x')).toThrowError(MemoryError)
    expect(() => renameMemoryTag(home, 'nope', 'x')).toThrow('#nope')
    expect(() => renameMemoryTag(home, '', 'x')).toThrow('which tag')
    expect(() => renameMemoryTag(home, 'db', 'x'.repeat(33))).toThrow('32')
    expect(() => renameMemoryTag(home, 'db', 'a,b')).toThrow('commas')
    expect(renameMemoryTag(home, 'db', 'DB')).toEqual({ changed: 0, merged: 0, to: 'db', before: [] })
    // a forgotten memory in the snapshot is just skipped
    expect(restoreMemoryTags(home, [{ id: 'mem_gone', tags: ['x'] }])).toEqual({ restored: 0 })
  })
})
