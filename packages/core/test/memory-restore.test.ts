import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { addMemory, deleteMemory, loadMemories, MemoryError, restoreMemory, updateMemory } from '../src'

// BL-167: Undo for Forget puts the memory back exactly as it was
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-restore-'))
  dirs.push(d)
  return d
}

describe('restoreMemory (BL-167)', () => {
  it('brings a forgotten memory back with its id, tags, pin, source and use count', () => {
    const home = tmp()
    const { memory } = addMemory(home, { text: 'Prefer pnpm', source: 'agent', tags: ['tooling'], pinned: true })
    const before = { ...updateMemory(home, memory.id, { tags: ['tooling', 'ci'] }), uses: 3, lastUsedAt: '2026-10-31T10:00:00.000Z' }
    expect(deleteMemory(home, memory.id)).toBe(true)
    const r = restoreMemory(home, before)
    expect(r.duplicate).toBe(false)
    expect(loadMemories(home)).toEqual([before])
    // twice = no second copy
    expect(restoreMemory(home, before).duplicate).toBe(true)
    expect(loadMemories(home)).toHaveLength(1)
  })

  it('keeps project memories in their folder; refuses secrets, bad ids and missing folders', () => {
    const home = tmp()
    const proj = tmp()
    const { memory } = addMemory(home, { text: 'Prices are in cents', scope: 'project', cwd: proj })
    deleteMemory(home, memory.id)
    expect(restoreMemory(home, memory).memory).toMatchObject({ scope: 'project', project: path.resolve(proj) })
    expect(() => restoreMemory(home, { ...memory, id: 'mem_x2', text: 'token sk-abcdefghijklmnop1234567890' })).toThrow(MemoryError)
    expect(() => restoreMemory(home, { ...memory, id: '../evil' })).toThrow(/valid id/)
    expect(() => restoreMemory(home, { ...memory, id: 'mem_x3', text: 'Other', project: undefined })).toThrow(/project folder/)
    // same text in the same place under another id counts as already there
    expect(restoreMemory(home, { ...memory, id: 'mem_x4' }).duplicate).toBe(true)
  })
})
