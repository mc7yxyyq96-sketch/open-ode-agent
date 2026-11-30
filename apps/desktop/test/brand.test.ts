// The product is "Open Ode Agent" (packages @ode/*, the `ode` command, ~/.ode). This guards against earlier product names
// creeping back into anything shipped.
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { APP_USER_MODEL_ID, PRODUCT_NAME } from '../src/shared/app-meta'
import { translate } from '../src/renderer/src/i18n'
import { HELP } from '../../cli/src/args'

const ROOT = resolve(import.meta.dirname, '../../..')
const OLD = /Desktop Agent|desktop-agent|desktopagent|hi[- ]?agent|openbot|pixelbot|mausbot/i
const SHIPPED = ['apps/desktop/src', 'apps/desktop/scripts/lib', 'apps/desktop/electron-builder.config.mjs', 'apps/desktop/package.json', 'apps/cli/src', 'packages/core/src', 'packages/server/src', 'packages/client/src']

function files(p: string): string[] {
  const st = statSync(p)
  if (!st.isDirectory()) return [p]
  return readdirSync(p).flatMap((n) => (n === 'node_modules' ? [] : files(join(p, n))))
}

describe('product name: Open Ode Agent', () => {
  it('app identity', async () => {
    expect(PRODUCT_NAME).toBe('Open Ode Agent')
    expect(APP_USER_MODEL_ID).toBe('dev.ode-agent.desktop')
    const cfg = (await import('../electron-builder.config.mjs')).default as any
    expect(cfg.appId).toBe(APP_USER_MODEL_ID)
    expect(cfg.productName).toBe('Open Ode Agent')
    expect(cfg.executableName).toBe('ode-agent')
    expect(cfg.publish).toBeNull()
  })
  it('package names and the CLI command', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'apps/desktop/package.json'), 'utf8'))
    expect(pkg.name).toBe('@ode/desktop')
    expect(pkg.version).toBe('0.2.0')
    const cli = JSON.parse(readFileSync(join(ROOT, 'apps/cli/package.json'), 'utf8'))
    expect(Object.keys(cli.bin ?? {})).toEqual(['ode'])
  })
  it('window title, sidebar, onboarding and About use the new name', () => {
    const r = (f: string) => readFileSync(join(ROOT, 'apps/desktop/src', f), 'utf8')
    expect(r('renderer/index.html')).toContain('<title>Open Ode Agent</title>')
    expect(r('main/index.ts')).toMatch(/title: PRODUCT_NAME/)
    expect(r('renderer/src/ui/Sidebar.tsx')).toContain('<span className="brand-name">Open Ode Agent</span>')
    expect(r('renderer/src/ui/Welcome.tsx')).toContain("t('Welcome to Open Ode Agent')")
    expect(r('renderer/src/ui/About.tsx')).toContain('<div className="about-name">Open Ode Agent</div>')
  })
  it('zh-CN keeps the Latin product name', () => {
    expect(translate('zh-CN', 'About Open Ode Agent')).toBe('关于 Open Ode Agent')
    expect(translate('zh-CN', 'Welcome to Open Ode Agent')).toBe('欢迎使用 Open Ode Agent')
  })
  it('CLI help', () => {
    expect(HELP).toContain('Open Ode Agent')
  })
  it('the old name is gone from shipped sources', () => {
    const hits: string[] = []
    for (const p of SHIPPED)
      for (const f of files(join(ROOT, p))) {
        if (!/\.(ts|tsx|mjs|js|json|html|css|webmanifest)$/.test(f)) continue
        readFileSync(f, 'utf8').split('\n').forEach((l, i) => OLD.test(l) && hits.push(`${f.slice(ROOT.length + 1)}:${i + 1}`))
      }
    expect(hits).toEqual([])
  })
})
