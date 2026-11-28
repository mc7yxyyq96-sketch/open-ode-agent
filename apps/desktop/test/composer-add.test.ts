import { describe, expect, it } from 'vitest'
import { composerAddBadge } from '../src/renderer/src/lib/composer-add'
import fs from 'node:fs'
import path from 'node:path'

describe('composerAddBadge', () => {
  it('is quiet when everything is default', () => {
    expect(composerAddBadge({})).toBe(false)
    // ui-simple: the focused chat is the default coding layout now
    expect(composerAddBadge({ layout: { mode: 'coding', coding: 'chat', todayRail: true } })).toBe(false)
  })
  it('lights for overflowed no-remember or non-default layout', () => {
    expect(composerAddBadge({ noRememberArmed: true })).toBe(true)
    expect(composerAddBadge({ layout: { mode: 'coding', coding: 'workbench', todayRail: true } })).toBe(true)
    expect(composerAddBadge({ layout: { mode: 'assistant', coding: 'workbench', todayRail: false } })).toBe(true)
  })
})

describe('composer character + responsive wiring', () => {
  const root = path.resolve(import.meta.dirname, '../src/renderer/src')
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')
  it('ui-simple: bar keeps mode + memory + no-remember + model when room permits, folding extras into + when narrow', () => {
    const c = read('ui/Composer.tsx')
    expect(c).toContain('data-testid="composer-add"')
    expect(c).toContain('data-testid="composer-memory"')
    expect(c).toContain('data-testid="composer-screen"')
    expect(c).not.toContain('data-testid="composer-skill"')
    expect(c).toContain("id: 'sandbox'")
    expect(c).toContain("id: 'memory'")
    expect(c).toContain("id: 'screen'")
    expect(c).toContain('!!p.memory && bar.showMemory')
    expect(c).toContain('!!p.screen?.on && bar.showScreen')
    expect(c).toContain('!!p.noRemember && bar.showNoRemember')
    expect(c).toContain("p.sandbox.tone === 'warn' || p.sandbox.tone === 'off'")
    expect(c).toContain('layout-workbench')
    expect(c).not.toMatch(/data-testid="mode-layout-switch"/)
    expect(fs.existsSync(path.join(root, 'ui/ModeLayoutSwitch.tsx'))).toBe(false)
    const bar = read('lib/composer-bar.ts')
    expect(bar).toContain('showSkill')
    expect(bar).toContain('showMemory')
    expect(bar).toContain('ringBare')
  })
  it('Today-rail keeps composer under the chat column', () => {
    const css = read('styles.css')
    expect(css).toMatch(/\.mode-assistant\.with-today-rail \.composer-dock\s*\{[\s\S]*?right:\s*292px/)
  })
})
