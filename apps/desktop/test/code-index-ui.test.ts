// BL-070c: Settings → Code index. The page explains what the agent's code tools know about this folder (files,
// declarations, links, languages, how the last load got its files), the disk cache behind it and the background
// threads, with Rebuild index / Clear / Clear all… (inline confirm). Copy is checked in English and Chinese.
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { CodeIndexResponse } from '@ode/server'
import { buildSource, clearedNote, diskText, indexHeadline, indexNotes, indexTiles, langShares, msText, rebuiltNote, whenText, workerText } from '../src/renderer/src/lib/code-index'
import { CodeIndexPage } from '../src/renderer/src/ui/CodeIndex'
import { setLangPref } from '../src/renderer/src/i18n'

const desktop = resolve(import.meta.dirname, '..')
afterEach(() => setLangPref('en'))
const NOW = Date.parse('2026-11-01T12:00:00Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()

const base: CodeIndexResponse = {
  root: '/home/u/proj',
  memory: { loaded: false, files: 0 },
  disk: { on: true, file: '/home/u/.ode/cache/repo-map/0123456789abcdef0123.json', exists: false, bytes: 0 },
  cache: { dir: '/home/u/.ode/cache/repo-map', folders: 0, bytes: 0 },
  workers: { configured: false, running: 0, parsedFiles: 0, jobs: 0 },
  limits: { maxFiles: 5000, maxFileBytes: 512 * 1024 },
  rebuilding: false,
}
const built = (over: Partial<NonNullable<CodeIndexResponse['memory']['build']>> = {}): CodeIndexResponse => ({
  ...base,
  memory: {
    loaded: true,
    files: 1240,
    build: { at: ago(120_000), ms: 1840, files: 1240, parsed: 1240, fromDisk: 0, worker: true, skipped: 0, excluded: 0, truncated: false, edges: 3210, declarations: 9876, languages: { ts: 900, py: 300, go: 40 }, ...over },
  },
  disk: { ...base.disk, exists: true, bytes: 2_400_000, savedAt: ago(60_000) },
  cache: { ...base.cache, folders: 3, bytes: 5_000_000 },
})

describe('code index words', () => {
  it('headline: not indexed / saved on disk / indexed / truncated / rebuilding', () => {
    expect(indexHeadline(base, NOW)).toMatchObject({ tone: 'muted', title: 'Not indexed yet' })
    const saved = indexHeadline({ ...base, disk: { ...base.disk, exists: true, bytes: 10, savedAt: ago(3 * 3600_000) } }, NOW)
    expect(saved.title).toBe('Saved on disk, not loaded yet')
    expect(saved.detail).toContain('3h ago')
    const ok = indexHeadline(built(), NOW)
    expect(ok).toEqual({ tone: 'ok', title: 'Indexed 1,240 source files', detail: 'Last loaded 2m ago, took 1.8 s.' })
    expect(indexHeadline(built({ files: 1 }), NOW).title).toBe('Indexed 1 source file')
    const cut = indexHeadline(built({ truncated: true }), NOW)
    expect(cut.tone).toBe('warn')
    expect(cut.detail).toContain('more than 5,000 source files')
    expect(indexHeadline({ ...built(), rebuilding: true }, NOW).title).toBe('Indexing…')
  })
  it('times: just now, minutes ago, old dates without "ago", ms vs s', () => {
    expect(whenText(ago(5_000), NOW)).toBe('just now')
    expect(whenText(ago(10 * 60_000), NOW)).toBe('10m ago')
    expect(whenText(ago(30 * 86400_000), NOW)).not.toContain('ago')
    expect(msText(420)).toBe('420 ms')
    expect(msText(2500)).toBe('2.5 s')
  })
  it('tiles, language shares that add up to 100, and where files came from', () => {
    expect(indexTiles(built()).map((x) => `${x.label}=${x.value}`)).toEqual(['Files=1,240', 'Declarations=9,876', 'Links=3,210', 'On disk=2.3 MB'])
    expect(indexTiles(base).map((x) => x.value)).toEqual(['—', '—', '—', '—'])
    const s = langShares({ ts: 900, py: 300, go: 40, rust: 1 })
    expect(s.map((x) => x.label)).toEqual(['TypeScript', 'Python', 'Go', 'Rust'])
    expect(s.reduce((a, x) => a + x.pct, 0)).toBe(100)
    expect(s.every((x) => x.pct >= 1)).toBe(true)
    expect(langShares({})).toEqual([])
    expect(buildSource(built())).toBe('1,240 files read in background threads, all of them new or changed.')
    expect(buildSource(built({ parsed: 3, worker: false, fromDisk: 1237 }))).toBe('3 files read; 1,237 unchanged from the disk cache.')
    expect(buildSource(built({ parsed: 1, worker: false }))).toBe('1 file read; 1,239 unchanged from memory.')
    expect(buildSource(built({ parsed: 0, fromDisk: 1240 }))).toContain('All 1,240 files came from the disk cache')
    expect(buildSource(built({ parsed: 0 }))).toBe('Nothing changed: every file came from memory.')
    expect(buildSource(base)).toBeNull()
  })
  it('notes, disk rows, worker row, clear and rebuild notes', () => {
    expect(indexNotes(built({ skipped: 2, excluded: 1 }))).toEqual(['2 files left out: over 512 KB or past the 5,000-file cap.', '1 file hidden by your deny rules (the agent can’t read it).'])
    expect(indexNotes(built())).toEqual([])
    expect(diskText(built(), NOW)).toEqual({ folder: '2.3 MB, saved 1m ago', all: '3 folders, 4.8 MB in total' })
    expect(diskText(base, NOW)).toEqual({ folder: 'Nothing saved for this folder yet.', all: 'Empty' })
    expect(diskText({ ...base, disk: { on: false, exists: false, bytes: 0 } }, NOW).folder).toContain('ODE_REPO_MAP_CACHE=0')
    expect(workerText(base.workers)).toMatchObject({ tone: 'muted' })
    expect(workerText({ configured: true, running: 2, parsedFiles: 812, jobs: 4 })).toEqual({ tone: 'ok', text: '2 threads running · 812 files read in them so far' })
    expect(workerText({ configured: true, running: 0, parsedFiles: 0, jobs: 0 }).text).toBe('idle · not needed yet (small jobs are read inline)')
    expect(workerText({ configured: true, running: 0, parsedFiles: 0, jobs: 0, failed: 'worker crashed' })).toMatchObject({ tone: 'warn' })
    expect(clearedNote({ files: 0, bytes: 0 }, true)).toBe('The cache was already empty.')
    expect(clearedNote({ files: 1, bytes: 2048 }, false)).toContain('Cleared this folder’s index (2.0 KB)')
    expect(clearedNote({ files: 3, bytes: 5_000_000 }, true)).toContain('Cleared 3 cached folders (4.8 MB)')
    expect(rebuiltNote(built())).toBe('Rebuilt: 1,240 files in 1.8 s.')
  })
  it('Chinese', () => {
    setLangPref('zh-CN')
    expect(indexHeadline(built(), NOW)).toEqual({ tone: 'ok', title: '已索引 1,240 个源文件', detail: '上次加载于2 分钟前，用时 1.8 秒。' })
    expect(indexHeadline(base, NOW).title).toBe('还没有索引')
    expect(indexTiles(built()).map((x) => x.label)).toEqual(['文件', '声明', '关联', '磁盘占用'])
    expect(buildSource(built({ parsed: 3, worker: false, fromDisk: 1237 }))).toBe('读取了 3 个文件；1,237 个未改动，来自磁盘缓存。')
    expect(diskText(built(), NOW).all).toBe('3 个文件夹，共 4.8 MB')
    expect(workerText({ configured: true, running: 1, parsedFiles: 5, jobs: 1 }).text).toBe('1 个线程运行中 · 目前已在其中读取 5 个文件')
    expect(clearedNote({ files: 0, bytes: 0 }, true)).toBe('缓存本来就是空的。')
  })
})

describe('Code index page', () => {
  const client = {} as any
  const page = (initial?: CodeIndexResponse, cwd = '/home/u/proj') => {
    const el = document.createElement('div')
    el.innerHTML = renderToStaticMarkup(createElement(CodeIndexPage, { client, cwd, home: '/home/u', onClose: () => {}, initial }))
    return el
  }
  it('indexed folder: card, tiles, languages, disk rows with Clear and Clear all…, workers', () => {
    const el = page(built())
    expect(el.querySelector('[data-testid=ci-card]')!.getAttribute('data-tone')).toBe('ok')
    expect(el.querySelector('.ci-root')!.textContent).toBe('~/proj')
    expect(el.querySelectorAll('.ci-tile')).toHaveLength(4)
    expect(el.querySelectorAll('.ci-seg')).toHaveLength(3)
    expect(el.querySelector('[data-testid=ci-rebuild]')!.textContent).toContain('Rebuild index')
    expect((el.querySelector('[data-testid=ci-clear]') as HTMLButtonElement).disabled).toBe(false)
    expect(el.querySelector('[data-testid=ci-clear-all]')!.textContent).toContain('Clear all…')
    expect(el.querySelector('[data-testid=ci-workers]')!.textContent).toContain('Worker threads')
    expect(el.querySelector('.rm-foot')!.textContent).toContain('~/.ode/cache/repo-map')
  })
  it('nothing indexed: Clear buttons are disabled, no language bar', () => {
    const el = page(base)
    expect(el.textContent).toContain('Not indexed yet')
    expect((el.querySelector('[data-testid=ci-clear]') as HTMLButtonElement).disabled).toBe(true)
    expect((el.querySelector('[data-testid=ci-clear-all]') as HTMLButtonElement).disabled).toBe(true)
    expect(el.querySelector('[data-testid=ci-langs]')).toBeNull()
  })
  it('disk cache off hides the "All cached folders" row; no folder asks to open one', () => {
    expect(page({ ...base, disk: { on: false, exists: false, bytes: 0 } }).querySelector('[data-testid=ci-disk-all]')).toBeNull()
    expect(page(undefined, '').textContent).toContain('Open a folder first')
  })
  it('wired into the app: palette command, lazy page, styles', () => {
    // BL-342: palette run lives in ui/app-commands.tsx; overlay mount stays in App.tsx
    const app =
      readFileSync(resolve(desktop, 'src/renderer/src/App.tsx'), 'utf8') +
      readFileSync(resolve(desktop, 'src/renderer/src/ui/app-commands.tsx'), 'utf8')
    expect(app).toContain("run: () => setOverlay({ kind: 'codeIndex' })")
    expect(app).toContain("overlay?.kind === 'codeIndex'")
    expect(readFileSync(resolve(desktop, 'src/renderer/src/ui/LazyPages.tsx'), 'utf8')).toContain("import('./CodeIndex')")
    const css = readFileSync(resolve(desktop, 'src/renderer/src/styles.css'), 'utf8')
    for (const c of ['.ci-card', '.ci-tiles', '.ci-langbar', '.ci-row', '.ci-confirm', '.lang-ts']) expect(css).toContain(c)
  })
})
