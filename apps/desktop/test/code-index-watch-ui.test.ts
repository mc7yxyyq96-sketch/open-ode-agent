// BL-070c watch mode: the Code index page says how the index keeps itself fresh between tool calls ("Kept up to
// date": after the agent's edits/commands, and folders watched for edits made in other apps) and what the last
// background refresh did. Copy is checked in English and Chinese.
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import type { CodeIndexResponse } from '@ode/server'
import { indexHeadline, reasonText, watchView } from '../src/renderer/src/lib/code-index'
import { CodeIndexPage } from '../src/renderer/src/ui/CodeIndex'
import { setLangPref } from '../src/renderer/src/i18n'

afterEach(() => setLangPref('en'))
const NOW = Date.parse('2026-11-01T12:00:00Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
type Watch = CodeIndexResponse['watch']
const W: Watch = { edits: true, files: true, watching: 12, watchCapped: false, pending: false, running: false, refreshes: 0 }

const status = (watch: Watch | undefined, loaded = true, background?: 'edit' | 'command' | 'file-watch'): CodeIndexResponse =>
  ({
    root: '/home/u/proj',
    memory: loaded
      ? { loaded: true, files: 40, build: { at: ago(60_000), ms: 85, files: 40, parsed: 2, fromDisk: 0, worker: false, skipped: 0, excluded: 0, truncated: false, edges: 50, declarations: 300, languages: { ts: 40 }, ...(background ? { background } : {}) } }
      : { loaded: false, files: 0 },
    disk: { on: true, exists: false, bytes: 0 },
    cache: { dir: '/home/u/.ode/cache/repo-map', folders: 0, bytes: 0 },
    workers: { configured: false, running: 0, parsedFiles: 0, jobs: 0 },
    limits: { maxFiles: 3000, maxFileBytes: 300 * 1024 },
    rebuilding: false,
    ...(watch ? { watch } : {}),
  }) as CodeIndexResponse

describe('Kept up to date (words)', () => {
  it('edits + folder watching, before any refresh', () => {
    const v = watchView(status(W), NOW)!
    expect(v.tone).toBe('ok')
    expect(v.busy).toBe(false)
    expect(v.text).toEqual([
      'Changed files are re-read in the background after the agent edits them or runs a command, so the next code tool call doesn’t wait.',
      'Watching 12 folders for changes made in other apps.',
    ])
    expect(v.last).toBe('No refresh needed yet.')
    expect(watchView(status({ ...W, watching: 1 }), NOW)!.text[1]).toBe('Watching 1 folder for changes made in other apps.')
    expect(watchView(status({ ...W, watching: 400, watchCapped: true }), NOW)!.text[1]).toBe('Watching the first 400 folders for changes made in other apps.')
    expect(watchView(status({ ...W, watching: 0 }, false), NOW)!.text[1]).toBe('Changes made in other apps are watched for once this folder is indexed.')
    expect(watchView(status({ ...W, watching: 0 }, false), NOW)!.last).toBeUndefined()
  })
  it('edits only (CLI) and switched off', () => {
    expect(watchView(status({ ...W, files: false, watching: 0 }), NOW)!.text).toHaveLength(1)
    const off = watchView(status({ ...W, edits: false, files: false, watching: 0 }), NOW)!
    expect(off.tone).toBe('muted')
    expect(off.text[0]).toContain('ODE_CODE_INDEX_WATCH=0')
  })
  it('last refresh: when, why, how many files, which files (+N more); busy while pending or running', () => {
    const last = { at: ago(30_000), ms: 42, parsed: 2, files: 40, reason: 'edit' as const, changed: ['src/a.ts', 'src/b/c.ts', 'd.py', 'e.go', 'f.rs'] }
    const v = watchView(status({ ...W, refreshes: 3, last }), NOW)!
    expect(v.last).toBe('Last refresh just now after the agent edited files: 2 files re-read in 42 ms.')
    expect(v.changed).toEqual(['src/a.ts', 'src/b/c.ts', 'd.py'])
    expect(v.more).toBe(2)
    expect(watchView(status({ ...W, last: { ...last, at: ago(5 * 60_000), parsed: 0, reason: 'file-watch', changed: [] } }), NOW)!.last).toBe('Last refresh 5m ago after files changed on disk: nothing needed re-reading in 42 ms.')
    expect(watchView(status({ ...W, last: { ...last, parsed: 1, reason: 'command' } }), NOW)!.last).toContain('after the agent ran a command: 1 file re-read')
    const busy = watchView(status({ ...W, pending: true, last }), NOW)!
    expect(busy).toMatchObject({ busy: true, last: 'Refreshing…', changed: [], more: 0 })
    expect(watchView(status({ ...W, running: true }), NOW)!.busy).toBe(true)
  })
  it('the headline says when the last load was a background refresh', () => {
    expect(indexHeadline(status(W, true, 'edit'), NOW).detail).toBe('Updated in the background 1m ago after the agent edited files, took 85 ms.')
    expect(indexHeadline(status(W, true), NOW).detail).toBe('Last loaded 1m ago, took 85 ms.')
  })
  it('older server without the field → no row', () => {
    expect(watchView(status(undefined), NOW)).toBeNull()
  })
  it('Chinese', () => {
    setLangPref('zh-CN')
    expect(reasonText('edit')).toBe('智能体改完文件后')
    const v = watchView(status({ ...W, refreshes: 1, last: { at: ago(30_000), ms: 42, parsed: 2, files: 40, reason: 'edit', changed: ['src/a.ts'] } }), NOW)!
    expect(v.text[0]).toContain('后台重新读取')
    expect(v.text[1]).toBe('正在留意 12 个文件夹里其它应用做出的改动。')
    expect(v.last).toContain('重新读取了 2 个文件')
    expect(indexHeadline(status(W, true, 'command'), NOW).detail).toContain('智能体运行命令后在后台更新')
  })
})

describe('Kept up to date (page)', () => {
  const page = (initial: CodeIndexResponse) => {
    const el = document.createElement('div')
    el.innerHTML = renderToStaticMarkup(createElement(CodeIndexPage, { client: {} as any, cwd: '/home/u/proj', home: '/home/u', onClose: () => {}, initial }))
    return el
  }
  it('row above the worker threads, with changed-file chips', () => {
    const el = page(status({ ...W, refreshes: 2, last: { at: ago(10_000), ms: 30, parsed: 1, files: 40, reason: 'edit', changed: ['src/deep/cart.ts', 'b.ts', 'c.ts', 'd.ts'] } }))
    const row = el.querySelector('[data-testid=ci-watch]')!
    expect(row.textContent).toContain('Kept up to date')
    expect(row.hasAttribute('data-busy')).toBe(false)
    expect([...row.querySelectorAll('.ci-watch-file')].map((x) => x.textContent)).toEqual(['cart.ts', 'b.ts', 'c.ts'])
    expect(row.querySelector('.ci-watch-file')!.getAttribute('title')).toBe('src/deep/cart.ts')
    expect(row.textContent).toContain('+1 more')
    const rows = [...el.querySelectorAll('.ci-rows')].pop()!
    expect([...rows.children].map((c) => c.getAttribute('data-testid'))).toEqual(['ci-watch', 'ci-workers'])
  })
  it('busy row shows a spinner and "Refreshing…"; no row for an older server', () => {
    const el = page(status({ ...W, running: true }))
    expect(el.querySelector('[data-testid=ci-watch]')!.hasAttribute('data-busy')).toBe(true)
    expect(el.querySelector('[data-testid=ci-watch-last]')!.textContent).toBe('Refreshing…')
    expect(page(status(undefined)).querySelector('[data-testid=ci-watch]')).toBeNull()
  })
})
