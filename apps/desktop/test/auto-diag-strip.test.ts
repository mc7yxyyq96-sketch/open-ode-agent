// BL-259: the auto-diagnostics strip as a foldable problem list whose rows jump to the line, and the problem marks in
// the edit card's diff
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, createElement } from 'react'
import { diffRowProblems, fileCounts, parseAutoDiag, problemLines, problemsByLine, sameFile, squiggle, startsOpen } from '../src/renderer/src/lib/auto-diag'
import { splitAutoDiagnostics } from '../src/renderer/src/lib/code-tools'
import { AutoDiagStrip } from '../src/renderer/src/ui/AutoDiagView'
import { EditCard } from '../src/renderer/src/ui/Tool'
import { PeekCtx } from '../src/renderer/src/ui/FilePeek'
import { setLangPref } from '../src/renderer/src/i18n'
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as any).IntersectionObserver ??= class {
  observe() {}
  disconnect() {}
}

afterEach(() => setLangPref('en'))

// the same shape core's diagnosticsAfterEdit writes (packages/core/src/tools/lsp.ts)
const row = (l: number, c: number, sev: string, code: string, msg: string, src?: string) =>
  [`  ${l}:${c}  ${sev}${code ? ` ${code}` : ''}  ${msg}`, ...(src ? [`  ${String(l).padStart(6)}│ ${src}`] : [])].join('\n')
const TEXT = [
  'src/cart.ts',
  row(9, 41, 'error', 'TS2345', "Argument of type 'string' is not assignable to parameter of type 'number'.", 'const base = items.reduce((s, i) => s + price(i.sku), 0)'),
  row(10, 13, 'error', 'TS2304', "Cannot find name 'discount'.", 'const off = discount(coupon)'),
  row(10, 24, 'warning', 'TS6133', "'coupon' is unused.", 'const off = discount(coupon)'),
  row(11, 9, 'warning', '', "'tax' is declared but its value is never read.", 'const tax = 0.1'),
  '  … 2 more errors (run Diagnostics)',
  'src/price.ts',
  row(1, 40, 'error', 'TS2304', "Cannot find name 'rate'.", 'export const price = (n: number) => n * rate'),
].join('\n')
const HEAD = 'Diagnostics after this edit and the one before it in this step (typescript-language-server): 5 errors, 2 warnings'
const DIAG = { head: HEAD, text: TEXT, count: 5, warnings: 2, earlier: 1 }

describe('BL-259 parse', () => {
  it('reads files, problems, quoted source lines and the unlisted counts', () => {
    const f = parseAutoDiag(TEXT)!
    expect(f.map((x) => x.path)).toEqual(['src/cart.ts', 'src/price.ts'])
    expect(f[0]!.problems[0]).toEqual({ line: 9, col: 41, sev: 'error', code: 'TS2345', message: "Argument of type 'string' is not assignable to parameter of type 'number'.", src: 'const base = items.reduce((s, i) => s + price(i.sku), 0)' })
    expect(f[0]!.problems[3]).toEqual({ line: 11, col: 9, sev: 'warning', message: "'tax' is declared but its value is never read.", src: 'const tax = 0.1' })
    expect(fileCounts(f[0]!)).toEqual({ errors: 4, warnings: 2 })
    expect(fileCounts(f[1]!)).toEqual({ errors: 1, warnings: 0 })
    expect(problemLines(f[0]!)).toEqual([9, 10, 11])
  })
  it('anything it does not know keeps the plain text', () => {
    expect(parseAutoDiag(undefined)).toBeUndefined()
    expect(parseAutoDiag('')).toBeUndefined()
    expect(parseAutoDiag('  1:1  error  orphan row')).toBeUndefined()
    expect(parseAutoDiag('a.ts\n  something else')).toBeUndefined()
    expect(parseAutoDiag('a.ts')).toBeUndefined()
    expect(parseAutoDiag('a.ts\n  1:1  error  x\n       7│ wrong line')).toBeUndefined()
    expect(parseAutoDiag('a.ts\n  1:1  error 1234  boom')).toEqual([{ path: 'a.ts', problems: [{ line: 1, col: 1, sev: 'error', code: '1234', message: 'boom' }], moreErrors: 0, moreWarnings: 0 }])
  })
  it('matches the edited file in either path form', () => {
    expect(sameFile('src/a.ts', '/ws/src/a.ts', '/ws')).toBe(true)
    expect(sameFile('src/a.ts', '/ws/src/a.ts')).toBe(true)
    expect(sameFile('src/a.ts', 'src/a.ts')).toBe(true)
    expect(sameFile('a.ts', '/ws/src/a.ts', '/ws')).toBe(false)
    expect(sameFile('src/a.ts', '/ws/lib/src/b.ts', '/ws')).toBe(false)
    expect(sameFile('src\\a.ts', 'C:\\ws\\src\\a.ts', 'C:\\ws')).toBe(true)
    expect(sameFile('src/a.ts', undefined)).toBe(false)
  })
  it('marks new-side diff rows; errors win the colour', () => {
    const by = problemsByLine(parseAutoDiag(TEXT)![0])
    expect(by.get(10)).toMatchObject({ sev: 'error' })
    expect(by.get(10)!.problems).toHaveLength(2)
    expect(by.get(11)).toMatchObject({ sev: 'warning' })
    expect(diffRowProblems({ sign: '+', n: '10' }, by)?.sev).toBe('error')
    expect(diffRowProblems({ sign: ' ', n: '11' }, by)?.sev).toBe('warning')
    expect(diffRowProblems({ sign: '-', n: '10' }, by)).toBeUndefined()
    expect(diffRowProblems({ sign: '…', n: '' }, by)).toBeUndefined()
    expect(problemsByLine(undefined).size).toBe(0)
  })
  it('puts the squiggle under the word at the column', () => {
    expect(squiggle('const off = discount(coupon)', 13)).toEqual({ before: 'const off = ', mark: 'discount', after: '(coupon)' })
    expect(squiggle("x = 'abc' + y", 5)).toEqual({ before: 'x = ', mark: "'abc'", after: ' + y' })
    expect(squiggle('a + (b)  ', 5)).toEqual({ before: 'a + ', mark: '(b)', after: '  ' })
    expect(squiggle('ab', 9)).toEqual({ before: 'ab', mark: '', after: '' })
  })
  it('few files start open, many only the first', () => {
    const f = (p: string) => ({ path: p, problems: [], moreErrors: 1, moreWarnings: 0 })
    expect([...startsOpen([f('a'), f('b'), f('c')])]).toEqual(['a', 'b', 'c'])
    expect([...startsOpen([f('a'), f('b'), f('c'), f('d')])]).toEqual(['a'])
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
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click())
const key = (el: Element, k: string) => act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })))

describe('BL-259 strip', () => {
  it('lists the problems per file; a row opens the peek at its line, stepping through that file', async () => {
    opened.length = 0
    const { host, unmount } = await mount(peek(createElement(AutoDiagStrip, { diag: DIAG })))
    const strip = host.querySelector('[data-testid="auto-diag"]')!
    expect(strip.className).not.toContain('folded')
    expect(host.querySelectorAll('[data-testid="ad-file-toggle"]')).toHaveLength(2)
    const rows = host.querySelectorAll('[data-testid="ad-problem"]')
    expect(rows).toHaveLength(5)
    expect(rows[0]!.className).toContain('sev-error')
    expect(rows[3]!.className).toContain('sev-warning')
    expect(rows[1]!.querySelector('.ad-squiggle')!.textContent).toBe('discount')
    expect(host.textContent).toContain('2 more errors not listed')
    expect(host.textContent).toContain('(run Diagnostics for all of them)')
    await click(rows[1])
    expect(opened.at(-1)).toEqual({ path: 'src/cart.ts', line: 10, col: 13, marks: [9, 10, 11], markLabel: 'problem' })
    await click(rows[4])
    expect(opened.at(-1)).toMatchObject({ path: 'src/price.ts', line: 1, marks: [1] })
    await unmount()
  })
  it('folds to the header with per-file chips that jump to the first problem', async () => {
    opened.length = 0
    const { host, unmount } = await mount(peek(createElement(AutoDiagStrip, { diag: DIAG })))
    const toggle = host.querySelector('[data-testid="ad-toggle"]')!
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    await click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(host.querySelector('.ad-list')).toBeNull()
    const chips = host.querySelectorAll('.ad-chip')
    expect([...chips].map((c) => c.textContent!.split(' ')[0])).toEqual(['cart.ts', 'price.ts'])
    await click(chips[0])
    expect(opened.at(-1)).toMatchObject({ path: 'src/cart.ts', line: 9, col: 41 })
    await click(toggle)
    expect(host.querySelector('.ad-list')).toBeTruthy()
    await unmount()
  })
  it('a file folds on its own (click or ←/→), ↑/↓ move between rows', async () => {
    const { host, unmount } = await mount(peek(createElement(AutoDiagStrip, { diag: DIAG })))
    const fileRow = () => host.querySelector('[data-ad-file="src/cart.ts"]') as HTMLElement
    await click(fileRow())
    expect(host.querySelectorAll('[data-testid="ad-problem"]')).toHaveLength(1)
    fileRow().focus()
    await key(fileRow(), 'ArrowRight')
    expect(host.querySelectorAll('[data-testid="ad-problem"]')).toHaveLength(5)
    await key(fileRow(), 'ArrowDown')
    expect(document.activeElement).toBe(host.querySelectorAll('[data-testid="ad-problem"]')[0])
    await key(document.activeElement!, 'End')
    expect(document.activeElement).toBe(host.querySelectorAll('[data-testid="ad-problem"]')[4])
    await key(document.activeElement!, 'Home')
    expect(document.activeElement).toBe(fileRow())
    await key(fileRow(), 'ArrowLeft')
    expect(host.querySelectorAll('[data-testid="ad-problem"]')).toHaveLength(1)
    await unmount()
  })
  it('shows the text core wrote on request, and when it cannot read it', async () => {
    const { host, unmount } = await mount(peek(createElement(AutoDiagStrip, { diag: DIAG })))
    await click(host.querySelector('[data-testid="ad-as-text"]'))
    expect(host.querySelector('.ad-list')).toBeNull()
    expect(host.querySelector('.auto-diag-body')!.textContent).toContain('2 more errors (run Diagnostics)')
    expect(host.querySelector('[data-testid="ad-as-text"]')!.textContent).toBe('Show as list')
    await unmount()
    const odd = renderToStaticMarkup(createElement(AutoDiagStrip, { diag: { ...DIAG, text: 'something new from core' } }))
    expect(odd).toContain('something new from core')
    expect(odd).not.toContain('ad-list')
    expect(odd).not.toContain('data-testid="ad-as-text"')
    const warn = renderToStaticMarkup(createElement(AutoDiagStrip, { diag: { head: 'Diagnostics after this edit (fake): 1 new warning', text: 'a.ts\n  1:1  warning 1  unused', count: 0, warnings: 1, earlier: 0 } }))
    expect(warn).toMatch(/class="auto-diag warn-only/)
  })
  it('without a peek the rows are not buttons that do nothing', () => {
    const h = renderToStaticMarkup(createElement(AutoDiagStrip, { diag: DIAG }))
    expect((h.match(/data-testid="ad-problem" disabled=""/g) ?? []).length + (h.match(/disabled="" [^>]*data-testid="ad-problem"/g) ?? []).length).toBe(5)
  })
  it('reads in Chinese', () => {
    setLangPref('zh-CN')
    const h = renderToStaticMarkup(peek(createElement(AutoDiagStrip, { diag: DIAG })))
    expect(h).toContain('语言服务器在此次编辑及之前 1 次编辑后发现了问题')
    expect(h).toContain('（运行 Diagnostics 查看全部）')
    expect(h).toContain('显示原文')
    expect(h).not.toContain('more errors not listed')
  })
})

describe('BL-259 diff marks on the edit card', () => {
  const body = 'Edited src/cart.ts\n   8   export const total = () => {\n   9 - const base = 0\n   9 + const base = items.reduce((s, i) => s + price(i.sku), 0)\n  10 + const off = discount(coupon)\n  11 + const tax = 0.1'
  const t = (out: string) => ({ kind: 'tool', id: 'e', name: 'Edit', input: { file_path: '/ws/src/cart.ts' }, status: 'done', output: out }) as any
  it('marks the rows of the edited file that have problems, with the message as tooltip', async () => {
    const out = `${body}\n\n[${HEAD}]\n${TEXT}`
    expect(splitAutoDiagnostics(out).diag?.text).toBe(TEXT)
    const { host, unmount } = await mount(peek(createElement(EditCard, { t: t(out), cwd: '/ws', mode: 'unified', setMode: () => {} })))
    const err = [...host.querySelectorAll('.dl.prob-err')]
    const warn = [...host.querySelectorAll('.dl.prob-warn')]
    expect(err.map((r) => r.querySelector('.ln')?.textContent?.trim())).toEqual(['9', '10'])
    expect(warn.map((r) => r.querySelector('.ln')?.textContent?.trim())).toEqual(['11'])
    expect(err[1]!.getAttribute('title')).toBe("Error TS2304: Cannot find name 'discount'.\nWarning TS6133: 'coupon' is unused.")
    // the removed line 9 is not marked
    expect(host.querySelectorAll('.dl.del.prob-err, .dl.prob-err.del')).toHaveLength(0)
    expect(host.querySelector('[data-testid="auto-diag"]')).toBeTruthy()
    await unmount()
  })
  it('no marks when the problems are in another file', async () => {
    const out = `${body}\n\n[Diagnostics after this edit (fake): 1 error]\nsrc/price.ts\n  9:1  error 1  x`
    const { host, unmount } = await mount(peek(createElement(EditCard, { t: t(out), cwd: '/ws', mode: 'unified', setMode: () => {} })))
    expect(host.querySelectorAll('.prob-err, .prob-warn')).toHaveLength(0)
    await unmount()
  })
})
