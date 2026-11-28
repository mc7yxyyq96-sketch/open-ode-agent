// BL-261: the language-server check's problems on the MoveFile / RenameSymbol tree — counts on each file (opening the
// peek at the first problem), marked diff rows, sums on folded folders and the header, "Only files with problems", and
// an earlier file op of a batched step taking its files' problems from the step's check
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderPlannedFiles } from '../../../packages/core/src/tools/lsp'
import { parseAutoDiag } from '../src/renderer/src/lib/auto-diag'
import { entryProblems, fileOpsTree, folderProblems, onlyProblemFiles, parseFileOpsOutput, sumCounts, type FolderNode } from '../src/renderer/src/lib/file-ops-view'
import { editsByFile, stepDiagLinks } from '../src/renderer/src/lib/step-diag'
import { FileOpsCard } from '../src/renderer/src/ui/FileOpsView'
import { StepEditsCtx, ToolRow } from '../src/renderer/src/ui/Tool'
import { PeekCtx } from '../src/renderer/src/ui/FilePeek'
import { setLangPref } from '../src/renderer/src/i18n'
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as any).IntersectionObserver ??= class {
  observe() {}
  disconnect() {}
}
afterEach(() => {
  setLangPref('en')
  document.body.innerHTML = ''
})

const ctx = { cwd: '/p' } as any
const CART_B = 'import { price } from "./price"\nimport { fmt } from "./util/fmt" // ERROR\nexport const cart = price(1)\n'
const CART_A = CART_B.replace('"./price"', '"../price"').replace('"./util/fmt"', '"../util/fmt"')
const MAIN_B = 'import { cart } from "./cart"\nconsole.log(cart + tax)\n'
const REC_B = 'import { cart } from "./cart"\nexport const r = cart\n'
const blocks = renderPlannedFiles(ctx, [
  { abs: '/p/src/shop/cart.ts', from: '/p/src/cart.ts', before: null, base: CART_B, after: CART_A, edits: 2 },
  { abs: '/p/src/main.ts', before: MAIN_B, after: MAIN_B.replace('"./cart"', '"./shop/cart"'), edits: 1 },
  { abs: '/p/src/report/receipt.ts', before: REC_B, after: REC_B.replace('"./cart"', '"../shop/cart"'), edits: 1 },
])
const row = (l: number, c: number, sev: string, msg: string, src?: string) => [`  ${l}:${c}  ${sev}  ${msg}`, ...(src ? [`  ${String(l).padStart(6)}│ ${src}`] : [])].join('\n')
const DIAG_TEXT = [
  'src/main.ts',
  row(2, 20, 'error', "Cannot find name 'tax'.", 'console.log(cart + tax)'),
  'src/shop/cart.ts',
  row(2, 22, 'error', "Cannot find module '../util/fmt'.", 'import { fmt } from "../util/fmt" // ERROR'),
  row(3, 14, 'warning', 'Unused label.', 'export const cart = price(1)'),
  'src/unrelated.ts',
  row(1, 1, 'error', 'Elsewhere.'),
].join('\n')
const HEAD = (s: string) => `\n\n[Diagnostics after ${s} (typescript-language-server): 3 errors, 1 warning]\n`
const MOVE_BODY = `Moved src/cart.ts → src/shop/cart.ts; updated 4 import edits in 3 files (typescript-language-server)\n\n${blocks}`
const MOVE = MOVE_BODY + HEAD('this edit') + DIAG_TEXT

const v = () => parseFileOpsOutput('MoveFile', MOVE_BODY)!

function mount(el: any) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => root.render(el))
  return host
}

describe('BL-261 helpers', () => {
  it('maps the tree files to their problems and sums them', () => {
    const probs = entryProblems(v(), parseAutoDiag(DIAG_TEXT), '/p')
    expect([...probs.keys()].sort()).toEqual(['src/main.ts', 'src/shop/cart.ts'])
    expect(sumCounts(probs.values())).toEqual({ errors: 2, warnings: 1 })
    // a skipped file (changed again later) and no check at all
    expect([...entryProblems(v(), parseAutoDiag(DIAG_TEXT), '/p', (p) => p === 'src/main.ts').keys()]).toEqual(['src/shop/cart.ts'])
    expect(entryProblems(v(), undefined).size).toBe(0)
  })
  it('folder sums and the problem-only view', () => {
    const probs = entryProblems(v(), parseAutoDiag(DIAG_TEXT), '/p')
    const src = fileOpsTree(v())[0] as FolderNode
    expect(folderProblems(src, probs)).toEqual({ errors: 2, warnings: 1, files: 2 })
    const report = src.children.find((c) => c.kind === 'dir' && c.name === 'report') as FolderNode
    expect(folderProblems(report, probs)).toEqual({ errors: 0, warnings: 0, files: 0 })
    expect(onlyProblemFiles(v(), probs).files.map((f) => f.path)).toEqual(['src/shop/cart.ts', 'src/main.ts'])
  })
  it('an earlier MoveFile of a batched step links to the check with every file, minus later changes', () => {
    const mv = { kind: 'tool', id: 'm1', name: 'MoveFile', input: {}, status: 'done', output: MOVE_BODY } as any
    const last = { kind: 'tool', id: 'e1', name: 'Edit', input: { file_path: '/p/src/main.ts' }, status: 'done', output: 'Edited src/main.ts\n   2 + x' + HEAD('this edit and the one before it in this step') + DIAG_TEXT } as any
    const links = stepDiagLinks([mv, last], '/p')
    const l = links.get('m1')!
    expect(l).toMatchObject({ checkId: 'e1', checkPath: '/p/src/main.ts', laterPaths: ['src/main.ts'], parsed: true })
    expect(l.touched).toEqual(['src/shop/cart.ts', 'src/cart.ts', 'src/main.ts', 'src/report/receipt.ts'])
    // "Go to edit" on the check: cart.ts → the move (main.ts was changed by the check's own edit)
    expect(editsByFile(links, 'e1')).toEqual(new Map([['src/shop/cart.ts', 'm1']]))
    // a later Edit of a file the move touched is "later" for… nothing earlier; an earlier Edit of main.ts before a move that touched it is
    const a = { kind: 'tool', id: 'a0', name: 'Edit', input: { file_path: '/p/src/main.ts' }, status: 'done', output: 'Edited src/main.ts\n   2 + y' } as any
    const moveCheck = { ...mv, id: 'm2', output: MOVE_BODY + HEAD('this edit and the one before it in this step') + DIAG_TEXT }
    expect(stepDiagLinks([a, moveCheck], '/p').get('a0')!.later).toBe(true)
  })
})

describe('BL-261 card', () => {
  it('own check: counts on files, header total, marked diff rows, peek at the first problem', () => {
    const open = vi.fn()
    const host = mount(createElement(PeekCtx.Provider, { value: { open } as any }, createElement(FileOpsCard, { v: v(), raw: MOVE, cwd: '/p' })))
    const pills = [...host.querySelectorAll<HTMLButtonElement>('[data-testid=fileops-problems]')]
    expect(pills.map((b) => b.closest('[data-testid=fileops-file]')!.querySelector('.fo-name')!.textContent)).toEqual(['cart.ts', 'main.ts'])
    expect(pills[0]!.textContent!.trim()).toBe('1 1')
    expect(pills[0]!.className).toContain('err')
    expect(host.querySelector('[data-testid=fileops-problems-total]')!.textContent).toContain('in 2 files')
    act(() => pills[0]!.click())
    expect(open).toHaveBeenCalledWith({ path: 'src/shop/cart.ts', line: 2, col: 22, marks: [2, 3], markLabel: 'problem' })
    // diffs start open (small): the problem rows of cart.ts are marked, receipt.ts has none
    const files = [...host.querySelectorAll('[data-testid=fileops-file]')]
    const cart = files.find((f) => f.querySelector('.fo-name')!.textContent === 'cart.ts')!
    expect(cart.querySelector('.dl.prob-err')!.getAttribute('title')).toContain("Cannot find module '../util/fmt'.")
    expect(files.find((f) => f.querySelector('.fo-name')!.textContent === 'receipt.ts')!.querySelector('.dl.prob-err, .dl.prob-warn')).toBeNull()
    expect(host.querySelectorAll('[data-testid=fileops-file].has-err').length).toBe(2)
  })
  it('folding a folder shows its sum; "Only files with problems" hides the clean ones', () => {
    const host = mount(createElement(FileOpsCard, { v: v(), raw: MOVE, cwd: '/p' }))
    expect(host.querySelector('[data-testid=fileops-dir-problems]')).toBeNull()
    const srcBtn = host.querySelector<HTMLButtonElement>('.fo-row.dir .fo-open')!
    act(() => srcBtn.click())
    expect(host.querySelector('[data-testid=fileops-dir-problems]')!.textContent!.trim()).toBe('2 1')
    act(() => srcBtn.click())
    const only = host.querySelector<HTMLButtonElement>('[data-testid=fileops-only-problems]')!
    expect(only.getAttribute('aria-pressed')).toBe('false')
    act(() => only.click())
    expect(only.getAttribute('aria-pressed')).toBe('true')
    expect([...host.querySelectorAll('[data-testid=fileops-file] .fo-name')].map((e) => e.textContent)).toEqual(['cart.ts', 'main.ts'])
    expect(host.querySelector('[data-testid=fileops-filter-note]')!.textContent).toBe('1 file without problems hidden')
    act(() => only.click())
    expect(host.querySelectorAll('[data-testid=fileops-file]').length).toBe(3)
  })
  it('no toggle when every file (or none) has problems; no counts while awaiting approval', () => {
    const host = mount(createElement(FileOpsCard, { v: v(), raw: MOVE_BODY, cwd: '/p' }))
    expect(host.querySelector('[data-testid=fileops-only-problems]')).toBeNull()
    expect(host.querySelector('[data-testid=fileops-problems]')).toBeNull()
  })
  it('an earlier op of the step: note with the counts, See all jumps to the check; zh', () => {
    const mv = { kind: 'tool', id: 'm1', name: 'MoveFile', input: {}, status: 'done', output: MOVE_BODY } as any
    const last = { kind: 'tool', id: 'e1', name: 'Edit', input: { file_path: '/p/src/main.ts' }, status: 'done', output: 'Edited src/main.ts\n   2 + x' + HEAD('this edit and the one before it in this step') + DIAG_TEXT } as any
    const step = stepDiagLinks([mv, last], '/p').get('m1')!
    const onJump = vi.fn()
    const host = mount(createElement(FileOpsCard, { v: v(), raw: MOVE_BODY, cwd: '/p', step, onJump }))
    // main.ts was changed again by the last edit → only cart.ts counts here
    expect([...host.querySelectorAll('[data-testid=fileops-problems]')].length).toBe(1)
    const note = host.querySelector('[data-testid=fileops-step-diag]')!
    expect(note.textContent).toContain("Checked after the step's last edit (main.ts): 1 error, 1 warning in these files")
    expect(note.textContent).toContain('changed again later')
    act(() => note.querySelector<HTMLButtonElement>('[data-testid=step-diag-jump]')!.click())
    expect(onJump).toHaveBeenCalledWith('e1', 'diag')
    setLangPref('zh-CN')
    const zh = mount(createElement(FileOpsCard, { v: v(), raw: MOVE, cwd: '/p' }))
    expect(zh.querySelector('[data-testid=fileops-only-problems]')!.textContent).toContain('只看有问题的文件')
  })
  it('a clean earlier op says so', () => {
    const mv = { kind: 'tool', id: 'm1', name: 'MoveFile', input: {}, status: 'done', output: MOVE_BODY } as any
    const last = { kind: 'tool', id: 'e1', name: 'Edit', input: { file_path: '/p/src/x.ts' }, status: 'done', output: 'Edited src/x.ts\n   1 + x' + HEAD('this edit and the one before it in this step') + 'src/x.ts\n' + row(1, 1, 'error', 'X.') } as any
    const step = stepDiagLinks([mv, last], '/p').get('m1')!
    const host = mount(createElement(FileOpsCard, { v: v(), raw: MOVE_BODY, cwd: '/p', step }))
    const note = host.querySelector('[data-testid=fileops-step-diag]')!
    expect(note.className).toContain('clean')
    expect(note.textContent).toContain('no new problems in these files')
  })
})

describe('BL-261 row', () => {
  it('the row head shows the pill; step rows too; rows can be jumped to (opened first)', async () => {
    const mv = { kind: 'tool', id: 'm1', name: 'MoveFile', input: { from: 'src/cart.ts', to: 'src/shop/cart.ts' }, status: 'done', output: MOVE_BODY } as any
    const last = { kind: 'tool', id: 'e1', name: 'Edit', input: { file_path: '/p/src/main.ts' }, status: 'done', output: 'Edited src/main.ts\n   2 + x' + HEAD('this edit and the one before it in this step') + DIAG_TEXT } as any
    const links = stepDiagLinks([mv, last], '/p')
    const own = mount(createElement(ToolRow, { t: { ...mv, id: 'm9', output: MOVE }, cwd: '/p' }))
    expect(own.querySelector('[data-testid=fileops-diag-pill]')!.textContent).toContain('3 errors')
    const host = mount(createElement(StepEditsCtx.Provider, { value: (id: string) => editsByFile(links, id) }, createElement(ToolRow, { t: mv, cwd: '/p', step: links.get('m1') })))
    expect(host.querySelector('[data-testid=step-diag-pill]')!.textContent).toContain('1 error, 1 warning')
    const trow = host.querySelector<HTMLElement>('.trow[data-tool-id=m1]')!
    expect(trow.classList.contains('open')).toBe(false)
    ;(Element.prototype as any).scrollIntoView = vi.fn()
    const { jumpToToolCard } = await import('../src/renderer/src/ui/Tool')
    vi.useFakeTimers()
    act(() => jumpToToolCard('m1'))
    expect(trow.classList.contains('open')).toBe(true)
    act(() => vi.advanceTimersByTime(100))
    expect((Element.prototype as any).scrollIntoView).toHaveBeenCalled()
    vi.useRealTimers()
  })
})
