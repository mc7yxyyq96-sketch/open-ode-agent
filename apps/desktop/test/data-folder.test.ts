// BL-203h: the data folder is "Ode Agent", copied once from the old "@ode/desktop" folder (never deleted)
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findLegacyFolder, meaningfulEntries, moveDataFolder } from '../src/main/data-folder'
import { DATA_FOLDER_NAME, MOVE_RECORD, MOVED_MARKER, formatBytes, tilde, type DataFolderState } from '../src/shared/data-folder'
import { DataFolderCard, dataFolderNote } from '../src/renderer/src/ui/DataFolder'
import { setLangPref } from '../src/renderer/src/i18n'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'

const root = join(import.meta.dirname, '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')
const dirs: string[] = []
afterEach(() => {
  setLangPref('en')
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const appData = () => {
  const d = mkdtempSync(join(tmpdir(), 'hi-df-'))
  dirs.push(d)
  return d
}
const NOW = () => new Date('2026-11-01T13:30:00.000Z')
/** an older build's folder: keys (0600), diagnostics (0700 dir), renderer storage, caches and lock files */
function seedOld(base: string, parts = ['@agent', 'desktop']) {
  const old = join(base, ...parts)
  mkdirSync(join(old, 'diagnostics', 'native'), { recursive: true, mode: 0o700 })
  writeFileSync(join(old, 'connection-keys.json'), '{"deepseek":"ENC"}', { mode: 0o600 })
  writeFileSync(join(old, 'diagnostics', 'settings.json'), '{"crashReports":true}', { mode: 0o600 })
  mkdirSync(join(old, 'Local Storage', 'leveldb'), { recursive: true })
  writeFileSync(join(old, 'Local Storage', 'leveldb', '000003.log'), 'x'.repeat(100))
  writeFileSync(join(old, 'Local State'), '{}')
  mkdirSync(join(old, 'Cache', 'Cache_Data'), { recursive: true })
  writeFileSync(join(old, 'Cache', 'Cache_Data', 'big'), 'c'.repeat(5000))
  symlinkSync('host-123', join(old, 'SingletonLock'))
  return old
}
const snapshot = (d: string): string[] => {
  const out: string[] = []
  const walk = (p: string, rel: string) => {
    for (const e of readdirSync(p, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name
      out.push(r)
      if (e.isDirectory()) walk(join(p, e.name), r)
    }
  }
  walk(d, '')
  return out.sort()
}

describe('moveDataFolder', () => {
  it('fresh install: nothing older, nothing created', () => {
    const base = appData()
    const r = moveDataFolder({ appData: base, packaged: true, now: NOW })
    expect(r).toEqual({ dir: join(base, DATA_FOLDER_NAME), status: 'fresh' })
    expect(readdirSync(base)).toEqual([])
  })

  it('copies the old folder once, keeps modes, skips caches and locks, leaves the old folder intact', () => {
    const base = appData()
    const old = seedOld(base)
    const before = snapshot(old)
    const r = moveDataFolder({ appData: base, packaged: true, now: NOW, version: '0.2.0' })
    const target = join(base, DATA_FOLDER_NAME)
    expect(r).toMatchObject({ dir: target, status: 'migrated', from: old, movedAt: '2026-11-01T13:30:00.000Z', files: 4 })
    expect(r.bytes).toBe('{"deepseek":"ENC"}'.length + '{"crashReports":true}'.length + 100 + 2)
    expect(readFileSync(join(target, 'connection-keys.json'), 'utf8')).toBe('{"deepseek":"ENC"}')
    expect(readFileSync(join(target, 'diagnostics', 'settings.json'), 'utf8')).toBe('{"crashReports":true}')
    expect(existsSync(join(target, 'Local Storage', 'leveldb', '000003.log'))).toBe(true)
    expect(existsSync(join(target, 'Cache'))).toBe(false)
    expect(existsSync(join(target, 'SingletonLock'))).toBe(false)
    expect(statSync(join(target, 'connection-keys.json')).mode & 0o777).toBe(0o600)
    expect(statSync(join(target, 'diagnostics')).mode & 0o777).toBe(0o700)
    // the old folder: every file still there, plus the note
    expect(snapshot(old)).toEqual([...before, MOVED_MARKER].sort())
    expect(readFileSync(join(old, 'connection-keys.json'), 'utf8')).toBe('{"deepseek":"ENC"}')
    expect(readFileSync(join(old, MOVED_MARKER), 'utf8')).toContain(target)
    const rec = JSON.parse(readFileSync(join(target, MOVE_RECORD), 'utf8'))
    expect(rec).toMatchObject({ from: old, movedAt: '2026-11-01T13:30:00.000Z', files: 4, version: '0.2.0' })
    expect(statSync(join(target, MOVE_RECORD)).mode & 0o777).toBe(0o600)
    expect(readdirSync(base).sort()).toEqual(['@agent', DATA_FOLDER_NAME])
  })

  it('later starts: moved-before, never copies again even if the old folder changes', () => {
    const base = appData()
    const old = seedOld(base)
    moveDataFolder({ appData: base, packaged: true, now: NOW })
    writeFileSync(join(old, 'editor.json'), '{}')
    writeFileSync(join(base, DATA_FOLDER_NAME, 'connection-keys.json'), '{"new":1}')
    const r = moveDataFolder({ appData: base, packaged: true, now: () => new Date('2026-12-01T00:00:00Z') })
    expect(r).toMatchObject({ status: 'moved-before', from: old, movedAt: '2026-11-01T13:30:00.000Z', files: 4 })
    expect(existsSync(join(base, DATA_FOLDER_NAME, 'editor.json'))).toBe(false)
    expect(readFileSync(join(base, DATA_FOLDER_NAME, 'connection-keys.json'), 'utf8')).toBe('{"new":1}')
  })

  it('the new folder already has data we did not copy: use it, leave both alone', () => {
    const base = appData()
    const old = seedOld(base)
    const target = join(base, DATA_FOLDER_NAME)
    mkdirSync(target)
    writeFileSync(join(target, 'update.json'), '{"auto":false}')
    const before = snapshot(old)
    const r = moveDataFolder({ appData: base, packaged: true, now: NOW })
    expect(r).toEqual({ dir: target, status: 'kept-new', from: old })
    expect(snapshot(old)).toEqual(before)
    expect(snapshot(target)).toEqual(['update.json'])
  })

  it('a failed copy keeps using the old folder, removes only its own partial copy, and tries again next start', () => {
    const base = appData()
    const old = seedOld(base)
    const before = snapshot(old)
    const r = moveDataFolder({
      appData: base,
      packaged: true,
      now: NOW,
      copy: (from, to) => {
        mkdirSync(to)
        writeFileSync(join(to, 'half'), '1')
        throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
      },
    })
    expect(r).toEqual({ dir: old, status: 'failed', from: old, error: 'ENOSPC: no space left on device' })
    expect(snapshot(old)).toEqual(before)
    expect(readdirSync(base)).toEqual(['@agent'])
    expect(moveDataFolder({ appData: base, packaged: true, now: NOW }).status).toBe('migrated')
  })

  it('replaces a leftover partial copy from a crashed attempt', () => {
    const base = appData()
    seedOld(base)
    mkdirSync(join(base, `${DATA_FOLDER_NAME}.moving-42`))
    writeFileSync(join(base, `${DATA_FOLDER_NAME}.moving-42`, 'stale'), '1')
    const r = moveDataFolder({ appData: base, packaged: true, now: NOW, pid: 42 })
    expect(r.status).toBe('migrated')
    expect(existsSync(join(base, DATA_FOLDER_NAME, 'stale'))).toBe(false)
    expect(existsSync(join(base, `${DATA_FOLDER_NAME}.moving-42`))).toBe(false)
  })

  it('a new folder holding only lock files gets the data moved in next to them', () => {
    const base = appData()
    seedOld(base)
    const target = join(base, DATA_FOLDER_NAME)
    mkdirSync(target)
    symlinkSync('host-9', join(target, 'SingletonLock'))
    const r = moveDataFolder({ appData: base, packaged: true, now: NOW })
    expect(r.status).toBe('migrated')
    expect(snapshot(target)).toContain('connection-keys.json')
    expect(snapshot(target)).toContain('SingletonLock')
    expect(readdirSync(base).sort()).toEqual(['@agent', DATA_FOLDER_NAME])
  })

  it('ignores an old folder with nothing but locks/caches, or one already marked as moved', () => {
    const base = appData()
    const old = join(base, '@agent', 'desktop')
    mkdirSync(join(old, 'GPUCache'), { recursive: true })
    symlinkSync('x', join(old, 'SingletonLock'))
    expect(meaningfulEntries(old)).toEqual([])
    expect(moveDataFolder({ appData: base, packaged: true, now: NOW }).status).toBe('fresh')
    writeFileSync(join(old, 'update.json'), '{}')
    writeFileSync(join(old, MOVED_MARKER), 'moved')
    expect(findLegacyFolder(base, true)).toBeUndefined()
  })

  it("dev runs also take a generic 'Electron' folder, but only when it holds Ode Agent's own files", () => {
    const base = appData()
    const generic = join(base, 'Electron')
    mkdirSync(join(generic, 'Local Storage'), { recursive: true })
    writeFileSync(join(generic, 'Preferences'), '{}')
    expect(findLegacyFolder(base, false)).toBeUndefined()
    writeFileSync(join(generic, 'editor.json'), '{}')
    expect(findLegacyFolder(base, false)).toBe(generic)
    expect(findLegacyFolder(base, true)).toBeUndefined()
    seedOld(base)
    expect(findLegacyFolder(base, false)).toBe(join(base, '@agent', 'desktop'))
  })

  it('the default copy is fs.cpSync (sanity: the hook signature matches)', () => {
    const base = appData()
    seedOld(base)
    let called = 0
    const r = moveDataFolder({ appData: base, packaged: true, now: NOW, copy: (a, b, f) => (called++, cpSync(a, b, { recursive: true, filter: f })) })
    expect(called).toBe(1)
    expect(r.status).toBe('migrated')
  })
})

describe('About → Data folder', () => {
  const migrated: DataFolderState = { status: 'migrated', folder: '~/.config/Ode Agent', oldFolder: '~/.config/@ode/desktop', movedAt: '2026-11-01T13:30:00.000Z', files: 12, bytes: 48_300 }
  it('helpers', () => {
    expect(tilde('/home/yuze/.config/Ode Agent', '/home/yuze')).toBe('~/.config/Ode Agent')
    expect(tilde('/home/yuzeX/a', '/home/yuze')).toBe('/home/yuzeX/a')
    expect([formatBytes(77), formatBytes(2048), formatBytes(48_300), formatBytes(5 * 1024 * 1024)]).toEqual(['77 B', '2.0 KB', '47 KB', '5.0 MB'])
  })
  it('notes per state', () => {
    expect(dataFolderNote(migrated)).toMatchObject({ tone: 'ok' })
    expect(dataFolderNote(migrated)!.text).toContain('12 files, 47 KB')
    expect(dataFolderNote(migrated)!.text).toContain('kept as it was')
    expect(dataFolderNote({ ...migrated, oldFolder: undefined })!.text).not.toContain('kept')
    expect(dataFolderNote({ status: 'failed', folder: '~/.config/@ode/desktop', error: 'ENOSPC: x' })).toMatchObject({ tone: 'warn' })
    expect(dataFolderNote({ status: 'failed', folder: 'f', error: 'ENOSPC: x' })!.text).toContain('Nothing was deleted')
    expect(dataFolderNote({ status: 'kept-new', folder: 'f', oldFolder: 'o' })).toMatchObject({ tone: 'muted' })
    expect(dataFolderNote({ status: 'fresh', folder: 'f' })).toBeNull()
    expect(dataFolderNote({ status: 'override', folder: 'f' })).toBeNull()
  })
  it('renders the folder in use, the note and the old folder', () => {
    const html = renderToStaticMarkup(createElement(DataFolderCard, { s: migrated }))
    expect(html).toContain('data-status="migrated"')
    expect(html).toContain('~/.config/Ode Agent')
    expect(html).toContain('~/.config/@ode/desktop')
    expect(html).toContain('data-testid="df-open-old"')
    const fresh = renderToStaticMarkup(createElement(DataFolderCard, { s: { status: 'fresh', folder: '~/.config/Ode Agent' } }))
    expect(fresh).not.toContain('df-note')
    expect(fresh).toContain('data-testid="df-open"')
  })
  it('zh', () => {
    setLangPref('zh-CN')
    const html = renderToStaticMarkup(createElement(DataFolderCard, { s: migrated }))
    expect(html).toContain('数据文件夹')
    expect(html).toContain('旧文件夹原样保留')
    expect(html).toContain('12 个文件，47 KB')
    for (const k of ['Data folder', 'Show old folder', 'Old folder', 'In use']) expect(ZH_CN[k]).toBeTruthy()
  })
})

describe('wiring', () => {
  it('index.ts imports the boot module first, before anything can open userData', () => {
    const src = read('src/main/index.ts')
    const firstImport = src.split('\n').find((l) => l.startsWith('import '))
    expect(firstImport).toBe("import './data-folder-boot'")
    expect(src).toContain('setupDataFolder()')
  })
  it('boot: honours --user-data-dir, sets userData, never renames the app (keychain entry) or deletes anything', () => {
    const src = read('src/main/data-folder-boot.ts') + read('src/main/data-folder.ts')
    expect(src).toContain("hasSwitch('user-data-dir')")
    expect(src).toContain("app.setPath('userData', r.dir)")
    expect(src).not.toMatch(/app\.setName\(/)
    // the only rmSync calls target our own temp copy
    for (const m of src.matchAll(/rmSync\(([^,]+),/g)) expect(m[1]!.trim()).toBe('tmp')
    expect(src).not.toMatch(/unlinkSync|rmdirSync/)
  })
  it('IPC: sender-checked, renderer picks current/old only', () => {
    const src = read('src/main/data-folder-ipc.ts')
    expect(src.match(/own\(e\)/g)?.length).toBe(2)
    expect(src).toContain("which !== 'current' && which !== 'old'")
    expect(read('src/preload/index.ts')).toContain("ipcRenderer.invoke('datafolder:open', which)")
    expect(read('src/renderer/src/App.tsx')).toContain('<DataFolderSection />')
  })
})
