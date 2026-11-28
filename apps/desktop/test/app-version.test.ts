// BL-203f: dev/unpacked runs show Ode Agent's version, not Electron's; the version is the same everywhere
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DESKTOP_PACKAGE, findDesktopVersion, resolveAppVersion } from '../src/main/app-version'
import { setLangPref } from '../src/renderer/src/i18n'

afterEach(() => setLangPref('en'))
const desktop = resolve(import.meta.dirname, '..')
const repo = resolve(desktop, '../..')
const pkgVersion = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')).version as string
const files = (m: Record<string, string>) => (f: string) => m[f] ?? null

describe('resolveAppVersion', () => {
  const fake = files({
    '/repo/apps/desktop/package.json': JSON.stringify({ name: DESKTOP_PACKAGE, version: '0.2.0' }),
    '/repo/package.json': JSON.stringify({ name: 'desktop-agent', version: '9.9.9' }),
  })
  it('packaged builds trust app.getVersion() (app.asar/package.json)', () => {
    expect(resolveAppVersion({ packaged: true, reported: '0.2.0', electron: '45.1.0', from: ['/x'], read: () => null })).toEqual({ version: '0.2.0', source: 'app', packaged: true })
  })
  it('dev run started on out/main/index.js: Electron reports its own version → read apps/desktop/package.json', () => {
    expect(resolveAppVersion({ packaged: false, reported: '45.1.0', electron: '45.1.0', from: ['/repo/apps/desktop/out/main'], read: fake })).toEqual({ version: '0.2.0', source: 'package.json', packaged: false })
  })
  it('dev run with `electron .` already gets the right version', () => {
    expect(resolveAppVersion({ packaged: false, reported: '0.2.0', electron: '45.1.0', from: ['/nowhere'], read: () => null }).source).toBe('app')
  })
  it('skips other package.json files (the repo root) and falls back to the reported version', () => {
    expect(findDesktopVersion(['/repo/out'], fake)).toBeUndefined()
    expect(resolveAppVersion({ packaged: false, reported: '45.1.0', electron: '45.1.0', from: ['/elsewhere/a/b'], read: fake })).toEqual({ version: '45.1.0', source: 'electron', packaged: false })
  })
  it('ignores broken JSON and non-semver versions, and stops after `depth` parents', () => {
    const odd = files({ '/a/b/package.json': '{ nope', '/a/package.json': JSON.stringify({ name: DESKTOP_PACKAGE, version: 'latest' }), '/package.json': JSON.stringify({ name: DESKTOP_PACKAGE, version: '1.2.3-beta.1' }) })
    expect(findDesktopVersion(['/a/b'], odd)).toBe('1.2.3-beta.1')
    expect(findDesktopVersion(['/a/b'], odd, 1)).toBeUndefined()
    expect(findDesktopVersion(['/x', '/a/b'], odd)).toBe('1.2.3-beta.1')
  })
  it('finds the real apps/desktop/package.json from the electron-vite output folder', () => {
    expect(findDesktopVersion([join(desktop, 'out', 'main'), join(desktop, 'out', 'main', 'chunks')])).toBe(pkgVersion)
  })
})

describe('one version everywhere', () => {
  it('desktop package.json, the agent server and the CLI agree', () => {
    const server = /export const VERSION = '([^']+)'/.exec(readFileSync(join(repo, 'packages/server/src/app.ts'), 'utf8'))?.[1]
    const cli = /const VERSION = '([^']+)'/.exec(readFileSync(join(repo, 'apps/cli/src/index.ts'), 'utf8'))?.[1]
    expect(server).toBe(pkgVersion)
    expect(cli).toBe(pkgVersion)
  })
  it('the main process never reads app.getVersion() directly outside version.ts', () => {
    for (const f of ['updater.ts', 'diagnostics.ts', 'index.ts']) expect(readFileSync(join(desktop, 'src/main', f), 'utf8')).not.toMatch(/app\.getVersion\(\)/)
    expect(readFileSync(join(desktop, 'src/main/updater.ts'), 'utf8')).toMatch(/current: appVersion\(\)/)
  })
})

