// native crash dumps (Electron crashReporter / Crashpad minidumps) kept on this computer, only while the
// user's crash-report switch is on, listed in About with Save as… and Delete. No upload path.
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DUMP_LIMITS, dumpFileName, dumpProcess, isDumpId, minidumpAnnotation, nativeMode, planDumpPrune, type DiagState, type NativeDump } from '../src/shared/diagnostics'
import { DiagnosticsStore } from '../src/main/diagnostics-store'
import { dumpLine, dumpSummary } from '../src/renderer/src/lib/onboarding'
import { DiagnosticsSection } from '../src/renderer/src/ui/Onboarding'
import { setLangPref } from '../src/renderer/src/i18n'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'

afterEach(() => setLangPref('en'))
const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')

/** Crashpad's layout for one annotation: u32 LE length + bytes, NUL-padded to 4. */
function record(s: string): Buffer {
  const b = Buffer.from(s, 'latin1')
  const out = Buffer.alloc(4 + b.length + ((4 - (b.length % 4)) % 4))
  out.writeUInt32LE(b.length, 0)
  b.copy(out, 4)
  return out
}
const fakeDump = (pairs: Array<[string, string]>, noise = 64) => Buffer.concat([Buffer.alloc(noise, 0xab), ...pairs.flatMap(([k, v]) => [record(k), record(v)]), Buffer.alloc(32, 0xcd)])
const UUID = (n: number) => `5d2af010-7fb9-41ed-b4f9-${String(n).padStart(12, '0')}`

describe('minidump annotations', () => {
  it('reads values with and without padding (renderer fills 8 bytes, browser is padded)', () => {
    const b = fakeDump([['prod', 'Electron'], ['ptype', 'renderer'], ['platform', 'linux'], ['_productName', 'Open Ode Agent']])
    expect(minidumpAnnotation(b, 'ptype')).toBe('renderer')
    expect(minidumpAnnotation(b, 'platform')).toBe('linux')
    expect(minidumpAnnotation(b, '_productName')).toBe('Open Ode Agent')
    expect(minidumpAnnotation(fakeDump([['ptype', 'browser']], 3), 'ptype')).toBe('browser')
  })
  it('ignores a missing key, a key inside a longer word, bad lengths and binary values', () => {
    expect(minidumpAnnotation(fakeDump([['prod', 'Electron']]), 'ptype')).toBeUndefined()
    expect(minidumpAnnotation(fakeDump([['xptype', 'renderer']]), 'ptype')).toBeUndefined()
    const bad = fakeDump([['ptype', 'renderer']])
    bad.writeUInt32LE(9999, bad.indexOf('renderer') - 4)
    expect(minidumpAnnotation(bad, 'ptype')).toBeUndefined()
    const bin = fakeDump([['ptype', 'abcd']])
    bin[bin.indexOf('abcd')] = 0x01
    expect(minidumpAnnotation(bin, 'ptype')).toBeUndefined()
    expect(minidumpAnnotation(Buffer.alloc(0), 'ptype')).toBeUndefined()
    // a false hit first, the real one later
    expect(minidumpAnnotation(Buffer.concat([Buffer.from('ptype garbage'), fakeDump([['ptype', 'gpu-process']])]), 'ptype')).toBe('gpu-process')
  })
  it('process types, ids, file names and the mode', () => {
    expect(['browser', 'renderer', 'gpu-process', 'utility', 'zygote', undefined].map(dumpProcess)).toEqual(['main', 'renderer', 'gpu', 'utility', 'other', 'other'])
    expect(isDumpId(UUID(1))).toBe(true)
    for (const bad of ['', '../x', 'a/b', 'a\\b', '.hidden', 'x'.repeat(65), 7, null]) expect(isDumpId(bad), String(bad)).toBe(false)
    expect(dumpFileName({ at: '2026-11-01T09:18:45.000Z', process: 'renderer' })).toBe('ode-agent-window-2026-11-01-0918.dmp')
    expect(dumpFileName({ at: 'nope', process: 'main' })).toBe('ode-agent-app-unknown.dmp')
    expect([nativeMode(false, 'startup'), nativeMode(true, 'startup'), nativeMode(true, 'later'), nativeMode(true, null)]).toEqual(['off', 'on', 'restart', 'restart'])
  })
})

describe('which dumps are kept', () => {
  const d = (id: string, min: number, size = 1000) => ({ id, at: new Date(Date.UTC(2026, 10, 1, 9, min)).toISOString(), size })
  it('drops dumps written after the switch was turned off, keeps older ones', () => {
    const list = [d('a', 1), d('b', 5), d('c', 9)]
    expect(planDumpPrune(list, { enabled: false, decidedAt: new Date(Date.UTC(2026, 10, 1, 9, 6)).toISOString() })).toEqual(['c'])
    expect(planDumpPrune(list, { enabled: true, decidedAt: new Date(Date.UTC(2026, 10, 1, 9, 6)).toISOString() })).toEqual([])
    expect(planDumpPrune(list, { enabled: false })).toEqual([])
  })
  it('keeps the newest N and stays under the size cap', () => {
    const many = Array.from({ length: 25 }, (_, i) => d(`x${i}`, i))
    const drop = planDumpPrune(many, { enabled: true })
    expect(drop).toHaveLength(25 - DUMP_LIMITS.keep)
    expect(drop).toContain('x0')
    expect(drop).not.toContain('x24')
    expect(planDumpPrune([d('big', 1, 40), d('new', 2, 30)], { enabled: true, totalBytes: 50 })).toEqual(['big'])
  })
})

describe('DiagnosticsStore native dumps (temp folder)', () => {
  const setup = () => {
    const dir = mkdtempSync(join(tmpdir(), 'bl203i-'))
    const store = new DiagnosticsStore(dir, { version: '0.2.0', platform: 'linux-x64', home: '/home/yuze' })
    const pending = join(store.nativeDir, 'pending')
    mkdirSync(pending, { recursive: true })
    writeFileSync(join(store.nativeDir, 'settings.dat'), 'crashpad')
    const put = (id: string, ptype: string, minutesAgo: number, sub = pending) => {
      mkdirSync(sub, { recursive: true })
      const f = join(sub, `${id}.dmp`)
      writeFileSync(f, fakeDump([['ptype', ptype]]))
      writeFileSync(join(sub, `${id}.meta`), 'meta')
      const t = new Date(Date.now() - minutesAgo * 60_000)
      utimesSync(f, t, t)
      return f
    }
    return { dir, store, pending, put, done: () => rmSync(dir, { recursive: true, force: true }) }
  }
  it('lists dumps newest first with their process; ignores half-written and odd files', () => {
    const { store, pending, put, done } = setup()
    put(UUID(1), 'renderer', 10)
    put(UUID(2), 'browser', 1)
    put(UUID(3), 'gpu-process', 5, join(store.nativeDir, 'completed'))
    put(UUID(4), 'renderer', 2, join(store.nativeDir, 'new')) // Crashpad still writing
    writeFileSync(join(pending, 'notes.txt'), 'x')
    writeFileSync(join(pending, '..evil.dmp'), 'x')
    const list = store.nativeDumps()
    expect(list.map((x) => [x.id, x.process])).toEqual([
      [UUID(2), 'main'],
      [UUID(3), 'gpu'],
      [UUID(1), 'renderer'],
    ])
    expect(list[0].size).toBeGreaterThan(0)
    done()
  })
  it('dumpPath only resolves known ids; delete removes .dmp + .meta and keeps Crashpad settings', () => {
    const { store, put, done } = setup()
    const f1 = put(UUID(1), 'renderer', 3)
    put(UUID(2), 'browser', 1)
    expect(store.dumpPath(UUID(1))).toBe(f1)
    expect(store.dumpPath('../../etc/passwd')).toBeNull()
    expect(store.dumpPath(UUID(9))).toBeNull()
    expect(store.deleteDumps('../x')).toBe(0)
    expect(store.deleteDumps(UUID(1))).toBe(1)
    expect(existsSync(f1)).toBe(false)
    expect(existsSync(f1.replace('.dmp', '.meta'))).toBe(false)
    expect(store.deleteDumps('all')).toBe(1)
    expect(store.nativeDumps()).toEqual([])
    expect(existsSync(join(store.nativeDir, 'settings.dat'))).toBe(true)
    done()
  })
  it('after the switch goes off, new dumps are pruned and older ones stay; clearing crash reports leaves dumps alone', () => {
    const { store, put, done } = setup()
    store.setEnabled(true)
    put(UUID(1), 'renderer', 30)
    store.setEnabled(false)
    put(UUID(2), 'browser', -1) // written after "off"
    expect(store.pruneNative()).toBe(1)
    expect(store.nativeDumps().map((x) => x.id)).toEqual([UUID(1)])
    store.clear('all')
    expect(store.nativeDumps()).toHaveLength(1)
    done()
  })
})

describe('About → native crash dumps', () => {
  const base: DiagState = { crashReports: true, crashes: [], feedback: 0, folder: '~/.config/Ode Agent/diagnostics', onboardingAuto: false }
  const dumps: NativeDump[] = [
    { id: UUID(2), at: new Date().toISOString(), size: 409 * 1024, process: 'main' },
    { id: UUID(1), at: new Date().toISOString(), size: 125 * 1024, process: 'renderer' },
  ]
  const html = (d: DiagState) => renderToStaticMarkup(createElement(DiagnosticsSection, { diag: d, onFeedback: () => {} }))
  it('summary states', () => {
    expect(dumpSummary(undefined).show).toBe(false)
    expect(dumpSummary({ ...base, crashReports: false, native: 'off', dumps: [] }).show).toBe(false)
    expect(dumpSummary({ ...base, native: 'on', dumps: [] })).toMatchObject({ show: true, tone: 'ok', title: 'Watching for hard crashes: none so far' })
    expect(dumpSummary({ ...base, native: 'restart', dumps: [] })).toMatchObject({ tone: 'warn', detail: expect.stringContaining('Restart Open Ode Agent') })
    expect(dumpSummary({ ...base, native: 'on', dumps }).title).toBe('2 dumps saved (534 KB)')
    expect(dumpSummary({ ...base, crashReports: false, native: 'off', dumps: dumps.slice(0, 1) })).toMatchObject({ tone: 'off', title: '1 dump saved (409 KB)' })
    expect(dumpLine(dumps[1])).toMatchObject({ process: 'Window', size: '125 KB' })
  })
  it('lists dumps with Save as…, the privacy note and Delete dumps; hidden when off and empty', () => {
    const on = html({ ...base, native: 'on', dumps })
    expect(on).toContain('Native crash dumps')
    expect(on.match(/data-testid="dump-row"/g)).toHaveLength(2)
    expect(on).toContain('data-testid="dump-save"')
    expect(on).toContain('data-testid="dumps-clear"')
    expect(on).toContain('snapshot of memory')
    expect(on).toContain('>App<')
    expect(html({ ...base, crashReports: false, native: 'off', dumps: [] })).not.toContain('data-testid="dumps"')
    const watching = html({ ...base, native: 'on', dumps: [] })
    expect(watching).toContain('data-testid="dumps"')
    expect(watching).not.toContain('dumps-clear')
  })
  it('zh', () => {
    setLangPref('zh-CN')
    const s = html({ ...base, native: 'on', dumps })
    expect(s).toContain('原生崩溃转储')
    expect(s).toContain('已保存 2 个转储（534 KB）')
    expect(s).toContain('删除转储')
    expect(s).toContain('窗口')
    for (const k of ['{n} dump saved ({size})', '{n} dumps saved ({size})', '{n} more in the folder', 'Restart Open Ode Agent once so windows that were already open are covered too.', 'Helper', 'Delete all crash dumps?']) expect((ZH_CN as Record<string, string>)[k], k).toBeTruthy()
  })
})

describe('wiring: local only, consent first', () => {
  it('the crash reporter never uploads and starts only behind the switch', () => {
    const m = src('src/main/diagnostics.ts')
    expect(m).toContain('uploadToServer: false')
    expect(m).toContain("submitURL: ''")
    expect(m).not.toMatch(/https?:\/\//)
    expect(m).toMatch(/if \(store\.enabled\) startNativeDumps\('startup'\)/)
    expect(m).toMatch(/if \(on\) startNativeDumps\('later'\)/)
    expect(m).toContain("app.setPath('crashDumps'")
    expect(m.match(/crashReporter\.start\(/g)).toHaveLength(1)
    const idx = src('src/main/index.ts')
    expect(idx.indexOf('startNativeDumpsEarly()')).toBeGreaterThan(0)
    expect(idx.indexOf('startNativeDumpsEarly()')).toBeLessThan(idx.indexOf('app.whenReady()'))
    expect(idx).not.toMatch(/crashReporter\.start/)
  })
  it('the bridge exposes Save as / Delete with sender checks', () => {
    const pre = src('src/preload/index.ts')
    expect(pre).toContain("ipcRenderer.invoke('diag:dump-save', id)")
    expect(pre).toContain("ipcRenderer.invoke('diag:dump-delete', id)")
    const m = src('src/main/diagnostics.ts')
    for (const ch of ['diag:dump-save', 'diag:dump-delete']) expect(m).toMatch(new RegExp(`ipcMain\\.handle\\('${ch}', (async )?\\(e, id: unknown\\) => \\{\\n\\s+(const win = )?own\\(e\\)`))
  })
})
