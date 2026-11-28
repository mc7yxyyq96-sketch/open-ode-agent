// BL-MODE-4b / composer-slim: coding workbench + Today rail; layout via + menu + palette (no bar chip)
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  codingPanelFor,
  defaultCodingPanel,
  loadModeLayout,
  modeLayoutClass,
  parseModeLayout,
  saveModeLayout,
  withCodingLayout,
  withCodingPanel,
  withTodayRail,
  MODE_LAYOUT_KEY,
  DEFAULT_MODE_LAYOUT,
} from '../src/renderer/src/lib/mode-layout'

describe('mode-layout prefs', () => {
  it('defaults to coding workbench + Today rail on', () => {
    expect(parseModeLayout(null)).toEqual(DEFAULT_MODE_LAYOUT)
    expect(parseModeLayout('{"coding":"chat","todayRail":false}')).toEqual({ coding: 'chat', codingPanel: 'git', todayRail: false })
    expect(parseModeLayout('nope')).toEqual(DEFAULT_MODE_LAYOUT)
  })

  it('remembers layout through load/save', () => {
    const store: Record<string, string> = {}
    const storage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => void (store[k] = v) }
    saveModeLayout({ coding: 'chat', codingPanel: 'plan', todayRail: false }, storage)
    expect(store[MODE_LAYOUT_KEY]).toContain('"chat"')
    expect(loadModeLayout(storage)).toEqual({ coding: 'chat', codingPanel: 'plan', todayRail: false })
  })

  it('picks git when available, plan otherwise', () => {
    expect(defaultCodingPanel(true)).toBe('git')
    expect(defaultCodingPanel(false)).toBe('plan')
    // ui-simple: the default coding layout is the focused chat (no side panel until you open one)
    expect(DEFAULT_MODE_LAYOUT.coding).toBe('chat')
    expect(codingPanelFor(DEFAULT_MODE_LAYOUT, true)).toBeNull()
    const wb = { ...DEFAULT_MODE_LAYOUT, coding: 'workbench' as const }
    expect(codingPanelFor(wb, true)).toBe('git')
    expect(codingPanelFor(wb, false)).toBe('plan')
    expect(codingPanelFor({ ...DEFAULT_MODE_LAYOUT, coding: 'chat' }, true)).toBeNull()
  })

  it('withCodingLayout / withTodayRail / withCodingPanel flip the right bits', () => {
    const base = DEFAULT_MODE_LAYOUT
    expect(withCodingLayout(base, 'chat', 'mcp').coding).toBe('chat')
    expect(withCodingLayout(base, 'chat', 'mcp').codingPanel).toBe('mcp')
    expect(withCodingLayout(base, 'workbench', null).coding).toBe('workbench')
    expect(withTodayRail(base, false).todayRail).toBe(false)
    expect(withCodingPanel(base, null).coding).toBe('chat')
    expect(withCodingPanel({ ...base, coding: 'chat' }, 'browser')).toEqual({ coding: 'workbench', codingPanel: 'browser', todayRail: true })
  })

  it('modeLayoutClass names the shells', () => {
    expect(modeLayoutClass('coding', DEFAULT_MODE_LAYOUT, false)).toContain('layout-chat')
    expect(modeLayoutClass('coding', { ...DEFAULT_MODE_LAYOUT, coding: 'workbench' }, true)).toContain('layout-workbench')
    expect(modeLayoutClass('coding', { ...DEFAULT_MODE_LAYOUT, coding: 'workbench' }, true)).toContain('layout-side')
    expect(modeLayoutClass('coding', { ...DEFAULT_MODE_LAYOUT, coding: 'chat' }, false)).toContain('layout-chat')
    expect(modeLayoutClass('assistant', DEFAULT_MODE_LAYOUT, false)).toContain('with-today-rail')
    expect(modeLayoutClass('assistant', { ...DEFAULT_MODE_LAYOUT, todayRail: false }, false)).toBe('')
  })
})

describe('BL-MODE-4b wiring', () => {
  const root = path.resolve(import.meta.dirname, '../src/renderer/src')
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

  it('App uses the layout hook and keeps TodayPanel shared', () => {
    const app = read('App.tsx')
    expect(app).toContain('useModeLayout')
    expect(app).toContain('modeLayout.rail')
    expect(app).toContain('modeLayout.commands')
    // BL-composer-slim: layout prefs feed the composer + menu
    expect(app).toContain('layout={modeLayout.layout}')
    expect(read('ui/Composer.tsx')).toContain('setCoding(layout: CodingLayout)')
    expect(read('ui/Composer.tsx')).toContain('layout-workbench')
    expect(read('ui/Composer.tsx')).toContain('data-testid="composer-add"')
    expect(read('ui/AssistantHome.tsx')).toContain("from './TodayPanel'")
    expect(read('ui/TodayRail.tsx')).toContain('data-testid="today-rail"')
  })

  it('composer-dock shares the Today-rail inset with the transcript', () => {
    const css = read('styles.css')
    expect(css).toMatch(/\.mode-assistant\.with-today-rail \.transcript\s*\{[\s\S]*?right:\s*292px/)
    expect(css).toMatch(/\.mode-assistant\.with-today-rail \.composer-dock\s*\{[\s\S]*?right:\s*292px/)
    // narrow screens: both reset when the rail hides
    expect(css).toContain('.mode-assistant.with-today-rail .composer-dock')
  })

  it('zh strings cover every new user-facing label', () => {
    const zh = read('i18n/zh-CN.ts')
    for (const s of [
      'Chat layout',
      'Side by side: chat and files',
      'Chat focused',
      'Today rail: On',
      'Today rail: Off',
      'Hide Today rail',
      'Show Today rail',
      'Layout: Side by side',
      'Layout: Chat focused',
    ]) {
      expect(zh, s).toContain(`"${s}"`)
    }
  })
})
