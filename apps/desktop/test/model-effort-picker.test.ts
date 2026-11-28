// feat/model-picker: the model + thinking-effort popover, its helpers, and the remembered pick
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { ModelPicker, effortSegments, selectedSegment } from '../src/renderer/src/ui/ModelPicker'
import { modelChipLabel, modelPickerItems, type PickerProvider } from '../src/renderer/src/lib/model-picker'
import { defaultLevelFor, levelsFor, thinkingBars } from '../src/renderer/src/lib/thinking'
import { loadLastPick, rememberedEffort, saveLastPick, startPick } from '../src/renderer/src/lib/effort-memory'
import { setLangPref } from '../src/renderer/src/i18n'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  // jsdom has no canvas; the slider then simply draws no particles
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})
afterEach(() => {
  vi.restoreAllMocks()
  setLangPref('en')
  localStorage.clear()
  document.body.innerHTML = ''
})

const SUB = 'conn:c_sub'
const providers: (PickerProvider & { thinking?: string[]; modelThinking?: Record<string, string[]>; defaultModel?: string })[] = [
  {
    id: SUB,
    label: 'Ode Agent',
    models: ['qwen3.8-flash-next', 'plain'],
    available: true,
    connection: { id: 'c_sub', preset: 'custom', protocol: 'openai' },
    thinking: ['off', 'low', 'medium', 'max'],
    modelThinking: { 'qwen3.8-flash-next': ['off', 'low', 'medium', 'max'], plain: [] },
    modelInfo: { 'qwen3.8-flash-next': { name: 'Qwen3.8 Flash Next', description: 'Fast everyday model', badge: '限时免费', thinkingDefault: 'low' } as any },
  },
  { id: 'anthropic', models: ['claude-x'], available: false, keyEnv: 'ANTHROPIC_API_KEY', thinking: ['off', 'low', 'high', 'max'] },
]

describe('effort helpers', () => {
  it('shows only supported levels, with Auto only when the default is unknown', () => {
    expect(effortSegments(['off', 'low', 'medium', 'max'], 'low')).toEqual(['off', 'low', 'medium', 'max'])
    expect(effortSegments(['off', 'low', 'high', 'max'], null)).toEqual([null, 'off', 'low', 'high', 'max'])
    expect(effortSegments([], 'low')).toEqual([])
    expect(selectedSegment(['off', 'low', 'medium'], null, 'low')).toBe('low')
    expect(selectedSegment(['off', 'low', 'medium'], 'medium', 'low')).toBe('medium')
    expect(selectedSegment(['off', 'low'], 'high', null)).toBeNull()
  })
  it('reads levels and the default from the server', () => {
    expect(levelsFor(providers, SUB, 'qwen3.8-flash-next')).toEqual(['off', 'low', 'medium', 'max'])
    expect(levelsFor(providers, SUB, 'plain')).toEqual([])
    expect(defaultLevelFor(providers, SUB, 'qwen3.8-flash-next')).toBe('low')
    expect(defaultLevelFor(providers, 'anthropic', 'claude-x')).toBeNull()
    expect([undefined, null, 'off', 'low', 'medium', 'high', 'xhigh', 'max'].map((l) => thinkingBars(l as any))).toEqual([0, 0, 0, 1, 2, 3, 4, 5])
  })
  it('gives model rows a name, summary and badge, and the chip the display name', () => {
    const items = modelPickerItems(providers, `${SUB}|qwen3.8-flash-next`)
    expect(items[0]).toMatchObject({ name: 'Qwen3.8 Flash Next', summary: 'Fast everyday model', badge: '限时免费', checked: true })
    expect(items[1].name).toBeUndefined()
    expect(modelChipLabel(providers, `${SUB}|qwen3.8-flash-next`)).toBe('Qwen3.8 Flash Next')
  })
})

describe('remembered pick', () => {
  it('saves the last pick and one effort per model', () => {
    saveLastPick(localStorage, { provider: SUB, model: 'qwen3.8-flash-next', thinking: 'medium' })
    saveLastPick(localStorage, { provider: SUB, model: 'plain' })
    expect(loadLastPick(localStorage)).toEqual({ provider: SUB, model: 'plain', thinking: null })
    expect(rememberedEffort(localStorage, SUB, 'qwen3.8-flash-next')).toBe('medium')
    expect(rememberedEffort(localStorage, SUB, 'plain')).toBeUndefined()
    localStorage.setItem('agent.modelPick', '{bad')
    expect(loadLastPick(localStorage)).toBeUndefined()
  })
  it('starts new chats with the saved pick while it is still usable', () => {
    const fb = { provider: 'mock', model: 'm' }
    expect(startPick({ provider: SUB, model: 'qwen3.8-flash-next', thinking: 'medium' }, providers, fb)).toEqual({ provider: SUB, model: 'qwen3.8-flash-next', thinking: 'medium' })
    expect(startPick({ provider: SUB, model: 'qwen3.8-flash-next', thinking: 'high' }, providers, fb)?.thinking).toBeNull()
    expect(startPick({ provider: 'anthropic', model: 'claude-x' }, providers, fb)).toBe(fb)
    expect(startPick({ provider: SUB, model: 'gone' }, providers, fb)).toBe(fb)
    expect(startPick(undefined, providers, fb)).toBe(fb)
  })
})

describe('<ModelPicker> (t257u: after the Yan Agent picker — control view, then the model list)', () => {
  function mount(over: Partial<Parameters<typeof ModelPicker>[0]> = {}) {
    const onModel = vi.fn()
    const onThinking = vi.fn()
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const props = {
      items: modelPickerItems(providers, `${SUB}|qwen3.8-flash-next`),
      levels: ['off', 'low', 'medium', 'max'] as any,
      thinking: null,
      defaultLevel: 'low' as const,
      onModel,
      onThinking,
      onManage: vi.fn(),
      trigger: (p: any) => createElement('button', { ref: p.ref, onClick: p.toggle, className: 'trig' }, 'model'),
      ...over,
    }
    act(() => root.render(createElement(ModelPicker, props)))
    act(() => (host.querySelector('.trig') as HTMLButtonElement).click())
    return { host, onModel, onThinking, root }
  }
  const key = (el: Element, k: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })))

  it('opens on the Codex compact control card first, then routes to the Select model list', () => {
    const { host } = mount()
    expect(host.querySelector('[data-testid="model-picker"]')?.getAttribute('data-view')).toBe('control')
    const route = host.querySelector('[data-testid="model-route"]')!
    expect(route.querySelector('.ym-route-name')?.textContent).toBe('Qwen3.8 Flash Next')
    // the provider default (low) is shown in the centered header
    expect(host.querySelector('[data-testid="effort-level"]')?.textContent).toBe('Low')
    const dots = [...host.querySelectorAll('[data-testid="model-effort-rows"] [data-effort]')]
    expect(dots.map((r) => r.getAttribute('data-effort'))).toEqual(['off', 'low', 'medium', 'max'])
    expect(dots.find((r) => r.getAttribute('data-default') === 'true')?.getAttribute('data-effort')).toBe('low')
    expect(host.querySelector('[data-testid="effort-reset"]')).toBeNull()
    expect(host.querySelector('[data-testid="model-effort-rows"] [role="slider"]')?.getAttribute('aria-valuetext')).toBe('Low')

    // Clicking <model> > opens the Select model list card
    act(() => (route as HTMLButtonElement).click())
    expect(host.querySelector('[data-testid="model-picker"]')?.getAttribute('data-view')).toBe('models')
    expect(host.querySelector('[data-testid="model-back"]')?.textContent).toBe('Select model')
    const rows = [...host.querySelectorAll('.ym-list .ym-row')]
    expect(rows.map((r) => r.getAttribute('data-id'))).toEqual([`${SUB}|qwen3.8-flash-next`, `${SUB}|plain`])
    expect(host.textContent).not.toMatch(/ANTHROPIC_API_KEY|Add a key/)
    expect(rows[0].querySelector('.ym-tag')?.textContent).toBe('限时免费')
    expect(rows[0].getAttribute('aria-selected')).toBe('true')
    expect(rows[0].lastElementChild?.className).toBe('ym-check')
    expect(host.querySelector('[data-testid="model-manage"]')?.textContent).toBe('Manage models and connections…')
  })
  it('stop 0 selects Off, top-right ↻ resets to null (Auto / provider default), and the control card stays open', () => {
    const { host, onThinking } = mount({ thinking: 'max' as const })
    act(() => (host.querySelector('[data-effort="off"]') as HTMLButtonElement).click())
    expect(onThinking).toHaveBeenLastCalledWith('off')
    act(() => (host.querySelector('[data-testid="effort-reset"]') as HTMLButtonElement).click())
    expect(onThinking).toHaveBeenLastCalledWith(null)
    expect(host.querySelector('[data-testid="model-picker"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-testid="model-add"]').length).toBe(0)
  })
  it('a model without reasoning opens straight on the list, with no effort rows and no slider', () => {
    const { host } = mount({ levels: [] })
    expect(host.querySelector('[data-testid="model-picker"]')?.getAttribute('data-view')).toBe('models')
    expect(host.querySelector('[data-testid="model-effort-rows"]')).toBeNull()
    expect(host.querySelector('[role="slider"]')).toBeNull()
  })
  it('clicking a level dot changes the effort and leaves the menu open', () => {
    const { host, onThinking } = mount()
    act(() => (host.querySelector('[data-effort="max"]') as HTMLButtonElement).click())
    expect(onThinking).toHaveBeenLastCalledWith('max')
    expect(host.querySelector('[data-testid="model-picker"]')).not.toBeNull()
  })
  it('keyboard: ↑/↓ cycle control focusables, ←/→/Home/End change the level, → on model-route opens models', async () => {
    const { host, onThinking, onModel } = mount({ thinking: 'max' as const })
    const route = host.querySelector<HTMLElement>('[data-testid="model-route"]')!
    route.focus()
    key(route, 'ArrowDown')
    const slider = host.querySelector<HTMLElement>('[role="slider"]')!
    expect(document.activeElement).toBe(slider)
    key(slider, 'ArrowLeft')
    expect(onThinking).toHaveBeenLastCalledWith('medium')
    key(slider, 'Home')
    expect(onThinking).toHaveBeenLastCalledWith('off')
    expect(host.querySelector('[data-testid="model-picker"]')).not.toBeNull()
    // ArrowDown cycles through effort-reset -> model-route, and ArrowRight opens models
    key(slider, 'ArrowDown')
    key(document.activeElement!, 'ArrowDown')
    expect(document.activeElement).toBe(route)
    key(route, 'ArrowRight')
    expect(host.querySelector('[data-testid="model-picker"]')?.getAttribute('data-view')).toBe('models')
    expect(onModel).not.toHaveBeenCalled()
  })
  it('in the list ↓ + Enter picks a model and closes cleanly', () => {
    const { host, onModel } = mount()
    act(() => (host.querySelector('[data-testid="model-route"]') as HTMLButtonElement).click())
    const list = host.querySelector('.ym-list')!
    key(list, 'ArrowDown')
    key(list, 'Enter')
    expect(onModel).toHaveBeenCalledWith(`${SUB}|plain`)
    expect(host.querySelector('[data-testid="model-picker"]')).toBeNull()
  })
  it('Esc in models returns to control, and Esc in control closes the menu cleanly', () => {
    const { host } = mount()
    act(() => (host.querySelector('[data-testid="model-route"]') as HTMLButtonElement).click())
    expect(host.querySelector('[data-testid="model-picker"]')?.getAttribute('data-view')).toBe('models')
    key(host.querySelector('.ym-list')!, 'Escape')
    expect(host.querySelector('[data-testid="model-picker"]')?.getAttribute('data-view')).toBe('control')
    key(host.querySelector('[data-testid="model-picker"]')!, 'Escape')
    expect(host.querySelector('[data-testid="model-picker"]')).toBeNull()
  })
  it('picking a model that has no thinking levels closes the menu', () => {
    const { host, onModel, root } = mount({ levels: [] })
    act(() => (host.querySelector(`[data-id="${SUB}|plain"]`) as HTMLElement).click())
    expect(onModel).toHaveBeenCalledWith(`${SUB}|plain`)
    expect(host.querySelector('[data-testid="model-picker"]')).toBeNull()
    act(() => root.unmount())
  })
  it('the Default row shows Default + Recommended set of models, picks the recommended model, and closes', () => {
    const { host, onModel } = mount({ items: modelPickerItems(providers, `${SUB}|plain`), defaultId: `${SUB}|qwen3.8-flash-next` })
    act(() => (host.querySelector('[data-testid="model-route"]') as HTMLButtonElement).click())
    expect(host.querySelector('[data-testid="model-default"] .ym-default-t')?.textContent).toBe('Default')
    expect(host.querySelector('[data-testid="model-default"] .ym-default-s')?.textContent).toBe('Recommended set of models')
    expect(host.querySelector('[data-testid="model-default"]')?.getAttribute('title')).toBe('Recommended set of models')
    act(() => (host.querySelector('[data-testid="model-default"]') as HTMLButtonElement).click())
    expect(onModel).toHaveBeenCalledWith(`${SUB}|qwen3.8-flash-next`)
    expect(host.querySelector('[data-testid="model-picker"]')).toBeNull()
  })
  it('shows an empty state with 「Manage models and connections…」 when nothing is connected', () => {
    const onManage = vi.fn()
    const { host } = mount({ items: modelPickerItems([providers[1]!]), onManage })
    expect(host.querySelectorAll('.ym-row')).toHaveLength(0)
    expect(host.querySelector('[data-testid="model-add-empty"]')?.textContent).toBe('Manage models and connections…')
    expect(host.querySelector('[data-testid="model-manage"]')).toBeNull()
    act(() => (host.querySelector('[data-testid="model-add-empty"]') as HTMLButtonElement).click())
    expect(onManage).toHaveBeenCalled()
  })
  it('t261u: a current model that is no longer connected is not listed; the menu opens on the list of connected ones', () => {
    const { host, onModel } = mount({ items: modelPickerItems(providers, 'anthropic|claude-x', { connectedOnly: true }) })
    expect(host.querySelector('[data-testid="model-picker"]')?.getAttribute('data-view')).toBe('models')
    expect(host.querySelector('[data-id="anthropic|claude-x"]')).toBeNull()
    expect(host.textContent).not.toMatch(/unavailable/)
    expect([...host.querySelectorAll('.ym-list .ym-row')].map((r) => r.getAttribute('data-id'))).toEqual([`${SUB}|qwen3.8-flash-next`, `${SUB}|plain`])
    expect(onModel).not.toHaveBeenCalled()
  })
})
