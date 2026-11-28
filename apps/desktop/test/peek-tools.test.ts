import { describe, expect, it } from 'vitest'
import type { DiffLine } from '@ode/client'
import { parseUnifiedDiff } from '@ode/client'
import { diffPeekLine, editKey, findCount, findInLines, FIND_MAX, gitPeekLine, goToHint, mapIndexLine, matchFrom, parseGoToLine, railMarks, repoToCwd, reviewPeekNote, statChanged, stepFind } from '../src/renderer/src/lib/peek-tools'
import { checkCustom, commandFor, defaultChoice, editorLabel, fillArgs, insideWorkspace, parseChoice, splitCommand } from '../src/shared/editor'

describe('BL-106b find in peek', () => {
  const lines = ['const total = 1', 'let Total = total + subtotal', '', 'x.total()']
  it('finds plain text, case-insensitive by default', () => {
    expect(findInLines(lines, 'total').matches).toEqual([
      { line: 1, start: 6, end: 11 },
      { line: 2, start: 4, end: 9 },
      { line: 2, start: 12, end: 17 },
      { line: 2, start: 23, end: 28 },
      { line: 4, start: 2, end: 7 },
    ])
  })
  it('match case and whole word', () => {
    expect(findInLines(lines, 'Total', { caseSensitive: true }).matches).toEqual([{ line: 2, start: 4, end: 9 }])
    expect(findInLines(lines, 'total', { wholeWord: true }).matches.map((m) => m.line)).toEqual([1, 2, 2, 4])
  })
  it('escapes specials unless regex; bad regex is an error; empty matches are skipped', () => {
    expect(findInLines(['a.b', 'axb'], 'a.b').matches).toHaveLength(1)
    expect(findInLines(['a.b', 'axb'], 'a.b', { regex: true }).matches).toHaveLength(2)
    expect(findInLines(lines, '(', { regex: true }).error).toBeTruthy()
    expect(findInLines(lines, 'x*', { regex: true }).matches).toEqual([{ line: 4, start: 0, end: 1 }])
    expect(findInLines(lines, '').matches).toEqual([])
  })
  it('caps huge result sets', () => {
    const r = findInLines(Array(FIND_MAX + 10).fill('a'), 'a')
    expect(r.capped).toBe(true)
    expect(r.matches).toHaveLength(FIND_MAX)
  })
  it('steps, wraps and counts', () => {
    const m = findInLines(lines, 'total').matches
    expect(matchFrom(m, 3)).toBe(4)
    expect(matchFrom(m, 9)).toBe(0)
    expect(matchFrom([], 1)).toBe(-1)
    expect(stepFind(4, 5, 1)).toBe(0)
    expect(stepFind(0, 5, -1)).toBe(4)
    expect(stepFind(-1, 5, 1)).toBe(0)
    expect(stepFind(-1, 5, -1)).toBe(4)
    expect(stepFind(0, 0, 1)).toBe(-1)
    expect(findCount(2, 12, false, 'x')).toBe('3 of 12')
    expect(findCount(0, 0, false, 'x')).toBe('No results')
    expect(findCount(0, 5000, true, 'x')).toBe('1 of 5000+')
    expect(findCount(0, 3, false, '')).toBe('')
  })
  it('rail ticks: one per line, percent from top, current marked', () => {
    const m = findInLines(lines, 'total').matches
    const r = railMarks(m, 4, 1)
    expect(r.map((x) => x.line)).toEqual([1, 2, 4])
    expect(r[0]!.top).toBe(0)
    expect(r[2]!.top).toBe(100)
    expect(r.find((x) => x.current)?.line).toBe(2)
  })
})

describe('BL-106b go to line', () => {
  it('parses forms and clamps', () => {
    expect(parseGoToLine('42', 100)).toEqual({ line: 42 })
    expect(parseGoToLine(':42', 100)).toEqual({ line: 42 })
    expect(parseGoToLine('42:7', 100)).toEqual({ line: 42, col: 7 })
    expect(parseGoToLine('500', 100)).toEqual({ line: 100 })
    expect(parseGoToLine('0', 100)).toEqual({ line: 1 })
    expect(parseGoToLine('+5', 100, 10)).toEqual({ line: 15 })
    expect(parseGoToLine('-50', 100, 10)).toEqual({ line: 1 })
    expect(parseGoToLine('50%', 200)).toEqual({ line: 100 })
    expect(parseGoToLine('abc', 100)).toBeUndefined()
    expect(parseGoToLine('', 100)).toBeUndefined()
  })
  it('hints', () => {
    expect(goToHint('', 80)).toContain('1–80')
    expect(goToHint('12:3', 80)).toBe('Go to line 12, column 3')
    expect(goToHint('zz', 80)).toBe('Type a line number')
  })
})

describe('BL-106b diff gutter → peek line', () => {
  const d: DiffLine[] = [
    { n: '4', sign: ' ', text: 'a' },
    { n: '5', sign: '-', text: 'old' },
    { n: '6', sign: '-', text: 'old2' },
    { n: '5', sign: '+', text: 'new' },
    { n: '6', sign: ' ', text: 'b' },
    { n: '', sign: '…', text: '' },
    { n: '20', sign: ' ', text: 'c' },
    { n: '21', sign: '-', text: 'gone' },
  ]
  it('context and added rows use their own number', () => {
    expect(diffPeekLine(d, 0)).toBe(4)
    expect(diffPeekLine(d, 3)).toBe(5)
  })
  it('removed rows map to where they were', () => {
    expect(diffPeekLine(d, 1)).toBe(5)
    expect(diffPeekLine(d, 2)).toBe(5)
    expect(diffPeekLine(d, 7)).toBe(21)
  })
  it('fold rows and out of range give nothing', () => {
    expect(diffPeekLine(d, 5)).toBeUndefined()
    expect(diffPeekLine(d, 99)).toBeUndefined()
  })
})

describe('BL-106b live refresh key', () => {
  const tool = (id: string, name: string, input: object, status = 'done') => ({ kind: 'tool', id, name, input, status })
  it('changes only when a finished tool touched the open file', () => {
    const items = [tool('1', 'Read', { file_path: 'src/a.ts' }), tool('2', 'Edit', { file_path: 'src/b.ts' })]
    expect(editKey(items, 'src/a.ts', '/p')).toBe('')
    const more = [...items, tool('3', 'Edit', { file_path: '/p/src/a.ts' })]
    expect(editKey(more, 'src/a.ts', '/p')).toBe('1:3')
    expect(editKey([...more, tool('4', 'Write', { file_path: 'src/a.ts' }, 'running')], 'src/a.ts', '/p')).toBe('1:3')
    expect(editKey([...more, tool('5', 'Bash', { command: 'sed -i x src/a.ts' })], 'src/a.ts', '/p')).toBe('2:5')
    expect(editKey(more, undefined, '/p')).toBe('')
    expect(editKey([{ kind: 'text' }], 'src/a.ts')).toBe('')
  })
})

describe('BL-106b open in editor', () => {
  it('splits command lines with quotes', () => {
    expect(splitCommand('code -g {file}:{line}')).toEqual(['code', '-g', '{file}:{line}'])
    expect(splitCommand(`"/Apps/My Editor/bin" --goto '{file}' ""`)).toEqual(['/Apps/My Editor/bin', '--goto', '{file}', ''])
    expect(splitCommand('a "b \\" c"')).toEqual(['a', 'b " c'])
    expect(() => splitCommand('a "b')).toThrow(/Unclosed/)
  })
  it('validates custom commands', () => {
    expect(checkCustom('code -g {file}:{line}:{col}')).toBeUndefined()
    expect(checkCustom('code -g {file}:{line}')).toBeUndefined()
    expect(checkCustom('  ')).toMatch(/Type a command/)
    expect(checkCustom('{file} x')).toMatch(/first word/)
    expect(checkCustom('code {path}')).toMatch(/Unknown placeholder \{path\}/)
    expect(checkCustom('code "x')).toMatch(/Unclosed/)
    expect(checkCustom('code ' + 'x'.repeat(400))).toMatch(/too long/)
  })
  it('fills placeholders; appends the file when the template has none', () => {
    expect(fillArgs(['-g', '{file}:{line}:{col}'], { file: '/p/a.ts', line: 7, col: 3 })).toEqual(['-g', '/p/a.ts:7:3'])
    expect(fillArgs(['--line', '{line}', '--column', '{col0}', '{file}'], { file: '/p/a.ts', line: 7 })).toEqual(['--line', '7', '--column', '0', '/p/a.ts'])
    expect(fillArgs(['+{line}'], { file: '/p/a.ts' })).toEqual(['+1', '/p/a.ts'])
    expect(fillArgs(['{dir}'], { file: '/p/a.ts', dir: '/p' })).toEqual(['/p', '/p/a.ts'])
  })
  it('builds commands for presets and custom choices', () => {
    const at = { file: '/p/a.ts', line: 2, col: 4 }
    expect(commandFor({ preset: 'vscode' }, () => '/usr/bin/code', at)).toEqual({ bin: '/usr/bin/code', args: ['-g', '/p/a.ts:2:4'], label: 'VS Code' })
    expect(commandFor({ preset: 'vscode' }, () => undefined, at)).toBeUndefined()
    expect(commandFor({ preset: 'nope' }, () => '/x', at)).toBeUndefined()
    expect(commandFor({ custom: '"/opt/ed/bin/ed" +{line}' }, () => undefined, at)).toEqual({ bin: '/opt/ed/bin/ed', args: ['+2', '/p/a.ts'], label: 'ed' })
    expect(commandFor(null, () => '/x', at)).toBeUndefined()
  })
  it('never trusts the renderer shape', () => {
    expect(parseChoice(null)).toBeNull()
    expect(parseChoice({ preset: 'zed' })).toEqual({ preset: 'zed' })
    expect(parseChoice({ preset: 'rm' })).toBeUndefined()
    expect(parseChoice({ custom: ' code {file} ' })).toEqual({ custom: 'code {file}' })
    expect(parseChoice({ custom: '{file}' })).toBeUndefined()
    expect(parseChoice('code')).toBeUndefined()
  })
  it('labels and default choice', () => {
    expect(editorLabel({ choice: { preset: 'cursor' }, found: [] })).toBe('Open in Cursor')
    expect(editorLabel({ choice: { custom: '/usr/bin/nvim-qt {file}' }, found: [] })).toBe('Open with nvim-qt')
    expect(editorLabel({ choice: null, found: [] })).toBe('Reveal in folder')
    expect(defaultChoice([{ id: 'zed' }, { id: 'kate' }])).toEqual({ preset: 'zed' })
    expect(defaultChoice([])).toBeNull()
  })
  it('keeps files inside the workspace', () => {
    expect(insideWorkspace('/p', 'src/a.ts')).toBe('/p/src/a.ts')
    expect(insideWorkspace('/p/', '/p/src/../a.ts')).toBe('/p/a.ts')
    expect(insideWorkspace('/p', '../etc/passwd')).toBeUndefined()
    expect(insideWorkspace('/p', '/etc/passwd')).toBeUndefined()
    expect(insideWorkspace('/p', '/pp/x')).toBeUndefined()
    expect(insideWorkspace('/p', 'a\0b')).toBeUndefined()
    expect(insideWorkspace('C:\\w', 'src\\a.ts', '\\')).toBe('C:\\w\\src\\a.ts')
    expect(insideWorkspace('C:\\w', 'D:\\x')).toBeUndefined()
  })
})

describe('BL-106c: Git panel / review peek lines and outside edits', () => {
  // index → working tree: 2 lines added after line 2, line 6 changed, line 9 removed
  const unstaged = [
    'diff --git a/f.ts b/f.ts',
    '--- a/f.ts',
    '+++ b/f.ts',
    '@@ -2,0 +3,2 @@',
    '+new a',
    '+new b',
    '@@ -6 +8 @@',
    '-old six',
    '+new six',
    '@@ -9,1 +10,0 @@',
    '-nine',
  ].join('\n')

  it('maps index lines through the unstaged diff', () => {
    expect(mapIndexLine(unstaged, 1)).toEqual({ line: 1, exact: true })
    expect(mapIndexLine(unstaged, 2)).toEqual({ line: 2, exact: true })
    expect(mapIndexLine(unstaged, 3)).toEqual({ line: 5, exact: true })
    expect(mapIndexLine(unstaged, 5)).toEqual({ line: 7, exact: true })
    expect(mapIndexLine(unstaged, 6)).toEqual({ line: 8, exact: false })
    expect(mapIndexLine(unstaged, 7)).toEqual({ line: 9, exact: true })
    expect(mapIndexLine(unstaged, 9)).toEqual({ line: 11, exact: false })
    expect(mapIndexLine(unstaged, 12)).toEqual({ line: 13, exact: true })
    expect(mapIndexLine('', 4)).toEqual({ line: 4, exact: true })
  })

  it('maps with context lines inside a hunk', () => {
    const d = ['@@ -10,4 +10,5 @@', ' ten', '-eleven', '+ELEVEN', '+extra', ' twelve', ' thirteen'].join('\n')
    expect(mapIndexLine(d, 10)).toEqual({ line: 10, exact: true })
    expect(mapIndexLine(d, 11)).toEqual({ line: 11, exact: false })
    expect(mapIndexLine(d, 12)).toEqual({ line: 13, exact: true })
    expect(mapIndexLine(d, 20)).toEqual({ line: 21, exact: true })
  })

  it('gitPeekLine: unstaged rows open as is, staged rows are mapped with a note when they moved', () => {
    const lines = parseUnifiedDiff(['@@ -5,2 +5,3 @@', ' five', '+six', ' seven'].join('\n'))
    expect(gitPeekLine(lines, 1, false)).toEqual({ line: 5 })
    expect(gitPeekLine(lines, 2, true, '')).toEqual({ line: 6 })
    expect(gitPeekLine(lines, 2, true, unstaged)).toMatchObject({ line: 8, note: expect.stringContaining('changed again') })
    expect(gitPeekLine(lines, 3, true, unstaged)).toMatchObject({ line: 9, note: expect.stringContaining('line 9 in the working tree') })
    expect(gitPeekLine(lines, 0, false)).toBeUndefined()
  })

  it('repoToCwd turns repo-root paths into session-folder paths', () => {
    expect(repoToCwd('/r', '/r', 'src/a.ts')).toBe('src/a.ts')
    expect(repoToCwd('/r/', '/r', 'src/a.ts')).toBe('src/a.ts')
    expect(repoToCwd('/r', '/r/pkg', 'pkg/src/a.ts')).toBe('src/a.ts')
    expect(repoToCwd('/r', '/r/pkg', 'other/b.ts')).toBe('../other/b.ts')
    expect(repoToCwd('C:\\r', 'c:\\r\\app', 'app/x.ts')).toBe('x.ts')
  })

  it('reviewPeekNote warns only for an older turn', () => {
    expect(reviewPeekNote('turn', 4, 4)).toBeUndefined()
    expect(reviewPeekNote('session', undefined, 4)).toBeUndefined()
    expect(reviewPeekNote('turn', 2, 4)).toMatch(/earlier turn/)
  })

  it('statChanged: mtime/size changes, deletion and re-creation', () => {
    const shown = { mtimeMs: 10, size: 5 }
    expect(statChanged(shown, { ok: true, mtimeMs: 10, size: 5 })).toBe(false)
    expect(statChanged(shown, { ok: true, mtimeMs: 11, size: 5 })).toBe(true)
    expect(statChanged(shown, { ok: true, mtimeMs: 10, size: 6 })).toBe(true)
    expect(statChanged(shown, { ok: false, code: 'missing' })).toBe(true)
    expect(statChanged(shown, { ok: false, code: 'denied' })).toBe(false)
    expect(statChanged('missing', { ok: true, mtimeMs: 1, size: 1 })).toBe(true)
    expect(statChanged('missing', { ok: false, code: 'missing' })).toBe(false)
    expect(statChanged(undefined, { ok: true, mtimeMs: 1, size: 1 })).toBe(false)
  })
})
