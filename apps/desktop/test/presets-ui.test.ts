// @vitest-environment jsdom
// PS-a 预设 on the desktop: the panel lists built-ins / yours / the project's, shows the diff (stricter / looser) before a
// running chat switches, applies exactly the previewed plan (key), re-shows the diff when the chat changed meanwhile,
// 「存为预设」 never saves Full access, `/preset` and the palette open it, App.tsx gains no lines. Chinese first-class.
import fs from 'node:fs'
import path from 'node:path'
import type { ChatPreset, PresetPreviewResponse, PresetsResponse, SessionPresetResponse } from '@ode/server'
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { _resetLocale } from '../src/renderer/src/i18n'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'
import { builtinCommands, parseSlash } from '../src/renderer/src/lib/picker'
import { changeRow, closePresets, openPresets, presetName, presetsUi, presetSummary, reasonText, saveSummary } from '../src/renderer/src/lib/presets'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const src = path.resolve(import.meta.dirname, '../src/renderer/src')
const read = (rel: string) => fs.readFileSync(path.join(src, rel), 'utf8')
const flush = async () => {
  const { act } = await import('react')
  for (let i = 0; i < 6; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 0))))
}

const BUILTINS: ChatPreset[] = [
  { id: 'review', name: 'Read-only review', mode: 'plan', thinking: 'high', toolsOff: ['edit', 'media'], source: 'builtin', readOnly: true },
  { id: 'code', name: 'Coding', codingModel: true, mode: 'default', thinking: 'high', source: 'builtin', readOnly: true },
  { id: 'docs', name: 'Docs', mode: 'default', thinking: 'medium', toolsOff: ['shell', 'agents', 'media'], source: 'builtin', readOnly: true },
]
function fake(o: { stale?: boolean; fullAccess?: boolean } = {}) {
  const calls: Array<[string, unknown]> = []
  let mine: ChatPreset[] = [{ id: 'mine', name: '谨慎重构', mode: 'acceptEdits', source: 'user' }]
  let current: SessionPresetResponse['preset']
  let stale = !!o.stale
  const now = { model: 'mock/mock-1', mode: o.fullAccess ? 'fullAccess' : 'auto', thinking: 'low' } as SessionPresetResponse['now']
  const preview = (id: string, salt = ''): PresetPreviewResponse => ({
    preset: { id, name: id, source: 'builtin' },
    now,
    next: now,
    changes: [
      { field: 'mode', from: now.mode, to: 'plan', effect: 'tighter' },
      { field: 'thinking', from: 'low', to: 'high', effect: 'change' },
      { field: 'tools', from: '', to: 'edit,media', effect: 'tighter' },
    ],
    blocked: id === 'docs' ? [{ field: 'thinking', reason: 'mock/mock-1 has no medium effort; it stays as it is' }] : [],
    key: `k-${id}${salt}`,
    fresh: false,
  })
  const client = {
    presets: async (q: unknown) => (calls.push(['presets', q]), { presets: [...BUILTINS, ...mine], groups: [], errors: [], dropped: [{ key: 'autoReview', reason: 'Auto-review is turned on by you in settings, not by a preset', where: 'project' as const }], limits: { name: 40, description: 200, instructions: 4000, presets: 50 }, ceiling: { maxMode: 'default' as const } }) as PresetsResponse,
    sessionPreset: async () => ({ now, ...(current ? { preset: current } : {}) }),
    previewPreset: async (_s: string, id: string) => (calls.push(['preview', id]), preview(id, stale ? '' : '2')),
    applyPreset: async (_s: string, b: { preset: string; key?: string }) => {
      calls.push(['apply', b])
      if (stale) {
        stale = false
        throw Object.assign(new Error('The chat changed since the preview'), { code: 'stale' })
      }
      current = { id: b.preset, name: b.preset, source: 'builtin', at: 1 }
      return { ok: true as const, preset: current, changes: [], blocked: [], now }
    },
    clearPreset: async () => (calls.push(['clear', null]), (current = undefined), { ok: true as const, now }),
    savePreset: async (b: Record<string, unknown>) => {
      calls.push(['save', b])
      const p = { id: String(b.name), name: String(b.name), source: 'user' as const }
      mine = [...mine, p]
      return { ok: true as const, preset: p, replaced: false, dropped: [] }
    },
    deletePreset: async (name: string) => (calls.push(['delete', name]), (mine = mine.filter((p) => p.name !== name)), { ok: true as const }),
  }
  return { client, calls }
}

async function mount(c: ReturnType<typeof fake>['client'], o: { sessionId?: string; tab?: 'pick' | 'save'; pick?: string } = { sessionId: 's1' }) {
  _resetLocale({ pref: 'zh-CN' })
  const { PresetsHost } = await import('../src/renderer/src/ui/Presets')
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(PresetsHost, { client: c as never })))
  await act(async () => openPresets(o))
  await flush()
  const q = (id: string) => el.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
  const click = async (id: string) => {
    await act(async () => q(id)!.click())
    await flush()
  }
  const type = async (id: string, v: string) => {
    const input = q(id) as HTMLInputElement
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!
    await act(async () => {
      set.call(input, v)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  return { el, q, click, type, done: async () => (await act(async () => (closePresets(), root.unmount())), el.remove()) }
}

afterEach(() => _resetLocale({ pref: 'en' }))

describe('PS-a presets on the desktop', () => {
  it('every new label is in Chinese', () => {
    const used = [...read('ui/Presets.tsx').matchAll(/\bt\('((?:[^'\\]|\\.)+)'/g), ...read('lib/presets.ts').matchAll(/\bt\('((?:[^'\\]|\\.)+)'/g)].map((m) => m[1]!)
    const palette = ['Presets…', 'Save as preset…', 'Model, mode, instructions, tools and effort under one name', 'Pick, switch or save a preset (model, mode, instructions, tools, effort)', 'Read-only review', 'Write code', 'Write docs', 'Edit files', 'Run commands', 'Sub-agents']
    expect([...new Set([...used, ...palette])].filter((k) => !ZH_CN[k])).toEqual([])
    expect(ZH_CN['Write code']).toBe('写代码')
    expect(ZH_CN['Write docs']).toBe('写文档')
    expect(ZH_CN['Read-only review']).toBe('只读审查')
  })

  it('names, summaries, diff rows and server reasons read in Chinese', () => {
    _resetLocale({ pref: 'zh-CN' })
    expect(BUILTINS.map((p) => presetName(p))).toEqual(['只读审查', '写代码', '写文档'])
    expect(presetName({ id: 'x', name: 'Coding', source: 'user' })).toBe('Coding') // yours stay as you wrote them
    expect(presetSummary(BUILTINS[0]!)).toBe('计划 · 强度高 · 关掉：改文件、图片和视频')
    expect(changeRow({ field: 'mode', from: 'auto', to: 'plan', effect: 'tighter' })).toMatchObject({ label: '模式', from: '自动', to: '计划', badge: '更严' })
    expect(changeRow({ field: 'mode', from: 'plan', to: 'auto', effect: 'looser' }).badge).toBe('更宽')
    expect(reasonText('this project caps presets at default')).toBe('本项目把预设的模式上限定为「询问」。')
    expect(reasonText('from a phone a chat can only switch to plan or ask first; auto is set on the computer')).toContain('手机')
    expect(saveSummary({ model: 'mock/m', mode: 'fullAccess' } as never).dropped[0]).toContain('完整权限不会存进预设')
  })

  it('pick → diff with stricter marks and blocked notes → switch with the previewed key → 不用预设', async () => {
    const f = fake()
    const u = await mount(f.client)
    expect(u.q('ps-safe')!.textContent).toContain('预设永远不会打开完整权限、自动审查')
    expect(u.q('ps-list')!.textContent).toContain('内置')
    expect(u.q('ps-list')!.textContent).toContain('谨慎重构')
    expect(u.q('ps-list')!.textContent).toContain('本项目给所有预设设了上限：最多「询问」')
    expect(u.q('ps-dropped')!.textContent).toContain('只有你自己能打开）：autoReview')
    expect(u.q('ps-diff')).toBeNull() // nothing selected: nothing changes
    await u.click('ps-item-review')
    expect(u.q('ps-change-mode')!.textContent).toMatch(/自动.*计划.*更严/)
    expect(u.q('ps-change-tools')!.textContent).toContain('改文件、图片和视频')
    expect(f.calls.some(([k]) => k === 'apply')).toBe(false) // previewing never switches
    await u.click('ps-item-docs')
    expect(u.q('ps-blocked')!.textContent).toContain('没有“中”推理强度')
    await u.click('ps-apply')
    expect(f.calls.find(([k]) => k === 'apply')![1]).toEqual({ preset: 'docs', key: 'k-docs2' })
    expect(u.q('ps-note')!.textContent).toContain('已切换到「写文档」')
    expect(u.q('ps-current')!.textContent).toContain('写文档')
    await u.click('ps-clear')
    expect(f.calls.some(([k]) => k === 'clear')).toBe(true)
    expect(u.q('ps-current')!.textContent).toContain('未用预设')
    await u.done()
  })

  it('a chat that changed after the preview shows the new diff instead of switching blind', async () => {
    const f = fake({ stale: true })
    const u = await mount(f.client, { sessionId: 's1', pick: '只读审查' })
    expect(u.q('ps-item-review')!.getAttribute('aria-pressed')).toBe('true') // `/preset 只读审查` preselects it
    await u.click('ps-apply')
    expect(u.q('ps-error')!.textContent).toContain('你看过之后对话设置又变了')
    expect(u.q('ps-current')!.textContent).toContain('未用预设')
    await u.click('ps-apply')
    expect(f.calls.filter(([k]) => k === 'apply').map(([, b]) => (b as { key: string }).key)).toEqual(['k-review', 'k-review2'])
    await u.done()
  })

  it('存为预设 saves the chat’s model / mode / effort, your instructions and tools off — never Full access', async () => {
    const f = fake({ fullAccess: true })
    const u = await mount(f.client, { sessionId: 's1', tab: 'save' })
    expect(u.q('ps-save')!.textContent).toContain('完整权限不会存进预设')
    expect((u.q('ps-save-btn') as HTMLButtonElement).disabled).toBe(true)
    await u.type('ps-name', '晚上审查')
    await u.type('ps-instructions', '只看安全问题')
    await u.click('ps-group-shell')
    await u.click('ps-save-btn')
    const body = f.calls.find(([k]) => k === 'save')![1] as Record<string, unknown>
    expect(body).toEqual({ name: '晚上审查', model: 'mock/mock-1', thinking: 'low', instructions: '只看安全问题', toolsOff: ['shell'] })
    expect(JSON.stringify(body)).not.toMatch(/fullAccess|autoReview/)
    expect(u.q('ps-note')!.textContent).toContain('已存为预设“晚上审查”')
    expect(u.q('ps-item-晚上审查')).not.toBeNull()
    await u.click('ps-item-晚上审查')
    await u.click('ps-delete')
    expect(f.calls.find(([k]) => k === 'delete')![1]).toBe('晚上审查')
    await u.done()
  })

  it('/preset, the palette and the always-on host open it; App.tsx gains no lines; tokens only', () => {
    const cmds = builtinCommands({ modes: [], models: [], canCompact: true, canNew: true })
    expect(parseSlash('/preset', cmds)).toEqual({ kind: 'preset', name: '' })
    expect(parseSlash('/preset 写代码', cmds)).toEqual({ kind: 'preset', name: '写代码' })
    openPresets({ sessionId: 's9', tab: 'save' })
    expect(presetsUi.get()).toMatchObject({ open: true, sessionId: 's9', tab: 'save' })
    closePresets()
    expect(presetsUi.get().open).toBe(false)
    expect(read('ui/app-commands.tsx')).toMatch(/id: 'presets\.pick'.*预设/)
    expect(read('ui/app-commands.tsx')).toMatch(/id: 'presets\.save'.*存为预设/)
    expect(read('ui/RiskSwitches.tsx')).toContain('<PresetsHost')
    expect(read('App.tsx').split('\n').length - 1).toBeLessThanOrEqual(2790)
    expect(read('App.tsx')).toContain("slash.kind === 'preset'")
    const css = read('ui/presets.css')
    expect(css.match(/#[0-9a-f]{3,8}\b|rgba?\(/gi) ?? []).toEqual([])
    expect((css.match(/border:\s*[^0\s]/g) ?? []).length).toBeLessThanOrEqual(1)
    expect(read('ui/Presets.tsx')).not.toMatch(/from '@agent\/core'/)
  })
})
