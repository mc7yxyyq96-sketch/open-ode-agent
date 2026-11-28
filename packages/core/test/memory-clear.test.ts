import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { addMemory, forgetMemories, loadMemories, restoreMemories, updateMemory } from '../src'

// BL-175: forget several memories at once and put them all back (Undo for the Memory page's "Clear…")
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-clear-'))
  dirs.push(d)
  return d
}

describe('bulk forget + restore (BL-175)', () => {
  it('forgets only the given ids and restores them exactly, once', () => {
    const home = tmp()
    const a = addMemory(home, { text: 'Prefer pnpm', source: 'user', tags: ['tooling'] }).memory
    const b = addMemory(home, { text: 'Vitest only', source: 'agent' }).memory
    const c = addMemory(home, { text: 'Prices in cents', source: 'user' }).memory
    updateMemory(home, a.id, { pinned: true })
    const orig = loadMemories(home)

    expect(forgetMemories(home, [])).toEqual([])
    const gone = forgetMemories(home, [a.id, c.id, 'mem_nope'])
    expect(gone.map((m) => m.id).sort()).toEqual([a.id, c.id].sort())
    expect(gone.find((m) => m.id === a.id)).toMatchObject({ pinned: true, tags: ['tooling'] })
    expect(loadMemories(home).map((m) => m.id)).toEqual([b.id])

    expect(restoreMemories(home, gone)).toEqual({ restored: 2, duplicates: 0, failed: [] })
    const back = loadMemories(home)
    for (const m of orig) expect(back.find((x) => x.id === m.id)).toEqual(m)
    // a second Undo adds nothing twice
    expect(restoreMemories(home, gone)).toEqual({ restored: 0, duplicates: 2, failed: [] })
    expect(loadMemories(home)).toHaveLength(3)
  })

  it('lists what could not come back instead of stopping', () => {
    const home = tmp()
    const a = addMemory(home, { text: 'Keep lines short', source: 'user' }).memory
    const gone = forgetMemories(home, [a.id])
    const bad = { ...a, id: 'mem_bad', text: 'api key sk-abcdefghijklmnopqrstuvwxyz0123456789' }
    const r = restoreMemories(home, [bad, ...gone])
    expect(r.restored).toBe(1)
    expect(r.failed).toHaveLength(1)
    expect(r.failed[0]).toMatch(/^api key/)
  })
})
