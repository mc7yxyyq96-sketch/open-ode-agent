import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addMemory, loadMemories, memoryClearPlan, memoryLastTouched, parseMemoryAge, revertMemoryEdit, saveMemoryUndo, undoMemoryChange, updateMemory, type MemoryItem } from '../src'

// BL-176: which memories `agent memory clear` takes; undo for `agent memory edit`
let home: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-mem-plan-'))
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))
const now = new Date('2026-10-31T20:00:00Z')
const day = 86_400_000
const item = (id: string, o: Partial<MemoryItem>): MemoryItem => ({ id, text: id, scope: 'user', source: 'user', createdAt: new Date(now.getTime() - 400 * day).toISOString(), ...o })

describe('memory clear plan', () => {
  it('parses ages', () => {
    expect(parseMemoryAge('30')).toBe(30)
    expect(parseMemoryAge('30d')).toBe(30)
    expect(parseMemoryAge('2w')).toBe(14)
    expect(parseMemoryAge('6m')).toBe(180)
    expect(parseMemoryAge('1Y')).toBe(365)
    expect(parseMemoryAge('3个月')).toBe(90)
    expect(parseMemoryAge('10天')).toBe(10)
    for (const bad of ['', '0d', 'abc', '-5d', '1.5m', '200y']) expect(parseMemoryAge(bad)).toBeUndefined()
  })

  it('picks by place, tag, age and use, and keeps pinned unless asked', () => {
    const proj = path.join(os.tmpdir(), 'p1')
    const items = [
      item('a', {}),
      item('b', { pinned: true }),
      item('c', { scope: 'project', project: proj, tags: ['ci'] }),
      item('d', { scope: 'project', project: path.join(os.tmpdir(), 'p2') }),
      item('e', { lastUsedAt: new Date(now.getTime() - 5 * day).toISOString(), uses: 3, tags: ['ci'] }),
      item('f', { createdAt: new Date(now.getTime() - 2 * day).toISOString() }),
    ]
    const ids = (p: { gone: MemoryItem[] }) => p.gone.map((m) => m.id)
    expect(memoryLastTouched(items[4]!)).toBe(now.getTime() - 5 * day)
    let p = memoryClearPlan(items, { where: 'here', cwd: path.join(proj, 'src'), now })
    expect(ids(p)).toEqual(['a', 'c', 'e', 'f'])
    expect(p.keptPinned.map((m) => m.id)).toEqual(['b'])
    expect(p.inPlace).toBe(5)
    expect(ids(memoryClearPlan(items, { where: 'all', cwd: proj, keepPinned: false, now }))).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
    expect(ids(memoryClearPlan(items, { where: 'everywhere', cwd: proj, now }))).toEqual(['a', 'e', 'f'])
    expect(ids(memoryClearPlan(items, { where: 'project', cwd: proj, now }))).toEqual(['c'])
    // the project in a subfolder does not count as "this project" for --here
    expect(ids(memoryClearPlan(items, { where: 'project', cwd: path.join(proj, 'src'), now }))).toEqual([])
    expect(ids(memoryClearPlan(items, { where: 'all', cwd: proj, tags: ['#CI'], now }))).toEqual(['c', 'e'])
    p = memoryClearPlan(items, { where: 'all', cwd: proj, olderThanDays: 30, now })
    expect(ids(p)).toEqual(['a', 'c', 'd'])
    expect(ids(memoryClearPlan(items, { where: 'all', cwd: proj, unused: true, now }))).toEqual(['a', 'c', 'd', 'f'])
  })

  it('undo of an edit puts text, place and tags back, or restores it when forgotten since', () => {
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-mem-proj-'))
    try {
      const m = addMemory(home, { text: 'Use tabs', scope: 'project', cwd: proj, tags: ['style'] }).memory
      updateMemory(home, m.id, { text: 'Use spaces', scope: 'user', tags: [] }, now)
      saveMemoryUndo(home, { kind: 'edit', at: now.toISOString(), before: m })
      expect(undoMemoryChange(home, now)).toMatchObject({ restored: 1, failed: [] })
      expect(loadMemories(home)[0]).toEqual(m)
      fs.writeFileSync(path.join(home, '.ode', 'memory.json'), JSON.stringify({ memories: [] }))
      expect(revertMemoryEdit(home, m).restored).toBe(true)
      expect(loadMemories(home)[0]!.text).toBe('Use tabs')
    } finally {
      fs.rmSync(proj, { recursive: true, force: true })
    }
  })
})
