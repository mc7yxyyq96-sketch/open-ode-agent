// BL-070c tree-sitter: the Code index page says which parser reads declarations ("Reading declarations": built-in
// scanner, or tree-sitter with how many files fell back to the scanner). Copy is checked in English and Chinese.
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import type { CodeIndexResponse } from '@ode/server'
import { parserView } from '../src/renderer/src/lib/code-index'
import { CodeIndexPage } from '../src/renderer/src/ui/CodeIndex'
import { setLangPref } from '../src/renderer/src/i18n'

afterEach(() => setLangPref('en'))
type Parser = CodeIndexResponse['parser']
type Build = NonNullable<CodeIndexResponse['memory']['build']>
const BUILD: Build = { at: '2026-11-01T12:00:00Z', ms: 85, files: 40, parsed: 40, fromDisk: 0, worker: false, skipped: 0, excluded: 0, truncated: false, edges: 50, declarations: 300, languages: { ts: 40 } }

const status = (parser: Parser | undefined, build: Build | null = BUILD): CodeIndexResponse =>
  ({
    root: '/home/u/proj',
    memory: build ? { loaded: true, files: build.files, build } : { loaded: false, files: 0 },
    disk: { on: true, exists: false, bytes: 0 },
    cache: { dir: '/home/u/.ode/cache/repo-map', folders: 0, bytes: 0 },
    workers: { configured: false, running: 0, parsedFiles: 0, jobs: 0 },
    limits: { maxFiles: 3000, maxFileBytes: 300 * 1024 },
    rebuilding: false,
    watch: { edits: true, files: false, watching: 0, watchCapped: false, pending: false, running: false, refreshes: 0 },
    ...(parser ? { parser } : {}),
  }) as CodeIndexResponse

const TS: Parser = { setting: 'tree-sitter', active: 'tree-sitter', version: '0.25.10', grammars: [] }

describe('Reading declarations (words)', () => {
  it('scanner by default, with how to switch', () => {
    const v = parserView(status({ setting: 'scanner', active: 'scanner' }))!
    expect(v).toMatchObject({ tone: 'muted', title: 'Built-in scanner' })
    expect(v.text).toContain('ODE_REPO_MAP_PARSER=tree-sitter')
    expect(v.note).toBeUndefined()
  })
  it('asked for but not available → warn with the reason', () => {
    const v = parserView(status({ setting: 'tree-sitter', active: 'scanner', reason: 'web-tree-sitter is not installed' }))!
    expect(v.tone).toBe('warn')
    expect(v.title).toBe('Built-in scanner')
    expect(v.text).toBe('tree-sitter was turned on (ODE_REPO_MAP_PARSER) but isn’t available here (web-tree-sitter is not installed), so the built-in scanner is used.')
  })
  it('tree-sitter: version, fallbacks, an index still built by the scanner', () => {
    expect(parserView(status(TS, { ...BUILD, parser: 'tree-sitter', fallbacks: 0 }))).toMatchObject({ tone: 'ok', title: 'tree-sitter 0.25.10', note: 'Every file was read with tree-sitter.' })
    expect(parserView(status(TS, { ...BUILD, parser: 'tree-sitter', fallbacks: 1 }))!.note).toBe('1 file used the scanner instead (syntax errors or no grammar).')
    expect(parserView(status(TS, { ...BUILD, parser: 'tree-sitter', fallbacks: 1200 }))!.note).toBe('1,200 files used the scanner instead (syntax errors or no grammar).')
    expect(parserView(status(TS))!.note).toBe('The index in memory was built with the scanner; Rebuild index to read it with tree-sitter.')
    expect(parserView(status(TS, null))!.note).toBeUndefined()
    expect(parserView(status({ ...TS, version: undefined }))!.title).toBe('tree-sitter')
  })
  it('older server → no row', () => {
    expect(parserView(status(undefined))).toBeNull()
  })
  it('Chinese', () => {
    setLangPref('zh-CN')
    expect(parserView(status({ setting: 'scanner', active: 'scanner' }))!.title).toBe('内置扫描器')
    expect(parserView(status({ setting: 'tree-sitter', active: 'scanner', reason: 'x' }))!.text).toContain('（x）')
    expect(parserView(status(TS, { ...BUILD, parser: 'tree-sitter', fallbacks: 3 }))!.note).toBe('3 个文件改用了扫描器（有语法错误或没有语法）。')
    expect(parserView(status(TS))!.note).toContain('重建索引')
  })
})

describe('Reading declarations (page)', () => {
  const page = (initial: CodeIndexResponse) => {
    const el = document.createElement('div')
    el.innerHTML = renderToStaticMarkup(createElement(CodeIndexPage, { client: {} as any, cwd: '/home/u/proj', home: '/home/u', onClose: () => {}, initial }))
    return el
  }
  it('row after the worker threads, with the parser pill and the fallback note', () => {
    const el = page(status(TS, { ...BUILD, parser: 'tree-sitter', fallbacks: 2 }))
    const row = el.querySelector('[data-testid=ci-parser]')!
    expect(row.classList.contains('tone-ok')).toBe(true)
    expect(row.querySelector('.ci-parser-name')!.textContent).toBe('tree-sitter 0.25.10')
    expect(el.querySelector('[data-testid=ci-parser-note]')!.textContent).toBe('2 files used the scanner instead (syntax errors or no grammar).')
    const rows = [...el.querySelectorAll('.ci-rows')].pop()!
    expect([...rows.children].map((c) => c.getAttribute('data-testid'))).toEqual(['ci-watch', 'ci-workers', 'ci-parser'])
  })
  it('no row for an older server', () => {
    expect(page(status(undefined)).querySelector('[data-testid=ci-parser]')).toBeNull()
  })
})
