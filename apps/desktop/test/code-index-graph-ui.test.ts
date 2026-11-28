// BL-070c: big folders are linked (imports + references) and ranked in a background thread. The Code index page says
// so in "How it was loaded", counts linked graphs on the background-threads row, and tells how to raise the file cap
// when a folder was cut off. English and Chinese.
import { afterEach, describe, expect, it } from 'vitest'
import type { CodeIndexResponse } from '@ode/server'
import { buildSource, indexNotes, workerText } from '../src/renderer/src/lib/code-index'
import { setLangPref } from '../src/renderer/src/i18n'

afterEach(() => setLangPref('en'))
const s = (over: Partial<NonNullable<CodeIndexResponse['memory']['build']>> = {}): CodeIndexResponse => ({
  root: '/home/u/proj',
  memory: { loaded: true, files: 2400, build: { at: '2026-11-01T12:00:00Z', ms: 2100, files: 2400, parsed: 2400, fromDisk: 0, worker: true, skipped: 0, excluded: 0, truncated: false, edges: 9000, declarations: 20000, languages: { ts: 2400 }, ...over } },
  disk: { on: true, file: '/x.json', exists: false, bytes: 0 },
  cache: { dir: '/c', folders: 0, bytes: 0 },
  workers: { configured: true, running: 2, parsedFiles: 2400, jobs: 8, graphs: 1, ranks: 2 },
  limits: { maxFiles: 3000, maxFileBytes: 512 * 1024 },
  rebuilding: false,
})

describe('code graph in a worker: page words (BL-070c)', () => {
  it('says when the links were built in a background thread', () => {
    expect(buildSource(s({ graph: { ms: 640, worker: true } }))).toBe('2,400 files read in background threads, all of them new or changed. Imports and references were linked in a background thread (640 ms).')
    expect(buildSource(s({ graph: { ms: 40, worker: false } }))).toBe('2,400 files read in background threads, all of them new or changed.')
    expect(buildSource(s())).toBe('2,400 files read in background threads, all of them new or changed.')
  })

  it('counts linked graphs on the threads row', () => {
    expect(workerText(s().workers).text).toBe('2 threads running · 2,400 files read in them so far · 1 code graph linked')
    expect(workerText({ configured: true, running: 1, parsedFiles: 0, jobs: 0 }).text).toBe('1 thread running · not needed yet (small jobs are read inline)')
  })

  it('tells how to raise the cap when a folder was cut off', () => {
    expect(indexNotes(s({ skipped: 500, truncated: true }))).toEqual([
      '500 files left out: over 512 KB or past the 3,000-file cap.',
      'Big folder? Raise the cap with ODE_REPO_MAP_MAX_FILES (up to 50,000 files) and restart the app.',
    ])
    expect(indexNotes(s({ skipped: 2 }))).toEqual(['2 files left out: over 512 KB or past the 3,000-file cap.'])
  })

  it('Chinese', () => {
    setLangPref('zh-CN')
    expect(buildSource(s({ graph: { ms: 640, worker: true } }))).toContain('导入和引用关系已在后台线程中建立')
    expect(workerText(s().workers).text).toContain('已建立 1 个代码关系图')
    expect(indexNotes(s({ skipped: 1, truncated: true }))[1]).toContain('ODE_REPO_MAP_MAX_FILES')
  })
})
