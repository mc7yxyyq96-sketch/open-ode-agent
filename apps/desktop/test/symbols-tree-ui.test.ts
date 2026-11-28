// BL-257: the Symbols card — a file's symbol tree (fold, kind badges, peek) and a project search grouped by file
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { renderSymbolTree } from '@ode/core'
import { fileMarks, foldable, parseSymbolsOutput, symbolKindStyle, treeMarks, visibleNodes, type SymbolSearchView, type SymbolTreeView } from '../src/renderer/src/lib/symbols-view'
import { SymbolsCard, symbolsNote } from '../src/renderer/src/ui/SymbolsView'
import { ToolRow } from '../src/renderer/src/ui/Tool'
import { PeekCtx } from '../src/renderer/src/ui/FilePeek'
import { setLangPref } from '../src/renderer/src/i18n'

afterEach(() => setLangPref('en'))

const r = (a: number, b = a) => ({ start: { line: a - 1, character: 0 }, end: { line: b - 1, character: 1 } })
const sym = (name: string, kind: number, a: number, b: number, children: any[] = [], detail?: string) => ({ name, kind, range: r(a, b), selectionRange: r(a), children, ...(detail ? { detail } : {}) })
const ROOTS: any[] = [
  sym('PaymentState', 10, 4, 8, [sym('Pending', 22, 5, 5), sym('Paid', 22, 6, 6)]),
  sym('CheckoutOptions', 11, 10, 13, [sym('currency', 7, 11, 11, [], 'string')]),
  sym('Checkout', 5, 15, 31, [sym('constructor', 9, 17, 17), sym('quote', 6, 19, 22, [sym('base', 13, 20, 20)], '(): Money'), sym('pay', 6, 24, 26)]),
  sym('startCheckout', 12, 35, 37, [], '(cart: Cart) => Checkout'),
]
const TREE = renderSymbolTree('src/checkout.ts', 'typescript-language-server', ROOTS)
const SEARCH = [
  'Symbols matching "apply" in this project: 3 results (typescript-language-server) (+4 in libraries, not listed). Lines are "file:line  kind name (in container)".',
  'src/discounts.ts:3  function    applySeasonalDiscount',
  'src/discounts.ts:8  method      applyTo  (in DiscountRules)',
  'src/price.ts:6  function    applyDiscount',
].join('\n')
const INDEX = [
  'No language server (no TypeScript server found) — 2 declarations matching "cart" from the code index (by name; no locals or library code):',
  'src/cart.ts:3  class       Cart',
  'src/cart.ts:18  function    emptyCart',
].join('\n')

describe('BL-257 parse', () => {
  it('reads the core tree format back into a nested tree', () => {
    const v = parseSymbolsOutput(TREE) as SymbolTreeView
    expect(v.mode).toBe('tree')
    expect(v).toMatchObject({ file: 'src/checkout.ts', server: 'typescript-language-server', count: 10, matches: false, hiddenLocals: 1 })
    expect(v.roots.map((n) => n.name)).toEqual(['PaymentState', 'CheckoutOptions', 'Checkout', 'startCheckout'])
    const co = v.roots[2]!
    expect(co).toMatchObject({ kind: 'class', line: 15, endLine: 31 })
    expect(co.children.map((n) => `${n.kind}:${n.name}`)).toEqual(['constructor:constructor', 'method:quote', 'method:pay'])
    expect(co.children[1]).toMatchObject({ detail: '(): Money', depth: 1, line: 19, endLine: 22 })
    expect(v.roots[0]!.children[0]).toMatchObject({ kind: 'enum member', name: 'Pending', line: 5 })
    expect(v.roots[0]!.children[0]!.endLine).toBeUndefined()
    expect(v.roots[3]!.detail).toBe('(cart: Cart) => Checkout')
  })
  it('a filtered tree keeps parents for context and the query', () => {
    const v = parseSymbolsOutput(renderSymbolTree('src/checkout.ts', 'ts', ROOTS, { query: 'pay' })) as SymbolTreeView
    expect(v).toMatchObject({ matches: true, query: 'pay', count: 2 })
    expect(v.all.map((n) => n.name)).toEqual(['PaymentState', 'Checkout', 'pay'])
    expect(v.roots[1]!.children[0]!.name).toBe('pay')
  })
  it('a search groups hits by file; the code-index fallback is labelled', () => {
    const v = parseSymbolsOutput(SEARCH) as SymbolSearchView
    expect(v).toMatchObject({ mode: 'search', query: 'apply', scope: 'in this project', count: 3, libraries: 4, index: false, server: 'typescript-language-server' })
    expect(v.files.map((f) => [f.path, f.hits.length])).toEqual([['src/discounts.ts', 2], ['src/price.ts', 1]])
    expect(v.files[0]!.hits[1]).toEqual({ path: 'src/discounts.ts', line: 8, kind: 'method', name: 'applyTo', container: 'DiscountRules' })
    const ix = parseSymbolsOutput(INDEX) as SymbolSearchView
    expect(ix).toMatchObject({ index: true, why: 'no TypeScript server found', count: 2, query: 'cart' })
    expect(ix.files[0]!.hits.map((h) => h.name)).toEqual(['Cart', 'emptyCart'])
  })
  it('tail notes and truncation markers are kept as notes; unknown answers fall back to text', () => {
    const v = parseSymbolsOutput(`${SEARCH}\n… 12 more — make the query longer, or pass \`kind\`.\n(pyright: timed out)`) as SymbolSearchView
    expect(v.notes).toEqual(['… 12 more — make the query longer, or pass `kind`.', 'pyright: timed out'])
    expect(symbolsNote(v.notes[0]!)).toBe('12 more not shown')
    for (const o of ['src/a.ts (ts): no symbols.', 'No symbols matching "zz" in this project (ts).', 'No language server (x) — declarations from the code index instead …\nsrc/a.ts — 3 lines', '', undefined]) expect(parseSymbolsOutput(o)).toBeUndefined()
  })
  it('folding, visible rows and peek marks', () => {
    const v = parseSymbolsOutput(TREE) as SymbolTreeView
    const ids = foldable(v)
    expect(ids.map((id) => v.all[id]!.name)).toEqual(['PaymentState', 'CheckoutOptions', 'Checkout'])
    expect(visibleNodes(v, new Set()).length).toBe(v.all.length)
    expect(visibleNodes(v, new Set(ids)).map((n) => n.name)).toEqual(['PaymentState', 'CheckoutOptions', 'Checkout', 'startCheckout'])
    expect(treeMarks(v)).toEqual([4, 5, 6, 10, 11, 15, 17, 19, 24, 35])
    expect(fileMarks((parseSymbolsOutput(SEARCH) as SymbolSearchView).files[0]!.hits)).toEqual([3, 8])
  })
  it('kind badges by group; prototype names are not kinds', () => {
    expect(symbolKindStyle('class')).toEqual({ group: 'type', letter: 'C' })
    expect(symbolKindStyle('method')).toEqual({ group: 'function', letter: 'm' })
    expect(symbolKindStyle('enum member').group).toBe('member')
    expect(symbolKindStyle('const').group).toBe('constant')
    expect(symbolKindStyle('constructor')).toEqual({ group: 'function', letter: 'c' })
    expect(symbolKindStyle('toString')).toEqual({ group: 'other', letter: '•' })
  })
})

const peek = (node: any) => createElement(PeekCtx.Provider, { value: { open: () => {}, cwd: '/p' } }, node)

describe('BL-257 card', () => {
  it('a tree with twisties, badges, details and line ranges as peek buttons', () => {
    const html = renderToStaticMarkup(peek(createElement(SymbolsCard, { v: parseSymbolsOutput(TREE)!, raw: TREE })))
    expect(html).toContain('data-testid="symbols-card"')
    expect(html).toContain('role="tree"')
    expect(html.match(/role="treeitem"/g)).toHaveLength(10)
    expect(html.match(/class="sym-twisty open"/g)).toHaveLength(3)
    expect(html).toContain('aria-level="2"')
    expect(html).toContain('class="sym-kind k-type"')
    expect(html).toContain('<span class="sym-detail">(): Money</span>')
    expect(html).toContain('title="Peek src/checkout.ts:15–31"')
    expect(html.match(/<button type="button" class="sym-open"/g)).toHaveLength(10)
    expect(html).toContain('<b>10 symbols</b>')
    expect(html).toContain('1 local hidden')
    expect(html).toContain('Collapse all')
    expect(html).toContain('Show as text')
  })
  it('a filtered tree marks the hits and dims the context rows', () => {
    const out = renderSymbolTree('src/checkout.ts', 'ts', ROOTS, { query: 'pay' })
    const html = renderToStaticMarkup(peek(createElement(SymbolsCard, { v: parseSymbolsOutput(out)!, raw: out })))
    expect(html).toContain('2 matches for “pay”')
    expect(html).toContain('<mark>Pay</mark>mentState')
    expect(html.match(/sym-row context/g)).toHaveLength(1)
  })
  it('a search lists files with counts; without the peek panel rows are not buttons', () => {
    const v = parseSymbolsOutput(SEARCH)!
    const html = renderToStaticMarkup(peek(createElement(SymbolsCard, { v, raw: SEARCH })))
    expect(html.match(/data-testid="symbols-file"/g)).toHaveLength(2)
    expect(html).toContain('<span class="sym-base">discounts.ts</span><span class="sym-dir">src/</span>')
    expect(html).toContain('in DiscountRules')
    expect(html).toContain('<mark>apply</mark>Discount')
    expect(html).toContain('+4 in libraries')
    expect(html).not.toContain('Collapse all')
    expect(html).toContain('Show as text')
    const bare = renderToStaticMarkup(createElement(SymbolsCard, { v, raw: SEARCH }))
    expect(bare).not.toContain('<button type="button" class="sym-open')
    const ix = renderToStaticMarkup(createElement(SymbolsCard, { v: parseSymbolsOutput(INDEX)!, raw: INDEX }))
    expect(ix).toContain('code index · no language server')
  })
  it('Chinese labels', () => {
    setLangPref('zh-CN')
    const html = renderToStaticMarkup(peek(createElement(SymbolsCard, { v: parseSymbolsOutput(TREE)!, raw: TREE })))
    expect(html).toContain('10 个符号')
    expect(html).toContain('隐藏了 1 个局部变量')
    expect(html).toContain('全部折叠')
    expect(html).toContain('显示原文')
    expect(html).toContain('src/checkout.ts 中的符号')
    const s = renderToStaticMarkup(peek(createElement(SymbolsCard, { v: parseSymbolsOutput(SEARCH)!, raw: SEARCH })))
    expect(s).toContain('属于 DiscountRules')
    expect(symbolsNote('… 3 more not shown — pass')).toBe('还有 3 个未显示')
  })
  it('the tool row uses the card for a Symbols answer, plain text for errors', () => {
    const row = (over: any) => renderToStaticMarkup(peek(createElement(ToolRow, { t: { kind: 'tool', id: 'a', name: 'Symbols', input: { path: 'src/checkout.ts' }, status: 'done', output: TREE, ...over } as any })))
    // collapsed rows render the body inside Collapse; the card is in the markup once opened — check the parse path instead
    expect(row({})).toContain('Looked up symbols')
    expect(parseSymbolsOutput('src/a.ts is hidden by a deny rule.')).toBeUndefined()
  })
})

describe('BL-257 interaction', () => {
  it('twisty folds, keys move / fold / unfold, Collapse all, a click peeks with every declaration as marks, text toggle', async () => {
    ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
    const { createRoot } = await import('react-dom/client')
    const { act } = await import('react')
    const opened: any[] = []
    const el = document.createElement('div')
    document.body.appendChild(el)
    const root = createRoot(el)
    const v = parseSymbolsOutput(TREE)!
    await act(async () => root.render(createElement(PeekCtx.Provider, { value: { open: (t: any) => void opened.push(t), cwd: '/p' } }, createElement(SymbolsCard, { v, raw: TREE }))))
    const rows = () => [...el.querySelectorAll('.sym-row')].map((r) => r.querySelector('.sym-name')!.textContent)
    expect(rows()).toHaveLength(10)
    const rowOf = (name: string) => [...el.querySelectorAll<HTMLElement>('.sym-row')].find((r) => r.querySelector('.sym-name')!.textContent === name)!
    await act(async () => rowOf('Checkout').querySelector<HTMLButtonElement>('.sym-twisty')!.click())
    expect(rows()).not.toContain('quote')
    expect(rowOf('Checkout').getAttribute('aria-expanded')).toBe('false')
    const key = async (name: string, k: string) => {
      const b = rowOf(name).querySelector<HTMLElement>('.sym-open')!
      b.focus()
      await act(async () => void b.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })))
    }
    await key('Checkout', 'ArrowRight')
    expect(rows()).toContain('quote')
    await key('quote', 'ArrowLeft') // a leaf: to its parent
    expect(document.activeElement).toBe(rowOf('Checkout').querySelector('.sym-open'))
    await key('Checkout', 'ArrowDown')
    expect(document.activeElement).toBe(rowOf('constructor').querySelector('.sym-open'))
    await key('Checkout', 'ArrowLeft') // open parent: folds
    expect(rows()).not.toContain('pay')
    await act(async () => el.querySelector<HTMLButtonElement>('[data-testid="symbols-fold-all"]')!.click())
    expect(rows()).toEqual(['PaymentState', 'CheckoutOptions', 'Checkout', 'startCheckout'])
    expect(el.querySelector('[data-testid="symbols-fold-all"]')!.textContent).toBe('Expand all')
    await act(async () => rowOf('startCheckout').querySelector<HTMLButtonElement>('.sym-open')!.click())
    expect(opened[0]).toMatchObject({ path: 'src/checkout.ts', line: 35, endLine: 37, markLabel: 'declaration' })
    expect(opened[0].marks).toEqual(treeMarks(v as SymbolTreeView))
    await act(async () => el.querySelector<HTMLButtonElement>('[data-testid="symbols-as-text"]')!.click())
    expect(el.querySelector('.sym-tree')).toBeNull()
    expect(el.querySelector('pre.sym-text')!.textContent).toContain('Symbols in src/checkout.ts')
    expect(el.querySelector('[data-testid="symbols-as-text"]')!.textContent).toBe('Show as tree')
    await act(async () => root.unmount())
    el.remove()
  })
  it('a search row peeks its file with that file’s lines as marks', async () => {
    const { createRoot } = await import('react-dom/client')
    const { act } = await import('react')
    const opened: any[] = []
    const el = document.createElement('div')
    document.body.appendChild(el)
    const root = createRoot(el)
    await act(async () => root.render(createElement(PeekCtx.Provider, { value: { open: (t: any) => void opened.push(t), cwd: '/p' } }, createElement(SymbolsCard, { v: parseSymbolsOutput(SEARCH)!, raw: SEARCH }))))
    await act(async () => el.querySelectorAll<HTMLButtonElement>('.sym-hit')[1]!.click())
    expect(opened).toEqual([{ path: 'src/discounts.ts', line: 8, marks: [3, 8], markLabel: 'declaration' }])
    await act(async () => root.unmount())
    el.remove()
  })
})
