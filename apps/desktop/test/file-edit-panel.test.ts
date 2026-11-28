import { describe, expect, it } from 'vitest'
import { caretPos, diskMoved, draftOf, EDIT_REFUSAL, editCounts, editDiff, gutterText, indentUnit, keepDraft } from '../src/renderer/src/lib/file-edit'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'

// FE-a: the editable file panel's pure helpers (the server decides; these only show and explain)
describe('FE-a file edit panel helpers', () => {
  it('builds the save diff for <Diff>: new-side numbers, removed lines with old numbers, folded stretches', () => {
    const before = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'
    const after = before.replace('line 5\n', 'line five\n').replace('line 25\n', 'line 25\nadded\n')
    const r = editDiff(before, after)
    expect(r).toMatchObject({ added: 2, removed: 1, blocks: 2 })
    expect(r.lines.filter((l) => l.sign === '-')).toEqual([{ n: '5', sign: '-', text: 'line 5' }])
    expect(r.lines.filter((l) => l.sign === '+').map((l) => [l.n, l.text])).toEqual([['5', 'line five'], ['26', 'added']])
    const gap = r.lines.find((l) => l.sign === '…')
    expect(gap?.text).toMatch(/^… \d+ unchanged lines$/)
    expect(editCounts(before, before)).toEqual({ added: 0, removed: 0 })
    expect(editCounts(before, after)).toEqual({ added: 2, removed: 1 })
  })

  it('a Tab inserts the file’s own indentation', () => {
    expect(indentUnit('a\n\tb\n\tc\n')).toBe('\t')
    expect(indentUnit('a\n    b\n        c\n')).toBe('    ')
    expect(indentUnit('a\n  b\n    c\n')).toBe('  ')
    expect(indentUnit('flat\n')).toBe('  ')
  })

  it('caret line / column, gutter numbers', () => {
    expect(caretPos('ab\ncd\nef', 0)).toEqual({ line: 1, col: 1 })
    expect(caretPos('ab\ncd\nef', 4)).toEqual({ line: 2, col: 2 })
    expect(caretPos('ab\ncd\nef', 6)).toEqual({ line: 3, col: 1 })
    expect(gutterText(3)).toBe('1\n2\n3')
    expect(gutterText(0)).toBe('1')
  })

  it('keeps an unsaved draft per chat + file (not when it equals the base)', () => {
    keepDraft('s', 'a.ts', { base: 'x', baseHash: 'h', text: 'y' })
    expect(draftOf('s', 'a.ts')).toEqual({ base: 'x', baseHash: 'h', text: 'y' })
    expect(draftOf('other', 'a.ts')).toBeUndefined()
    keepDraft('s', 'a.ts', { base: 'x', baseHash: 'h', text: 'x' })
    expect(draftOf('s', 'a.ts')).toBeUndefined()
  })

  it('notices the file moving on disk (size or mtime; gone counts)', () => {
    const o = { size: 10, mtimeMs: 1 }
    expect(diskMoved(o, { ok: true, size: 10, mtimeMs: 1 })).toBe(false)
    expect(diskMoved(o, { ok: true, size: 11, mtimeMs: 1 })).toBe(true)
    expect(diskMoved(o, { ok: true, size: 10, mtimeMs: 2 })).toBe(true)
    expect(diskMoved(o, { ok: false })).toBe(true)
    expect(diskMoved(o, undefined)).toBe(false)
  })

  it('every refusal has a reason, in Chinese too', () => {
    for (const code of ['secret', 'outside', 'denied', 'edit-denied', 'vcs', 'binary', 'encoding', 'too-large', 'missing', 'not-a-file', 'no-chat', 'conflict'] as const) {
      const r = EDIT_REFUSAL[code]
      expect(r.title && r.why, code).toBeTruthy()
      expect(ZH_CN[r.title], r.title).toBeTruthy()
      expect(ZH_CN[r.why], r.why).toBeTruthy()
    }
  })
})
