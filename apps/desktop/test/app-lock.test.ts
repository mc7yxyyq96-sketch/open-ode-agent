// AL-a 应用锁: rules, the main-process state machine (in-memory files, cheap scrypt, a fake clock), the wiring
// and the zh screens. Nothing real is written.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { AppLock, type AppLockFs } from '../src/main/app-lock'
import {
  BACKOFF_MAX_MS,
  backoffMs,
  idlePollMs,
  idleShouldLock,
  isLockShortcut,
  lockedNotification,
  parseAppLockRequest,
  passwordProblem,
  waitText,
  type AppLockState,
} from '../src/shared/app-lock'
import { AppLockCard, AppLockScreen, appLockErrorText } from '../src/renderer/src/ui/AppLock'
import { setLangPref } from '../src/renderer/src/i18n'

const root = join(import.meta.dirname, '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')
const CHEAP = { N: 16, r: 1, p: 1 }

function memFs(files: Record<string, string> = {}) {
  const f = new Map(Object.entries(files))
  const fs: AppLockFs = { read: (p) => f.get(p), write: (p, d) => void f.set(p, d) }
  return { fs, f }
}
function clock(t0 = 1_000_000) {
  let t = t0
  return { now: () => t, add: (ms: number) => void (t += ms) }
}
const FILE = '/data/app-lock.json'
const mk = (m = memFs(), c = clock()) => ({ m, c, lock: new AppLock({ file: FILE, fs: m.fs, now: c.now, cost: CHEAP }) })

describe('AL-a shared rules', () => {
  it('accepts only the known requests, with no extra keys', () => {
    expect(parseAppLockRequest({ op: 'lock' })).toEqual({ op: 'lock' })
    expect(parseAppLockRequest({ op: 'unlock', password: 'abcd' })).toEqual({ op: 'unlock', password: 'abcd' })
    expect(parseAppLockRequest({ op: 'set', password: 'abcd', confirm: 'abcd', idleMinutes: 5, lockOnSleep: false })).toMatchObject({ op: 'set', idleMinutes: 5 })
    expect(parseAppLockRequest({ op: 'set', password: 'abcd', confirm: 'abcd' })).toMatchObject({ op: 'set' })
    expect(parseAppLockRequest({ op: 'settings', idleMinutes: 30 })).toEqual({ op: 'settings', idleMinutes: 30, lockOnSleep: undefined })
    expect(parseAppLockRequest({ op: 'change', current: 'a', password: 'bbbb', confirm: 'bbbb' })).toMatchObject({ op: 'change' })
    expect(parseAppLockRequest({ op: 'remove', current: 'a' })).toEqual({ op: 'remove', current: 'a' })
    for (const bad of [
      null,
      [],
      'lock',
      { op: 'lock', extra: 1 },
      { op: 'unlock' },
      { op: 'unlock', password: 5 },
      { op: 'unlock', password: 'x'.repeat(600) },
      { op: 'settings', idleMinutes: 7 },
      { op: 'settings', lockOnSleep: 'yes' },
      { op: 'set', password: 'abcd', confirm: 'abcd', hash: 'x' },
      { op: 'remove' },
      { op: 'nope' },
    ])
      expect(parseAppLockRequest(bad)).toBeNull()
  })
  it('password rules, back-off, idle decision, shortcut', () => {
    expect(passwordProblem('abc', 'abc')).toBe('short')
    expect(passwordProblem('密码好记', '密码好记')).toBeNull() // counted in characters, not bytes
    expect(passwordProblem('abcd', 'abce')).toBe('mismatch')
    expect(passwordProblem('x'.repeat(129), 'x'.repeat(129))).toBe('long')
    expect([0, 1, 4, 5, 6, 7, 8, 20].map(backoffMs)).toEqual([0, 0, 0, 30_000, 60_000, 120_000, 240_000, BACKOFF_MAX_MS])
    expect(idleShouldLock({ enabled: true, locked: false, idleMinutes: 5 }, 299)).toBe(false)
    expect(idleShouldLock({ enabled: true, locked: false, idleMinutes: 5 }, 300)).toBe(true)
    expect(idleShouldLock({ enabled: true, locked: false, idleMinutes: 0 }, 99999)).toBe(false)
    expect(idleShouldLock({ enabled: false, locked: false, idleMinutes: 5 }, 99999)).toBe(false)
    expect([0, 1, 5, 60].map(idlePollMs)).toEqual([0, 6000, 30000, 30000])
    expect(waitText(61_000)).toBe('1:01')
    const k = { key: 'l', code: 'KeyL', metaKey: false, ctrlKey: true, altKey: true, shiftKey: false }
    expect(isLockShortcut(k, 'linux')).toBe(true)
    expect(isLockShortcut({ ...k, shiftKey: true }, 'linux')).toBe(false) // Ctrl+Shift+L is the theme
    expect(isLockShortcut({ ...k, ctrlKey: false, metaKey: true, key: '¬' }, 'darwin')).toBe(true)
    expect(isLockShortcut(k, 'darwin')).toBe(false)
    expect(lockedNotification('zh-CN', 'Ode Agent').body).toBe('有新动态。解锁后查看。')
  })
})

describe('AL-a AppLock (main)', () => {
  it('no file: off and open; set: on, the file has no password in it', async () => {
    const { m, lock } = mk()
    expect(lock.state()).toMatchObject({ enabled: false, locked: false })
    expect(lock.lock()).toBe(false)
    expect((await lock.handle({ op: 'unlock', password: 'x' })).ok).toBe(false)
    expect(await lock.handle({ op: 'set', password: 'ab', confirm: 'ab' })).toMatchObject({ ok: false, error: 'short' })
    const r = await lock.handle({ op: 'set', password: 'open sesame', confirm: 'open sesame', idleMinutes: 5 })
    expect(r).toMatchObject({ ok: true, state: { enabled: true, locked: false, idleMinutes: 5, lockOnSleep: true } })
    const text = m.f.get(FILE)!
    expect(text).not.toContain('open sesame')
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(['cost', 'fails', 'hash', 'idleMinutes', 'lockOnSleep', 'salt', 'v', 'waitUntil'])
    expect((await lock.handle({ op: 'set', password: 'other', confirm: 'other' })).ok).toBe(false)
  })
  it('locks at every launch, unlocks only with the right password', async () => {
    const a = mk()
    await a.lock.handle({ op: 'set', password: 'right-one', confirm: 'right-one' })
    const b = mk(a.m, a.c)
    expect(b.lock.state()).toMatchObject({ enabled: true, locked: true })
    expect(await b.lock.handle({ op: 'unlock', password: 'wrong' })).toMatchObject({ ok: false, error: 'wrong', state: { fails: 1, locked: true } })
    expect(await b.lock.handle({ op: 'unlock', password: 'right-one' })).toMatchObject({ ok: true, state: { locked: false, fails: 0 } })
  })
  it('back-off after 5 wrong tries refuses even the right password, and survives a restart', async () => {
    const a = mk()
    await a.lock.handle({ op: 'set', password: 'right-one', confirm: 'right-one' })
    a.lock.lock()
    for (let i = 0; i < 4; i++) expect((await a.lock.handle({ op: 'unlock', password: `w${i}` })).state.waitUntil).toBe(0)
    const fifth = await a.lock.handle({ op: 'unlock', password: 'w5' })
    expect(fifth.state.waitUntil - a.c.now()).toBe(30_000)
    // quitting and reopening doesn't reset the wait
    const b = mk(a.m, a.c)
    expect(await b.lock.handle({ op: 'unlock', password: 'right-one' })).toMatchObject({ ok: false, error: 'wait', state: { locked: true } })
    a.c.add(30_001)
    expect((await b.lock.handle({ op: 'unlock', password: 'w6' })).state.waitUntil - a.c.now()).toBe(60_000)
    a.c.add(60_001)
    expect(await b.lock.handle({ op: 'unlock', password: 'right-one' })).toMatchObject({ ok: true, state: { fails: 0, waitUntil: 0 } })
  })
  it('two quick tries are checked one after the other (both count)', async () => {
    const a = mk()
    await a.lock.handle({ op: 'set', password: 'right-one', confirm: 'right-one' })
    a.lock.lock()
    const rs = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => a.lock.handle({ op: 'unlock', password: `w${i}` })))
    expect(rs.map((r) => (r.ok ? 'ok' : r.error))).toEqual(['wrong', 'wrong', 'wrong', 'wrong', 'wrong', 'wait'])
  })
  it('settings / change / remove only while open, change and remove need the current password', async () => {
    const a = mk()
    const seen: AppLockState[] = []
    a.lock.onChange((s) => seen.push(s))
    await a.lock.handle({ op: 'set', password: 'first', confirm: 'first' })
    expect(await a.lock.handle({ op: 'settings', idleMinutes: 30, lockOnSleep: false })).toMatchObject({ ok: true, state: { idleMinutes: 30, lockOnSleep: false } })
    expect(await a.lock.handle({ op: 'change', current: 'nope', password: 'second', confirm: 'second' })).toMatchObject({ ok: false, error: 'wrong' })
    expect(await a.lock.handle({ op: 'change', current: 'first', password: 'second', confirm: 'secnd' })).toMatchObject({ ok: false, error: 'mismatch' })
    expect((await a.lock.handle({ op: 'change', current: 'first', password: 'second', confirm: 'second' })).ok).toBe(true)
    expect((await a.lock.handle({ op: 'lock' })).state.locked).toBe(true)
    expect(await a.lock.handle({ op: 'settings', idleMinutes: 0 })).toMatchObject({ ok: false, error: 'wait' })
    expect(await a.lock.handle({ op: 'remove', current: 'second' })).toMatchObject({ ok: false, error: 'wait' })
    expect((await a.lock.handle({ op: 'unlock', password: 'first' })).ok).toBe(false)
    expect((await a.lock.handle({ op: 'unlock', password: 'second' })).ok).toBe(true)
    expect(await a.lock.handle({ op: 'remove', current: 'second' })).toMatchObject({ ok: true, state: { enabled: false, locked: false } })
    expect(a.m.f.get(FILE)).toBe('null')
    expect(mk(a.m, a.c).lock.state()).toMatchObject({ enabled: false, locked: false }) // removed stays removed
    expect(seen.map((s) => s.locked)).toContain(true)
    expect(seen.at(-1)).toMatchObject({ enabled: false })
  })
  it('a damaged or cut lock file keeps the app locked (never opens by itself)', async () => {
    const validHash = Buffer.alloc(32, 7).toString('base64')
    for (const bad of [
      '',
      '{"v":1',
      '{"v":1,"salt":"a","hash":"short","cost":{"N":16,"r":1,"p":1}}',
      `{"v":1,"salt":"a","hash":"${validHash}","cost":{"N":16,"r":0,"p":1}}`,
      `{"v":1,"salt":"a","hash":"${validHash}","cost":{"N":16,"r":999,"p":1}}`,
      `{"v":1,"salt":"a","hash":"${validHash}","cost":{"N":16,"r":8,"p":0}}`,
      `{"v":1,"salt":"a","hash":"${validHash}","cost":{"N":15,"r":8,"p":1}}`,
      '[]',
    ]) {
      const { lock } = mk(memFs({ [FILE]: bad }))
      expect(lock.state()).toMatchObject({ enabled: true, locked: true })
      expect(await lock.handle({ op: 'unlock', password: 'anything' })).toMatchObject({ ok: false, error: 'bad' })
    }
  })
})

describe('AL-a wiring & lock bypass hardening', () => {
  it('main: lock host set up before the window, notifications/browser/devtools/links/snapshots/tray guarded, quick ask held', async () => {
    const idx = read('src/main/index.ts')
    expect(idx).toMatch(/appLock = setupAppLock\(/)
    const bootCall = idx.indexOf('const bootWin = createWindow()')
    expect(bootCall).toBeGreaterThan(0)
    expect(idx.indexOf('appLock = setupAppLock(')).toBeLessThan(bootCall)
    expect(idx).toContain('appLock?.guardWindow(win)')
    expect(idx).toContain('const say = appLock?.notification(r) ?? r')
    expect(idx).toContain('locked: () => !!appLock?.isLocked()')
    expect(idx).toContain('browser.setLocked(true)')
    expect(idx).toContain('browser.setLocked(false)')
    expect(idx).toContain('linkGate.flush()')
    const qa = read('src/main/quick-ask.ts')
    expect(qa).toContain('if (o.locked?.()) return void o.showMain()')
    expect(qa).toContain('if (!isTrustedWindowFrame(e, win)) return')
    const ipc = read('src/main/app-lock-ipc.ts')
    expect(ipc).not.toContain('BrowserWindow.getAllWindows()')
    expect(ipc).toContain("powerMonitor.on('lock-screen'")
    expect(ipc).toContain("powerMonitor.on('suspend'")
    expect(ipc).toContain('senderFrame !== e.sender.mainFrame')
    expect(ipc).toContain("ipcMain.on('applock:sync-state'")

    const { shouldBlockLockedKey } = await import('../src/main/app-lock-ipc')
    expect(shouldBlockLockedKey({ type: 'keyDown', key: 'I', metaKey: undefined, meta: true, alt: true } as never)).toBe(true)
    expect(shouldBlockLockedKey({ type: 'keyDown', key: 'I', control: true, shift: true })).toBe(true)
    expect(shouldBlockLockedKey({ type: 'keyDown', key: 'r', meta: true })).toBe(true)
    expect(shouldBlockLockedKey({ type: 'keyDown', key: 'F12' })).toBe(true)
    expect(shouldBlockLockedKey({ type: 'keyDown', key: 'a', meta: false, control: false })).toBe(false)

    const { appMenuTemplate } = await import('../src/shared/native-text')
    const lockedView = appMenuTemplate('zh-CN', 'darwin', 'Ode Agent', { locked: true }).find((m) => m.label === '视图')!
    for (const role of ['reload', 'forceReload', 'toggleDevTools']) {
      expect(lockedView.submenu?.find((i) => i.role === role)?.enabled).toBe(false)
    }
    const openView = appMenuTemplate('zh-CN', 'darwin', 'Ode Agent', { locked: false }).find((m) => m.label === '视图')!
    expect(openView.submenu?.find((i) => i.role === 'toggleDevTools')?.enabled).toBeUndefined()

    const { createLinkGate } = await import('../src/main/chat-link-gate')
    let isLocked = true
    const delivered: Array<[string, string]> = []
    const gate = createLinkGate((ch, p) => (delivered.push([ch, p]), true), { locked: () => isLocked })
    gate.deliver('agent://session/chat-123')
    expect(gate.take()).toBeNull()
    expect(delivered).toEqual([])
    isLocked = false
    expect(gate.flush()).toBe(true)
    expect(delivered).toEqual([['deeplink', 'agent://session/chat-123']])
  })
  it('renderer: own root beside #root, synchronous initial lock state, #root hidden + inert while locked; the card sits in About', () => {
    expect(read('src/renderer/src/main.tsx')).toContain('createRoot(lockRoot).render(<AppLockHost />)')
    expect(read('src/renderer/src/ui/app-lock.css')).toMatch(/html\[data-app-locked\] body > :not\(#app-lock-root\) \{\s*visibility: hidden;/)
    expect(read('src/renderer/src/ui/AppLock.tsx')).toContain('el.inert = true')
    expect(read('src/renderer/src/ui/AppLock.tsx')).toContain('bridge?.initialState?.()')
    expect(read('src/renderer/src/ui/About.tsx')).toContain('<AppLockSection />')
    expect(read('src/preload/index.ts')).toContain("ipcRenderer.invoke('applock:do', r)")
    expect(read('src/preload/index.ts')).toContain("ipcRenderer.sendSync('applock:sync-state')")
  })
})

describe('AL-a screens (zh)', () => {
  afterEach(() => setLangPref('en'))
  const base: AppLockState = { enabled: true, locked: true, idleMinutes: 10, lockOnSleep: true, waitUntil: 0, fails: 0 }
  const never = () => new Promise<never>(() => {})
  it('lock screen: title, field, wait countdown', () => {
    setLangPref('zh-CN')
    const html = renderToStaticMarkup(createElement(AppLockScreen, { s: base, onTry: never, onState: () => {}, now: 0 }))
    expect(html).toContain('Ode Agent 已锁定')
    expect(html).toContain('placeholder="密码"')
    expect(html).toContain('data-waiting="no"')
    const wait = renderToStaticMarkup(createElement(AppLockScreen, { s: { ...base, fails: 5, waitUntil: 30_000 }, onTry: never, onState: () => {}, now: 0 }))
    expect(wait).toContain('data-waiting="yes"')
    expect(wait).toContain('错误次数太多，请 0:30 后再试。')
    expect(appLockErrorText('wrong', { ...base, fails: 2 })).toBe('密码不对（再错 3 次就要等待）。')
  })
  it('settings card: off → set button; on → lock now, idle choice, change / turn off', () => {
    setLangPref('zh-CN')
    const off = renderToStaticMarkup(createElement(AppLockCard, { s: { ...base, enabled: false, locked: false }, onDo: never }))
    expect(off).toContain('应用锁')
    expect(off).toContain('设置密码…')
    expect(off).not.toContain('立即锁定')
    const on = renderToStaticMarkup(createElement(AppLockCard, { s: { ...base, locked: false }, onDo: never }))
    expect(on).toContain('立即锁定')
    expect(on).toContain('10 分钟后')
    expect(on).toContain('电脑锁屏或睡眠时锁定')
    expect(on).toContain('更改密码')
    const form = renderToStaticMarkup(createElement(AppLockCard, { s: { ...base, enabled: false, locked: false }, onDo: never, form: 'set' }))
    expect(form).toContain('新密码（至少 4 个字符）')
    expect(form).toContain('不是加密')
  })
})
