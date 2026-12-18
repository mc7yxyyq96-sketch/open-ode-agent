import { createHash } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolContext } from '../src/tools/types'
import { browserSnapshot, createWorkBrowser } from '../src/tools/work-browser'

const raw = [
  '<!doctype html><base href="https://invalid.example/"><meta http-equiv="refresh" content="0;url=file:///etc/passwd">',
  '<style>@import url(https://invalid.example/);</style><body onload="alert(1)">',
  '<h1>报价汇总</h1><a href="https://invalid.example/">详情</a>',
  '<details name="fold"><summary onclick="alert(2)">展开</summary><p>供应商 Delta 报价 120 元</p></details>',
  '<details name="fold" open><summary>变更</summary><p>报价 150 元</p></details>',
  '<script>document.body.innerHTML="override"</script>',
  '<form action="/write"><input value="private"><button>private</button></form>',
  '<p hidden>private</p><p style="display: none">private</p><span aria-hidden="true">private</span>',
  '<img src="file:///etc/passwd"><object>private</object><svg><text>private</text></svg>',
  '<iframe srcdoc="<script>alert(3)</script>"></iframe>',
].join('')

let ctx: ToolContext
const receipts: unknown[] = []
const checks: (() => Promise<boolean>)[] = []
const browser = createWorkBrowser(item => receipts.push(item), check => checks.push(check))
const file_path = '源页面.html'
const put = (s: string) => writeFileSync(path.join(ctx.cwd, file_path), s)
const inspect = (opts: object = {}) => browser.execute({ file_path, ...opts }, ctx)

beforeEach(() => {
  receipts.length = checks.length = 0
  ctx = { cwd: realpathSync(mkdtempSync(path.join(os.tmpdir(), 'work-browser-'))), readFiles: new Set() }
  put(raw)
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(ctx.cwd, { recursive: true, force: true })
})

describe('BrowserInspect', () => {
  it('only reconstructs passive markup, retaining open details and text', () => {
    const html = browserSnapshot(Buffer.from(raw))
    expect(html).toContain("default-src 'none'")
    expect(html).toContain('<details><summary>展开</summary>')
    expect(html).toContain('<details open><summary>变更</summary>')
    expect(html).toContain('详情')
    expect(html).not.toMatch(/private|override|alert|https?:|file:|href=|src=|<iframe|<script|<img|<form|<input|<svg|refresh|name=/)
    expect(browserSnapshot(Buffer.from('<p>&lt;script&gt;x&lt;/script&gt;</p>'))).toContain('&lt;script&gt;x&lt;/script&gt;')
  })

  it('rejects excessive complexity, malformed encoding and sensitive source data before launching', async () => {
    expect(() => browserSnapshot(Buffer.from([0xff]))).toThrow(/UTF-8/)
    expect(() => browserSnapshot(Buffer.alloc(256 * 1024 + 1))).toThrow(/256 KiB/)
    expect(() => browserSnapshot(Buffer.from('<div>'.repeat(110)))).toThrow(/nesting/)
    expect(() => browserSnapshot(Buffer.from('<details></details>'.repeat(201)))).toThrow(/too many/)
    put('<p>DEPLOY_TOKEN=example-value-is-sensitive</p>')
    expect(await inspect()).toMatchObject({ isError: true, output: expect.stringMatching(/Sensitive/) })
    expect(receipts).toEqual([])
  })

  it('includes the file and exact operation in English and Chinese consent previews', async () => {
    const q = { file_path, expand: true, find: 'Delta' }
    expect(await browser.preview?.(q, ctx)).toContain('展开全部详情')
    const en = createWorkBrowser(() => {}, undefined, false)
    expect(await en.preview?.(q, ctx)).toContain('Expand all details')
    expect(await en.preview?.(q, ctx)).toContain('Find “Delta”')
  })

  it('is read scoped and accepts no arbitrary actions, URLs, tools or browser arguments', async () => {
    expect(browser.subject({ file_path }, ctx)).toEqual({ kind: 'read', tool: 'Read', paths: [path.join(ctx.cwd, file_path)] })
    for (const options of [
      { file_path: 'https://example.invalid/a.html' }, { file_path: '../a.html' }, { file_path: 'report.js' },
      { script: 'window.close()' }, { selector: 'form' }, { url: 'file:///etc/passwd' }, { executable: 'other' },
      { find: '' }, { find: 'abc\ndef' }, { expand: 'true' },
    ]) expect((await inspect(options)).isError).toBe(true)
    for (const tool of ['Read', 'BrowserInspect']) {
      ctx.readDenied = (_, name) => name === tool
      expect(await inspect()).toMatchObject({ isError: true, output: expect.stringMatching(/restricted/) })
    }
    expect(checks).toEqual([])
    expect(receipts).toEqual([])
  })

  it('requires a trusted application installed outside the workspace and honors cancellation', async () => {
    const file = path.join(ctx.cwd, 'pretend-browser')
    writeFileSync(file, 'unused', { mode: 0o700 })
    for (const value of [file, 'relative/path', path.join(ctx.cwd, 'unknown')]) {
      vi.stubEnv('OPENODE_CHROMIUM_PATH', value)
      expect(await inspect()).toMatchObject({ isError: true, output: expect.stringMatching(/Install Chrome/) })
    }
    ctx.signal = AbortSignal.abort()
    expect(await inspect()).toMatchObject({ isError: true, output: expect.stringMatching(/cancelled/) })
    expect(receipts).toEqual([])
  })

  // Explicit opt-in for machines with a sandbox-capable Chrome installation.
  it.runIf(process.env.OPENODE_CHROMIUM_PATH)('uses native details clicks and rendered text, and invalidates changed sources', async () => {
    const closed = await inspect()
    expect(closed.isError, closed.output).toBeFalsy()
    expect(closed.output).toContain('报价 150 元')
    expect(closed.output).not.toMatch(/120|private|override/)
    const opened = await inspect({ expand: true, find: 'dElTa' })
    expect(opened.isError, opened.output).toBeFalsy()
    expect(JSON.parse(opened.output)).toMatchObject({
      opened: 1, matches: 1, lines: ['供应商 Delta 报价 120 元'], truncated: false,
    })
    expect(receipts).toHaveLength(2)
    expect(receipts[1]).toMatchObject({ label: file_path, ref: file_path, digest: createHash('sha256').update(raw).digest('hex') })
    expect(await checks[1]()).toBe(true)
    ctx.readDenied = (_, tool) => tool === 'BrowserInspect'
    expect(await checks[1]()).toBe(false)
    ctx.readDenied = undefined
    put('<h1>updated</h1>')
    expect(await checks[1]()).toBe(false)
  }, 30_000)
})
