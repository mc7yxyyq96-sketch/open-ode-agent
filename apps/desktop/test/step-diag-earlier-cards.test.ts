// BL-260: earlier edits of a batched step (BL-072e checks them once, after the last edit) show what that check found in
// their own file: diff marks, a one-file problem list, a "Checked" pill when clean, and links both ways
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, createElement } from 'react'
import { editsByFile, stepDiagLinks } from '../src/renderer/src/lib/step-diag'
import { EditCard, StepEditsCtx } from '../src/renderer/src/ui/Tool'
import { PeekCtx } from '../src/renderer/src/ui/FilePeek'
import { setLangPref } from '../src/renderer/src/i18n'
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as any).IntersectionObserver ??= class {
  observe() {}
  disconnect() {}
}
afterEach(() => setLangPref('en'))

const row = (l: number, c: number, sev: string, code: string, msg: string, src?: string) =>
  [`  ${l}:${c}  ${sev}${code ? ` ${code}` : ''}  ${msg}`, ...(src ? [`  ${String(l).padStart(6)}│ ${src}`] : [])].join('\n')
const CHECK = (n: number, files: string) => `\n\n[Diagnostics after this edit and the ${n === 1 ? 'one' : n} before it in this step (typescript-language-server): 2 errors]\n${files}`
const CART = ['src/cart.ts', row(9, 41, 'error', 'TS2345', 'Argument mismatch.', 'const base = price(i.sku)')].join('\n')
const PRICE = ['src/price.ts', row(1, 40, 'error', 'TS2304', "Cannot find name 'rate'.", 'export const price = (n: number) => n * rate')].join('\n')
const priceDiff = "Edited src/price.ts\n   1 - export const price = (n: number) => n * 2\n   1 + export const price = (n: number) => n * rate"
const cartDiff = 'Edited src/cart.ts\n   9 + const base = price(i.sku)'

let seq = 0
const edit = (file: string, output: string, extra: object = {}) => ({ kind: 'tool', id: `t${++seq}`, name: 'Edit', input: { file_path: file }, status: 'done', output, ...extra }) as any
const tool = (name: string, extra: object = {}) => ({ kind: 'tool', id: `t${++seq}`, name, input: {}, status: 'done', output: 'ok', ...extra }) as any
const text = (s: string) => ({ kind: 'assistant', id: `a${++seq}`, text: s, streaming: false }) as any

describe('BL-260 step links', () => {
  it('links the earlier edit to the check on the last one, with its own file', () => {
    const a = edit('/ws/src/price.ts', priceDiff)
    const b = edit('/ws/src/cart.ts', cartDiff + CHECK(1, `${CART}\n${PRICE}`))
    const links = stepDiagLinks([text('go'), a, b], '/ws')
    expect([...links.keys()]).toEqual([a.id])
    const l = links.get(a.id)!
    expect(l).toMatchObject({ checkId: b.id, checkPath: '/ws/src/cart.ts', parsed: true, later: false })
    expect(l.file?.path).toBe('src/price.ts')
    expect(editsByFile(links, b.id)).toEqual(new Map([['src/price.ts', a.id]]))
  })
  it('a clean earlier file has no file but is known to be checked', () => {
    const a = edit('src/util.ts', 'Edited src/util.ts\n   1 + x')
    const b = edit('/ws/src/cart.ts', cartDiff + CHECK(1, CART))
    const l = stepDiagLinks([a, b], '/ws').get(a.id)!
    expect(l.file).toBeUndefined()
    expect(l.parsed).toBe(true)
    expect(editsByFile(stepDiagLinks([a, b], '/ws'), b.id).size).toBe(0)
  })
  it('takes only N earlier edits; skips reads, failed edits and hooks; stops at text and at an earlier check', () => {
    const old = edit('/ws/src/old.ts', 'Edited' + CHECK(1, CART))
    const x = edit('/ws/src/x.ts', 'Edited x')
    const failed = edit('/ws/src/f.ts', 'boom', { isError: true })
    const y = edit('/ws/src/y.ts', 'Edited y')
    const last = edit('/ws/src/z.ts', 'Edited z' + CHECK(2, PRICE))
    const items = [old, x, tool('Read'), failed, { kind: 'hook', id: 'h' }, y, last]
    const links = stepDiagLinks(items as any, '/ws')
    expect([...links.keys()].sort()).toEqual([x.id, y.id].sort())
    // more claimed than there are: never crosses an assistant message or an earlier step's check
    const links2 = stepDiagLinks([edit('/ws/a.ts', 'Edited'), text('next'), edit('/ws/b.ts', 'Edited'), edit('/ws/c.ts', 'Edited' + CHECK(3, PRICE))] as any, '/ws')
    expect(links2.size).toBe(1)
    const links3 = stepDiagLinks([old, edit('/ws/c.ts', 'Edited' + CHECK(3, PRICE))] as any, '/ws')
    expect(links3.size).toBe(0)
  })
  it('MoveFile / RenameSymbol count as edits and (BL-261) get a many-file link; a failed last edit still links ("the earlier edits")', () => {
    const a = edit('/ws/src/price.ts', priceDiff)
    const mv = tool('MoveFile')
    const last = edit('/ws/src/cart.ts', `Edit failed: old_string not found\n\n[Diagnostics after the 2 earlier edits in this step (typescript-language-server): 1 error]\n${PRICE}`, { status: 'error', isError: true })
    const links = stepDiagLinks([a, mv, last], '/ws')
    expect([...links.keys()]).toEqual([mv.id, a.id])
    expect(links.get(mv.id)).toMatchObject({ checkId: last.id, parsed: true, touched: [], laterPaths: [] })
    expect(links.get(mv.id)!.file).toBeUndefined()
    expect(links.get(mv.id)!.all?.map((f) => f.path)).toEqual(['src/price.ts'])
    expect(links.get(a.id)).toMatchObject({ checkId: last.id, later: false })
    expect(links.get(a.id)!.file?.path).toBe('src/price.ts')
  })
  it('a file changed again later in the step is flagged (its lines moved)', () => {
    const a = edit('/ws/src/price.ts', priceDiff)
    const b = edit('src/price.ts', priceDiff)
    const c = edit('/ws/src/cart.ts', cartDiff + CHECK(2, PRICE))
    const links = stepDiagLinks([a, b, c], '/ws')
    expect(links.get(a.id)!.later).toBe(true)
    expect(links.get(b.id)!.later).toBe(false)
    // the check card links back to the latest edit of the file
    expect(editsByFile(links, c.id).get('src/price.ts')).toBe(b.id)
    const same = stepDiagLinks([a, edit('/ws/src/price.ts', priceDiff + CHECK(1, PRICE))], '/ws')
    expect(same.get(a.id)!.later).toBe(true)
  })
  it('unreadable check text: linked, but not parsed', () => {
    const a = edit('/ws/src/price.ts', priceDiff)
    const b = edit('/ws/src/cart.ts', cartDiff + '\n\n[Diagnostics after this edit and the one before it in this step (x): 1 error]\nsomething new')
    expect(stepDiagLinks([a, b], '/ws').get(a.id)).toMatchObject({ parsed: false, checkId: b.id })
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
const card = (t: any, step?: any) => createElement(EditCard, { t, cwd: '/ws', mode: 'unified', setMode: () => {}, ...(step ? { step } : {}) })

describe('BL-260 earlier edit card', () => {
  const a = edit('/ws/src/price.ts', priceDiff)
  const b = edit('/ws/src/cart.ts', cartDiff + CHECK(1, `${CART}\n${PRICE}`))
  const links = stepDiagLinks([a, b], '/ws')
  it('before: an earlier card alone shows nothing', () => {
    const h = renderToStaticMarkup(peek(card(a)))
    expect(h).not.toContain('prob-err')
    expect(h).not.toContain('step-diag')
  })
  it('marks its diff rows, shows a pill and its own file only, opens the peek from a problem', async () => {
    opened.length = 0
    const { host, unmount } = await mount(peek(card(a, links.get(a.id))))
    expect([...host.querySelectorAll('.dl.prob-err')].map((r) => r.querySelector('.ln')?.textContent?.trim())).toEqual(['1'])
    expect(host.querySelector('[data-testid="step-diag-pill"]')!.textContent).toContain('1 error')
    const strip = host.querySelector('[data-testid="step-diag"]')!
    expect(strip.textContent).toContain("Checked after the step's last edit (cart.ts): 1 error in this file")
    expect(strip.querySelectorAll('[data-testid="ad-file-toggle"]')).toHaveLength(1)
    expect(strip.querySelector('[data-testid="ad-as-text"]')).toBeNull()
    expect(host.querySelector('[data-testid="auto-diag"]')).toBeNull()
    await click(strip.querySelector('[data-testid="ad-problem"]'))
    expect(opened.at(-1)).toMatchObject({ path: 'src/price.ts', line: 1, col: 40 })
    await unmount()
  })
  it('"See all problems" scrolls to the check card\'s list and flashes it', async () => {
    const both = createElement('div', null, peek(card(a, links.get(a.id))), peek(card(b)))
    const { host, unmount } = await mount(both)
    const target = host.querySelector(`.card[data-tool-id="${b.id}"] [data-testid="auto-diag"]`) as HTMLElement
    let scrolled = 0
    target.scrollIntoView = () => void scrolled++
    await click(host.querySelector('[data-testid="step-diag-jump"]'))
    expect(scrolled).toBe(1)
    expect(target.classList.contains('find-flash')).toBe(true)
    await unmount()
  })
  it('the check card links the earlier file back to its edit card', async () => {
    const tree = createElement(StepEditsCtx.Provider, { value: (id: string) => editsByFile(links, id) }, createElement('div', null, peek(card(a, links.get(a.id))), peek(card(b))))
    const { host, unmount } = await mount(tree)
    const back = host.querySelectorAll('[data-testid="ad-edit-link"]')
    expect(back).toHaveLength(1)
    expect(back[0]!.closest('.ad-file')!.textContent).toContain('price.ts')
    const target = host.querySelector(`.card[data-tool-id="${a.id}"]`) as HTMLElement
    let scrolled = 0
    target.scrollIntoView = () => void scrolled++
    await click(back[0])
    expect(scrolled).toBe(1)
    expect(target.classList.contains('find-flash')).toBe(true)
    // the check card's own diff marks are unchanged (its own file only)
    expect([...host.querySelectorAll(`.card[data-tool-id="${b.id}"] .dl.prob-err`)].map((r) => r.querySelector('.ln')?.textContent?.trim())).toEqual(['9'])
    await unmount()
  })
  it('clean file → "Checked" pill and a green line; later edit → no marks, a note; unparsed → a plain link', () => {
    const c = edit('/ws/src/util.ts', 'Edited src/util.ts\n   1 + x')
    const clean = stepDiagLinks([c, b], '/ws').get(c.id)!
    const h = renderToStaticMarkup(peek(card(c, clean)))
    expect(h).toContain('ok-pill')
    expect(h).toContain('</svg> Checked</span>')
    expect(h).toContain("no new problems in this file")
    expect(h).toContain('step-diag-line clean')
    const later = renderToStaticMarkup(peek(card(a, { ...links.get(a.id)!, later: true })))
    expect(later).not.toContain('prob-err')
    expect(later).not.toContain('step-diag-pill')
    expect(later).toContain('changed again later in this step')
    const raw = renderToStaticMarkup(peek(card(a, { ...links.get(a.id)!, file: undefined, parsed: false })))
    expect(raw).toContain("Checked together with the step&#x27;s last edit (cart.ts).")
    expect(raw).not.toContain('ok-pill')
  })
  it('nothing extra while the edit waits for approval or failed', () => {
    const waiting = renderToStaticMarkup(peek(card({ ...a, status: 'awaiting', output: undefined, preview: priceDiff.replace('Edited src/price.ts\n', '') }, links.get(a.id))))
    expect(waiting).not.toContain('data-testid="step-diag"')
  })
  it('reads in Chinese', () => {
    setLangPref('zh-CN')
    const h = renderToStaticMarkup(peek(card(a, links.get(a.id))))
    expect(h).toContain('在这一步最后一次编辑（cart.ts）后检查：此文件有 1 个错误')
    expect(h).toContain('查看全部问题')
    const c = edit('/ws/src/util.ts', 'Edited src/util.ts\n   1 + x')
    const z = renderToStaticMarkup(peek(card(c, stepDiagLinks([c, b], '/ws').get(c.id))))
    expect(z).toContain('已检查')
    expect(z).toContain('此文件没有新问题')
  })
})
