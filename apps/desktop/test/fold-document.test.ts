// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentClient } from '@ode/client'
import type { FilePeekResponse } from '@ode/server'
import { foldBars, foldPage } from '../src/renderer/src/lib/fold-document'
import { FoldDocument } from '../src/renderer/src/ui/FoldDocument'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('Fold file preview data', () => {
  it('preserves quoted delimiters, escapes and newlines without guessing missing values', () => {
    const page = foldPage('quotes.CSV', '\uFEFFVendor,Cost,Days\r\n"A, ""X""",12,5\r\n"B\nInc.",6,', false)
    expect(page.grid?.headers).toEqual(['Vendor', 'Cost', 'Days'])
    expect(page.grid?.rows).toEqual([['A, "X"', '12', '5'], ['B\nInc.', '6', '']])
    expect(page.grid?.measures).toEqual([1])
    expect(foldPage('a.csv', 'a,b\n"x\n', false).grid).toBeUndefined()
    expect(foldPage('a.csv', 'a,b\nx,y,z', false).grid).toBeUndefined()
  })
  it('keeps a numeric first row and uses a shared baseline for mixed-sign values', () => {
    const grid = foldPage('data.tsv', 'A\t-2\nB\t0\nC\t6', false).grid!
    expect(grid.rows).toHaveLength(3)
    expect(foldBars(grid, 1)).toMatchObject([
      { left: 0, zero: 25, width: 25, negative: true, text: '-2' },
      { left: 25, width: 0 },
      { left: 25, width: 75, text: '6' },
    ])
    expect(foldBars(grid, 0)).toEqual([])
    const zeros = foldPage('x.csv', 'a,b\nname,0', false).grid!
    expect(foldBars(zeros, 1)[0].width).toBe(0)
    expect(foldPage('x.csv', 'a,b\nname,1e999', false).grid?.measures).toEqual([])
  })
  it('bounds unusually large files and flags truncation on the client and server', () => {
    const page = foldPage('x.tsv', 'a\tb\n' + 'name\t3\n'.repeat(300), false)
    expect(page.grid?.rows).toHaveLength(200)
    expect(page.partial).toBe(true)
    expect(foldPage('x.md', 'word', true).partial).toBe(true)
    expect(foldPage('x.md', 'word'.repeat(50000), false).text.length).toBeLessThanOrEqual(120_000)
    expect(foldPage('x.md', '>'.repeat(6000) + 'nested', false).markdown).toBe(false)
    expect(foldPage('x.txt', 'x\n'.repeat(4000), false).text.split('\n')).toHaveLength(1800)
  })
  it('masks the source as well as the grid and excludes secret columns from the chart', () => {
    const page = foldPage('data.csv', 'Name,apiKey,Spent\nOne,1234567,42', false)
    expect(page.masked).toBe(true)
    expect(JSON.stringify(page)).not.toContain('1234567')
    expect(page.grid?.measures).toEqual([2])
    expect(foldPage('app.ts', 'DEPLOY_TOKEN=abcd12345678', false).text).not.toContain('abcd12345678')
  })
})

const file = vi.fn<AgentClient['file']>()
const client = { file } as unknown as AgentClient
const onOpen = vi.fn()
const ok = (text: string): FilePeekResponse => ({
  ok: true, path: '/a/file.md', rel: 'file.md', text, lines: 1, size: text.length, mtimeMs: 50, truncated: false,
})
const $ = (sel: string) => document.querySelector<HTMLElement>(sel)!
let root: Root
const show = (cwd: string, path = 'file.md', revision = '1') => act(async () => {
  root.render(createElement(FoldDocument, { client, cwd, path, revision, onOpen }))
})
const click = (selector: string) => act(async () => $(selector).click())

describe('Fold document pane', () => {
  beforeEach(() => {
    root = createRoot(document.body.appendChild(document.createElement('main')))
  })
  afterEach(() => {
    act(() => root.unmount())
    file.mockReset()
    onOpen.mockClear()
    document.body.innerHTML = ''
  })
  it('keeps markdown inert and opens the editor only on an explicit action', async () => {
    file.mockResolvedValue(ok('# Title\n\n[link](https://example.invalid) ![alt](https://example.invalid/x)\n\n<img src="x" onerror="alert(1)"><iframe src="x"></iframe>\n\n<script>evil</script>'))
    await show('/a')
    expect(file).toHaveBeenCalledWith('/a', 'file.md')
    expect($('.fd-doc-read h1').textContent).toBe('Title')
    expect($('a,img,script,iframe,[src],[href]')).toBeNull()
    expect(onOpen).not.toHaveBeenCalled()
    await click('.fd-doc-open')
    expect(onOpen).toHaveBeenCalledOnce()
    await click('[data-view="source"]')
    expect($('.fd-doc-source').textContent).toContain('# Title')
    expect($('a,img,script,iframe,[src],[href]')).toBeNull()
  })
  it('drops a stale response and hides a prior file while another workspace loads', async () => {
    let resolve!: (value: FilePeekResponse) => void
    file.mockResolvedValueOnce(ok('first')).mockImplementationOnce(() => new Promise(r => { resolve = r }))
      .mockResolvedValueOnce(ok('third'))
    await show('/a')
    expect($('.fd-doc-read').textContent).toContain('first')
    await show('/b')
    expect($('.fd-doc-read')).toBeNull()
    expect(document.body.textContent).not.toContain('first')
    await show('/c')
    await act(async () => resolve(ok('stale')))
    expect($('.fd-doc-read').textContent).toBe('third')
  })
  it('honors a refusal on refresh, suppresses diagnostics, and reloads only on revision or explicit retry', async () => {
    file.mockResolvedValueOnce(ok('first')).mockResolvedValueOnce({ ok: false, rel: 'file.md', message: 'private details', code: 'denied' })
      .mockRejectedValueOnce(new Error('private details')).mockResolvedValueOnce(ok('edited'))
    await show('/a')
    await show('/a')
    expect(file).toHaveBeenCalledOnce()
    await click('.fd-doc-reload')
    expect($('.fd-doc-open')).toBeNull()
    expect(document.body.textContent).not.toMatch(/private details|first/)
    await show('/a', 'file.md', '2')
    expect(document.body.textContent).not.toContain('private details')
    await click('.fd-doc-reload')
    expect($('.fd-doc-read').textContent).toBe('edited')
    expect(file).toHaveBeenCalledTimes(4)
  })
  it('switches between a table, chart and source without re-reading the file', async () => {
    file.mockResolvedValue(ok('Name,Cost,Days\n甲厂,300,6\n乙厂,600,8'))
    await show('/a', 'items.csv')
    expect($('.fd-doc-data tbody').children).toHaveLength(2)
    await click('[data-view="chart"]')
    expect($('.fd-doc-scale b').style.width).toBe('50%')
    const select = $('.fd-doc-chart select') as HTMLSelectElement
    await act(async () => {
      select.value = '2'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect($('.fd-doc-scale b').style.width).toBe('75%')
    await click('[data-view="source"]')
    expect($('.fd-doc-source').textContent).toContain('甲厂,300,6')
    expect(file).toHaveBeenCalledOnce()
  })
})
