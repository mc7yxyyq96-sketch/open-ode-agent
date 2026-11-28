// BL-258: the MoveFile / RenameSymbol card — files grouped by folder, each marked moved / edited / new / deleted, with
// its diff one click away; the approval card shows the same tree for the preview
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, createElement } from 'react'
import { renderPlannedFiles } from '../../../packages/core/src/tools/lsp'
import { diffsStartOpen, entryMarks, entryStat, fileOpsTree, opCounts, parseFileOpsOutput, treeFiles, type FolderNode } from '../src/renderer/src/lib/file-ops-view'
import { FileOpsCard, fileOpsNote } from '../src/renderer/src/ui/FileOpsView'
import { GenericApproval, ToolRow } from '../src/renderer/src/ui/Tool'
import { PeekCtx } from '../src/renderer/src/ui/FilePeek'
import { setLangPref } from '../src/renderer/src/i18n'
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
// the diff waits to be on screen before it highlights; jsdom has no IntersectionObserver
;(globalThis as any).IntersectionObserver ??= class {
  observe() {}
  disconnect() {}
}

afterEach(() => setLangPref('en'))

const ctx = { cwd: '/p' } as any
const CART = 'import { cents } from "./util/money"\nexport const cart = 1\n'
const MAIN_B = 'import { cart } from "./cart"\nimport { receipt } from "./receipt"\nconsole.log(cart, receipt)\n'
const MAIN_A = MAIN_B.replace('"./cart"', '"./shop/cart"')
const REC_B = 'import { cart } from "./cart"\nexport const receipt = cart\n'
const REC_A = REC_B.replace('"./cart"', '"./shop/cart"')

const blocks = (maxDiff?: number) =>
  renderPlannedFiles(
    ctx,
    [
      { abs: '/p/src/shop/cart.ts', from: '/p/src/cart.ts', before: null, base: CART, after: CART.replace('./util/money', '../util/money'), edits: 1 },
      { abs: '/p/src/main.ts', before: MAIN_B, after: MAIN_A, edits: 1 },
      { abs: '/p/src/receipt.ts', before: REC_B, after: REC_A, edits: 1 },
    ],
    maxDiff,
  )
const MOVE = `Moved src/cart.ts → src/shop/cart.ts; updated 3 import edits in 3 files (typescript-language-server)\n\n${blocks()}`
const MOVE_PREVIEW = `Move src/cart.ts → src/shop/cart.ts; updates 3 import edits in 3 files (typescript-language-server)\n\n${blocks(12)}`
const FOLDER =
  'Moved src/util → src/lib (folder, 2 files); updated 2 import edits in 2 files (typescript-language-server)\n\n' +
  renderPlannedFiles(ctx, [
    { abs: '/p/src/price.ts', before: 'import { cents } from "./util/money"\n', after: 'import { cents } from "./lib/money"\n', edits: 1 },
    { abs: '/p/src/cart.ts', before: 'import { fmt } from "./util/fmt"\n', after: 'import { fmt } from "./lib/fmt"\n', edits: 1 },
  ]) +
  '\n\n(moved 2 files with the folder)'
const RENAME =
  'Renamed applyDiscount → applyCoupon: 3 edits in 2 files (typescript-language-server); also deleted 1 file · created 1 file\n\n' +
  renderPlannedFiles(ctx, [
    { abs: '/p/src/price.ts', before: 'export function applyDiscount() {}\nexport const x = applyDiscount\n', after: 'export function applyCoupon() {}\nexport const x = applyCoupon\n', edits: 2 },
    { abs: '/p/src/checkout.ts', before: 'applyDiscount()\n', after: 'applyCoupon()\n', edits: 1 },
    { abs: '/p/src/old.ts', before: 'x\n', after: null, edits: 0 },
    { abs: '/p/src/fresh.ts', before: null, after: 'a\nb', edits: 0 },
  ]) +
  '\n\nNot done: 1 unknown change (frobnicate) the server suggested.'
const NO_SERVER =
  'Moved src/cart.ts → src/shop/cart.ts; imports not updated: no TypeScript server found\n\n' +
  renderPlannedFiles(ctx, [{ abs: '/p/src/shop/cart.ts', from: '/p/src/cart.ts', before: null, after: CART, edits: 0 }]) +
  '\n\nCheck what imported cart (Grep for the old path) and fix those imports with Edit.'

describe('BL-258 parse', () => {
  it('reads a file move: head, imports and each file with its diff', () => {
    const v = parseFileOpsOutput('MoveFile', MOVE)!
    expect(v).toMatchObject({ tool: 'MoveFile', done: true, from: 'src/cart.ts', to: 'src/shop/cart.ts', edits: 3, editedFiles: 3, server: 'typescript-language-server', imports: 'updated', movedAlong: 0, notes: [] })
    expect(v.files.map((f) => [f.op, f.path, f.from, f.edits])).toEqual([
      ['moved', 'src/shop/cart.ts', 'src/cart.ts', 1],
      ['edited', 'src/main.ts', undefined, 1],
      ['edited', 'src/receipt.ts', undefined, 1],
    ])
    expect(v.files[1]!.diff.map((l) => [l.n, l.sign])).toEqual([['1', '-'], ['1', '+']])
    expect(entryStat(v.files[1]!)).toEqual({ adds: 1, dels: 1 })
    expect(entryMarks(v.files[1]!)).toEqual([1])
    expect(opCounts(v)).toEqual({ moved: 1, edited: 2, created: 0, deleted: 0 })
    expect(parseFileOpsOutput('MoveFile', MOVE_PREVIEW)).toMatchObject({ done: false, imports: 'updated', edits: 3 })
  })
  it('reads a folder move and counts the files that moved along unchanged', () => {
    const v = parseFileOpsOutput('MoveFile', FOLDER)!
    expect(v).toMatchObject({ from: 'src/util', to: 'src/lib', folderFiles: 2, movedAlong: 2, edits: 2 })
    expect(opCounts(v)).toEqual({ moved: 2, edited: 2, created: 0, deleted: 0 })
    const pre = parseFileOpsOutput('MoveFile', 'Move src/util → src/lib (folder, 2 files); no imports to update (tsserver)\n\n(2 files move with the folder)')!
    expect(pre).toMatchObject({ done: false, imports: 'none', server: 'tsserver', movedAlong: 2, files: [] })
  })
  it('reads a rename with created / deleted files and what was not done', () => {
    const v = parseFileOpsOutput('RenameSymbol', RENAME)!
    expect(v).toMatchObject({ tool: 'RenameSymbol', done: true, symbol: 'applyDiscount', newName: 'applyCoupon', edits: 3, editedFiles: 2, server: 'typescript-language-server', skipped: '1 unknown change (frobnicate) the server suggested.' })
    expect(v.files.map((f) => [f.op, f.path, f.lines])).toEqual([
      ['edited', 'src/price.ts', undefined],
      ['edited', 'src/checkout.ts', undefined],
      ['deleted', 'src/old.ts', undefined],
      ['created', 'src/fresh.ts', 2],
    ])
    expect(opCounts(v)).toEqual({ moved: 0, edited: 2, created: 1, deleted: 1 })
    const pre = parseFileOpsOutput('RenameSymbol', 'Rename a → b: 1 edit in 1 file\n\nsrc/a.ts (1 edit)\n   1 - a\n   1 + b')!
    expect(pre).toMatchObject({ done: false, edits: 1, editedFiles: 1, files: [{ op: 'edited', path: 'src/a.ts' }] })
    expect(pre.server).toBeUndefined()
  })
  it('reads imports not updated, replaced files, cut diffs and truncation', () => {
    const v = parseFileOpsOutput('MoveFile', NO_SERVER)!
    expect(v).toMatchObject({ imports: 'not-updated', importsWhy: 'no TypeScript server found', edits: 0 })
    expect(v.notes).toEqual(['Check what imported cart (Grep for the old path) and fix those imports with Edit.'])
    expect(fileOpsNote(v.notes[0]!)).toBe('Check what imported it (search for the old path) and fix those imports.')
    const r = parseFileOpsOutput('MoveFile', 'Moved a.ts → b.ts; no imports to update (ts)\n\na.ts → b.ts (moved, replaces the file there)\n\nc.ts (replaced, 1 line)\n   1 + z')!
    expect(r.files.map((f) => [f.op, f.replaces, f.lines])).toEqual([['moved', true, undefined], ['replaced', undefined, 1]])
    const big = parseFileOpsOutput('RenameSymbol', `Renamed a → b: 2 edits in 1 file (ts)\n\n${renderPlannedFiles(ctx, [{ abs: '/p/x.ts', before: 'a\na\na', after: 'b\nb\nb', edits: 3 }], 2)}`)!
    expect(big.files[0]).toMatchObject({ moreDiff: 4 })
    expect(big.files[0]!.diff).toHaveLength(2)
    const cut = parseFileOpsOutput('RenameSymbol', 'Renamed a → b: 2 edits in 2 files (ts)\n\nx.ts (1 edit)\n   1 - a\n   1 + b\n\n... [900 characters truncated] ...\n\n   7 + b\n\ny.ts (1 edit)\n   2 - a\n   2 + b')!
    expect(cut.truncated).toBe(900)
    expect(cut.files.map((f) => f.path)).toEqual(['x.ts', 'y.ts'])
    expect(cut.notes).toEqual([])
  })
  it("leaves what it can't read as text", () => {
    expect(parseFileOpsOutput('MoveFile', 'Move a → b\n(no such file)')).toBeUndefined()
    expect(parseFileOpsOutput('RenameSymbol', 'src/a.ts: rename x → y\n(no server)')).toBeUndefined()
    expect(parseFileOpsOutput('Edit', MOVE)).toBeUndefined()
    expect(parseFileOpsOutput('MoveFile', undefined)).toBeUndefined()
  })
})

describe('BL-258 tree', () => {
  it('groups by folder, folders first, joins single-folder chains', () => {
    const t = fileOpsTree(parseFileOpsOutput('MoveFile', MOVE)!)
    expect(t).toHaveLength(1)
    const src = t[0] as FolderNode
    expect(src).toMatchObject({ kind: 'dir', name: 'src' })
    expect(src.children.map((c) => c.name)).toEqual(['shop', 'main.ts', 'receipt.ts'])
    expect(treeFiles(t).map((f) => f.path)).toEqual(['src/shop/cart.ts', 'src/main.ts', 'src/receipt.ts'])
    const deep = fileOpsTree(parseFileOpsOutput('RenameSymbol', 'Renamed a → b: 1 edit in 1 file (ts)\n\npkg/core/src/a.ts (1 edit)\n   1 - a\n   1 + b')!)
    expect(deep[0]).toMatchObject({ name: 'pkg/core/src', path: 'pkg/core/src' })
  })
  it('keeps the folder a moved folder landed in as its own row, marked with where it came from', () => {
    const t = fileOpsTree(parseFileOpsOutput('MoveFile', FOLDER)!)
    const src = t[0] as FolderNode
    expect(src.name).toBe('src')
    const lib = src.children[0] as FolderNode
    expect(lib).toMatchObject({ kind: 'dir', name: 'lib', movedFrom: 'src/util', children: [] })
  })
  it('opens diffs at first only when they are short together', () => {
    expect(diffsStartOpen(parseFileOpsOutput('MoveFile', MOVE)!)).toBe(true)
    const long = Array.from({ length: 30 }, (_, k) => `${String(k + 1).padStart(4)} - a\n${String(k + 1).padStart(4)} + b`).join('\n')
    expect(diffsStartOpen(parseFileOpsOutput('RenameSymbol', `Renamed a → b: 30 edits in 1 file (ts)\n\nx.ts (30 edits)\n${long}`)!)).toBe(false)
    expect(diffsStartOpen(parseFileOpsOutput('MoveFile', 'Moved a → b; no imports to update (ts)\n\na → b (moved)')!)).toBe(false)
  })
})

const opened: any[] = []
const peek = (el: any) => createElement(PeekCtx.Provider, { value: { open: (t: any) => opened.push(t) } }, el)

async function mount(el: any) {
  const { createRoot } = await import('react-dom/client')
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => root.render(el))
  return { host, unmount: () => act(async () => root.unmount()).then(() => host.remove()) }
}
const click = (el: Element | null) => act(async () => (el as HTMLElement).click())

describe('BL-258 card', () => {
  it('shows counts, the server, a tree with op badges and open diffs', () => {
    const v = parseFileOpsOutput('MoveFile', MOVE)!
    const h = renderToStaticMarkup(peek(createElement(FileOpsCard, { v, raw: MOVE })))
    expect(h).toContain('data-testid="fileops-card"')
    expect(h).toContain('1 moved')
    expect(h).toContain('2 edited')
    expect(h).toContain('3 edits')
    expect(h).toContain('typescript-language-server')
    expect(h).toContain('role="tree"')
    expect(h).toContain('aria-label="Files this move touches"')
    expect(h).toContain('class="fo-op op-moved"')
    expect(h).toContain('from src/cart.ts')
    expect((h.match(/data-testid="fileops-file"/g) ?? []).length).toBe(3)
    expect((h.match(/class="fo-diff"/g) ?? []).length).toBe(3)
    expect(h).toContain('Collapse all')
    expect(h).toContain('Show as text')
  })
  it('marks deleted files struck through and new files with their line count; notes say what was skipped', () => {
    const v = parseFileOpsOutput('RenameSymbol', RENAME)!
    const h = renderToStaticMarkup(createElement(FileOpsCard, { v, raw: RENAME }))
    expect(h).toContain('fo-name gone')
    expect(h).toContain('2 lines')
    expect(h).toContain('1 created')
    expect(h).toContain('1 deleted')
    expect(h).toContain('Files this rename touches')
    expect(h).toContain('Not done: 1 unknown change (frobnicate) the server suggested.')
  })
  it('warns when imports were not updated, and says how many files moved along with a folder', () => {
    const h = renderToStaticMarkup(createElement(FileOpsCard, { v: parseFileOpsOutput('MoveFile', NO_SERVER)!, raw: NO_SERVER }))
    expect(h).toContain('imports not updated')
    expect(h).toContain('Imports were not updated: no TypeScript server found')
    expect(h).toContain('search for the old path')
    const f = renderToStaticMarkup(createElement(FileOpsCard, { v: parseFileOpsOutput('MoveFile', FOLDER)!, raw: FOLDER }))
    expect(f).toContain('2 more files moved with the folder, unchanged')
    expect(f).toContain('from src/util/')
    expect(f).toContain('fo-row dir landed')
  })
  it('toggles diffs, folds folders, peeks files and switches to the raw text', async () => {
    opened.length = 0
    const v = parseFileOpsOutput('MoveFile', MOVE)!
    const { host, unmount } = await mount(peek(createElement(FileOpsCard, { v, raw: MOVE })))
    expect(host.querySelectorAll('.fo-diff')).toHaveLength(3)
    await click(host.querySelector('[data-testid="fileops-toggle"]'))
    expect(host.querySelectorAll('.fo-diff')).toHaveLength(2)
    await click(host.querySelector('[data-testid="fileops-diffs-all"]'))
    expect(host.querySelectorAll('.fo-diff')).toHaveLength(3)
    await click(host.querySelector('[data-testid="fileops-diffs-all"]'))
    expect(host.querySelectorAll('.fo-diff')).toHaveLength(0)
    // fold "src": its files go away
    await click(host.querySelector('.fo-row.dir .fo-open'))
    expect(host.querySelectorAll('[data-testid="fileops-file"]')).toHaveLength(0)
    await click(host.querySelector('.fo-row.dir .fo-open'))
    const main = [...host.querySelectorAll('[data-testid="fileops-file"]')].find((r) => r.textContent!.includes('main.ts'))!
    await click(main.querySelector('[data-testid="fileops-peek"]'))
    expect(opened[0]).toMatchObject({ path: 'src/main.ts', line: 1, marks: [1] })
    await click(host.querySelector('[data-testid="fileops-as-text"]'))
    expect(host.querySelector('[role="tree"]')).toBeNull()
    expect(host.textContent).toContain('Moved src/cart.ts → src/shop/cart.ts')
    expect(host.querySelector('[data-testid="fileops-as-text"]')!.textContent).toBe('Show as tree')
    await unmount()
  })
  it('arrow keys walk the rows and open / close a diff', async () => {
    const v = parseFileOpsOutput('MoveFile', MOVE)!
    const { host, unmount } = await mount(createElement(FileOpsCard, { v, raw: MOVE }))
    const key = (k: string) => act(async () => (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })))
    ;(host.querySelector('.fo-row.dir .fo-open') as HTMLElement).focus()
    await key('ArrowDown')
    expect(document.activeElement!.closest('[data-fo-key]')!.getAttribute('data-fo-key')).toBe('d:src/shop')
    await key('ArrowDown')
    expect(document.activeElement!.closest('[data-fo-key]')!.getAttribute('data-fo-key')).toBe('f:src/shop/cart.ts')
    await key('ArrowLeft')
    expect(host.querySelectorAll('.fo-diff')).toHaveLength(2)
    await key('ArrowRight')
    expect(host.querySelectorAll('.fo-diff')).toHaveLength(3)
    await unmount()
  })
  it("doesn't offer a peek for files that aren't there (deleted, or moved before approval)", () => {
    const r = renderToStaticMarkup(peek(createElement(FileOpsCard, { v: parseFileOpsOutput('RenameSymbol', RENAME)!, raw: RENAME })))
    expect((r.match(/data-testid="fileops-peek"/g) ?? []).length).toBe(3)
    const p = renderToStaticMarkup(peek(createElement(FileOpsCard, { v: parseFileOpsOutput('MoveFile', MOVE_PREVIEW)!, raw: MOVE_PREVIEW, awaiting: true })))
    expect((p.match(/data-testid="fileops-peek"/g) ?? []).length).toBe(2)
  })
  it('reads in Chinese', () => {
    setLangPref('zh-CN')
    const h = renderToStaticMarkup(createElement(FileOpsCard, { v: parseFileOpsOutput('MoveFile', FOLDER)!, raw: FOLDER }))
    expect(h).toContain('移动 2')
    expect(h).toContain('编辑 2')
    expect(h).toContain('原为 src/util/')
    expect(h).toContain('另有 2 个文件随文件夹移动')
    expect(h).toContain('显示原文')
    expect(h).toContain('此次移动涉及的文件')
  })
})

describe('BL-258 integration', () => {
  it('a done row opens as the tree; errors and unknown text stay plain', async () => {
    const t = (over: any) => ({ kind: 'tool', id: 'm', name: 'MoveFile', input: { from: 'src/cart.ts', to: 'src/shop/cart.ts' }, status: 'done', output: MOVE, ...over })
    const { host, unmount } = await mount(createElement(ToolRow, { t: t({}) as any }))
    await click(host.querySelector('.trow-head'))
    expect(host.querySelector('[data-testid="fileops-card"]')).toBeTruthy()
    await unmount()
    const e = await mount(createElement(ToolRow, { t: t({ status: 'error', isError: true, output: 'src/shop/cart.ts already exists' }) as any }))
    await click(e.host.querySelector('.trow-head'))
    expect(e.host.querySelector('[data-testid="fileops-card"]')).toBeNull()
    expect(e.host.textContent).toContain('already exists')
    await e.unmount()
  })
  it('the approval card shows the preview as the tree', () => {
    const t = { kind: 'tool', id: 'r', name: 'RenameSymbol', input: { path: 'src/price.ts', symbol: 'applyDiscount', new_name: 'applyCoupon' }, status: 'awaiting', preview: 'Rename applyDiscount → applyCoupon: 1 edit in 1 file\n\nsrc/price.ts (1 edit)\n   1 - applyDiscount()\n   1 + applyCoupon()' }
    const h = renderToStaticMarkup(createElement(GenericApproval, { t: t as any, onAnswer: () => {} }))
    expect(h).toContain('fo-card in-card')
    expect(h).not.toContain('<pre class="out pad">')
    const bad = renderToStaticMarkup(createElement(GenericApproval, { t: { ...t, preview: 'src/price.ts: rename x → y\n(no server)' } as any, onAnswer: () => {} }))
    expect(bad).toContain('<pre class="out pad">')
  })
})
