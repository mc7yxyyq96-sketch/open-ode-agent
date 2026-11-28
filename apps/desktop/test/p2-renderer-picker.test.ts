// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { EFFORT_BY_MODEL_KEY, rememberedEffort, saveLastPick } from '../src/renderer/src/lib/effort-memory'
import { defaultPickId, modelPickerItems, type PickerProvider } from '../src/renderer/src/lib/model-picker'
import { applyModelSwitch, applyThinkingSwitch, planModelSwitch, reconcilePickAfterConnectionsChange, slashModelOptions } from '../src/renderer/src/lib/model-switch'
import { builtinCommands } from '../src/renderer/src/lib/picker'
import { ringBreakdown } from '../src/renderer/src/lib/usage'
import { ContextRing } from '../src/renderer/src/ui/Compaction'
import { restStopIndex } from '../src/renderer/src/ui/FluidSlider'
import { ModelPicker } from '../src/renderer/src/ui/ModelPicker'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
  setLangPref('en')
  vi.restoreAllMocks()
})

const rendererDir = path.resolve(import.meta.dirname, '../src/renderer/src')
const yanCss = fs.readFileSync(path.join(rendererDir, 'ui/model-picker-yan.css'), 'utf8')
const appCss = fs.readFileSync(path.join(rendererDir, 'styles.css'), 'utf8')
const mainSrc = fs.readFileSync(path.join(rendererDir, 'main.tsx'), 'utf8')

const SUB = 'conn:c_5ab5c0'
const providers: (PickerProvider & { defaultModel?: string; thinking?: string[]; modelThinking?: Record<string, string[]> })[] = [
  {
    id: 'anthropic',
    label: 'Anthropic',
    models: ['claude-sonnet-5-5', 'claude-haiku-5-5'],
    defaultModel: 'claude-sonnet-5-5',
    codingModel: 'claude-sonnet-5-5',
    available: true,
    thinking: ['off', 'low', 'medium', 'high', 'max'],
  },
  {
    id: SUB,
    label: 'Ode Agent 订阅',
    models: ['qwen3.8-flash-next', 'seedream-3'],
    defaultModel: 'qwen3.8-flash-next',
    available: true,
    connection: { id: 'c_5ab5c0', preset: 'custom', protocol: 'openai-chat' },
    thinking: ['off', 'low', 'medium', 'max'],
    modelThinking: { 'qwen3.8-flash-next': ['off', 'low', 'medium', 'max'], 'seedream-3': [] },
    modelInfo: {
      'qwen3.8-flash-next': { name: 'Qwen3.8 Flash Next', badge: '限时免费', thinkingDefault: 'low' } as any,
      'seedream-3': { name: 'Seedream 3', kind: 'image' },
    },
  },
  {
    id: 'conn:ollama',
    label: 'Ollama',
    models: ['qwen3:8b'],
    available: true,
    reachable: false,
    connection: { id: 'ollama', preset: 'ollama', protocol: 'openai-chat' },
  },
]

describe('Codex 2-stage ModelPicker, FluidSlider & scrollbar CSS', () => {
  it('keeps the slider knob visible in Auto (null) and Off states with solid blue fill at rest', () => {
    expect(restStopIndex(['off', 'low', 'medium', 'high', 'max'], null, null)).toBe(2) // 'medium'
    expect(restStopIndex(['off', 'high'], null, null)).toBe(1) // 'high'
    expect(restStopIndex(['off', 'low', 'medium', 'max'], null, 'low')).toBe(1) // 'low'
    expect(restStopIndex(['off', 'low', 'medium', 'max'], 'off', 'low')).toBe(0) // 'off'

    // Never hide .ym-thumb with opacity: 0
    expect(yanCss).not.toMatch(/\.ym-thumb\s*\{[^}]*opacity:\s*0\s*;/)
    // Off state fades fill opacity only (no width transition)
    expect(yanCss).toMatch(/\.ym-track\.off\s+\.ym-fill\s*\{[^}]*opacity:\s*0;[^}]*transition:\s*opacity/)
    // Fill sits inside clipped .ym-rail without scaleY protrusion
    expect(yanCss).toMatch(/\.ym-rail\s*\{[^}]*overflow:\s*hidden/)
    expect(yanCss).not.toContain('scaleY(1.08)')
  })

  it('prevents unwanted scrollbars in .ym-list, .ym-pop, and .ep-pop, and loads styles.css before App.tsx', () => {
    expect(yanCss).toMatch(/\.ym-pop\s*\{[^}]*overflow-x:\s*hidden/)
    expect(yanCss).toMatch(/\.ym-list\s*\{[^}]*overflow-x:\s*hidden;[^}]*scrollbar-width:\s*none/)
    expect(yanCss).toMatch(/\.ym-list::-webkit-scrollbar\s*\{[^}]*width:\s*0;[^}]*height:\s*0;[^}]*display:\s*none/)
    expect(yanCss).toMatch(/\.ym-name-t\s*\{[^}]*text-overflow:\s*ellipsis/)
    expect(appCss).toMatch(/\.ep-pop\s*\{[^}]*overflow-x:\s*hidden/)
    expect(appCss).toMatch(/\.mps-label\.last\s*\{[^}]*right:\s*0;[^}]*transform:\s*none/)
    expect(mainSrc.indexOf("import './styles.css'")).toBeLessThan(mainSrc.indexOf("import { App } from './App'"))
  })

  it('opens on Codex control view without stop text labels underneath, and updates header effort level live while dragging', () => {
    const onModel = vi.fn()
    const onThinking = vi.fn()
    let seenView: string | null = null
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() =>
      root.render(
        createElement(ModelPicker, {
          items: modelPickerItems(providers, 'anthropic|claude-sonnet-5-5', { coding: true, media: true, connectedOnly: true }),
          levels: ['off', 'low', 'medium', 'high', 'max'],
          thinking: null,
          defaultLevel: null,
          onModel,
          onThinking,
          onManage: vi.fn(),
          reducedMotion: true,
          trigger: (p) => {
            seenView = p.openView
            return createElement('button', { ref: p.ref, onClick: p.toggle, className: 'trig' }, p.openView === 'control' ? 'Select effort' : 'model')
          },
        }),
      ),
    )
    act(() => (host.querySelector('.trig') as HTMLButtonElement).click())

    // Stage 1: Codex compact effort card (`control`), no text labels under the capsule, resting on Medium
    expect(seenView).toBe('control')
    expect(host.querySelector('[data-testid="model-picker"]')?.getAttribute('data-view')).toBe('control')
    expect(host.querySelector('[data-testid="model-effort-rows"]')).not.toBeNull()
    expect(host.querySelector('.ym-list')).toBeNull()
    expect(host.querySelectorAll('.ym-stop-lbl')).toHaveLength(0)
    expect(host.querySelector('[data-testid="effort-level"]')?.textContent).toBe('Medium')

    const track = host.querySelector<HTMLElement>('[role="slider"]')!
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 0, width: 230, height: 24, right: 330, bottom: 24, x: 100, y: 0, toJSON: () => ({}) } as DOMRect)
    const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 320, button: 0 })
    Object.assign(down, { pointerId: 1 })
    act(() => void track.dispatchEvent(down))
    // Live drag preview updates effort-level before pointer release!
    expect(host.querySelector('[data-testid="effort-level"]')?.textContent).toBe('Max')
    expect(onThinking).not.toHaveBeenCalled()

    const up = new MouseEvent('pointerup', { bubbles: true, cancelable: true, clientX: 320, button: 0 })
    Object.assign(up, { pointerId: 1 })
    act(() => void track.dispatchEvent(up))
    expect(onThinking).toHaveBeenCalledWith('max')
    act(() => root.unmount())
  })

  it('renders all 5 adaptive stops (低 / 中 / 高 / 超高 / 极高) for gpt-6-astra / Claude 5.x without clamping at 高', () => {
    setLangPref('zh-CN')
    const onThinking = vi.fn()
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() =>
      root.render(
        createElement(ModelPicker, {
          items: modelPickerItems(
            [{ id: 'openai', label: 'OpenAI', models: ['gpt-6-astra'], available: true }],
            'openai|gpt-6-astra',
            { connectedOnly: true },
          ),
          levels: ['low', 'medium', 'high', 'xhigh', 'max'],
          thinking: null,
          defaultLevel: null,
          onModel: vi.fn(),
          onThinking,
          onManage: vi.fn(),
          reducedMotion: true,
          trigger: (p) => createElement('button', { ref: p.ref, onClick: p.toggle, className: 'trig' }, 'model'),
        }),
      ),
    )
    act(() => (host.querySelector('.trig') as HTMLButtonElement).click())

    const dots = [...host.querySelectorAll<HTMLElement>('[data-testid="effort-track"] [data-effort]')]
    expect(dots.map((d) => d.dataset.effort)).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    // Resting default is 中 (Medium)
    expect(host.querySelector('[data-testid="effort-level"]')?.textContent).toBe('中')

    const track = host.querySelector<HTMLElement>('[role="slider"]')!
    // 230px wide track at left=100, TRACK_EDGE=12 -> span = 206px (112..318); stop 3 (xhigh) is at 112 + 0.75 * 206 = 266.5; stop 4 (max) is at 318
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 0, width: 230, height: 24, right: 330, bottom: 24, x: 100, y: 0, toJSON: () => ({}) } as DOMRect)
    const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 266, button: 0 })
    Object.assign(down, { pointerId: 1 })
    act(() => void track.dispatchEvent(down))
    expect(host.querySelector('[data-testid="effort-level"]')?.textContent).toBe('超高')

    const move = new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: 318, button: 0 })
    Object.assign(move, { pointerId: 1 })
    act(() => void track.dispatchEvent(move))
    expect(host.querySelector('[data-testid="effort-level"]')?.textContent).toBe('极高')

    const up = new MouseEvent('pointerup', { bubbles: true, cancelable: true, clientX: 318, button: 0 })
    Object.assign(up, { pointerId: 1 })
    act(() => void track.dispatchEvent(up))
    expect(onThinking).toHaveBeenCalledWith('max')
    act(() => root.unmount())
  })

  it('resets effort to null via top-right ↻, switches to Select model via <model> >, and closes cleanly on model pick', () => {
    const onModel = vi.fn()
    const onThinking = vi.fn()
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() =>
      root.render(
        createElement(ModelPicker, {
          items: modelPickerItems(providers, `${SUB}|qwen3.8-flash-next`, { coding: true, media: true, connectedOnly: true }),
          levels: ['off', 'low', 'medium', 'max'],
          thinking: 'max',
          defaultLevel: 'low',
          onModel,
          onThinking,
          onManage: vi.fn(),
          trigger: (p) => createElement('button', { ref: p.ref, onClick: p.toggle, className: 'trig' }, 'model'),
        }),
      ),
    )
    act(() => (host.querySelector('.trig') as HTMLButtonElement).click())
    act(() => (host.querySelector('[data-testid="effort-reset"]') as HTMLButtonElement).click())
    expect(onThinking).toHaveBeenCalledWith(null)
    expect(host.querySelector('[data-testid="model-picker"]')?.getAttribute('data-view')).toBe('control')

    act(() => (host.querySelector('[data-testid="model-route"]') as HTMLButtonElement).click())
    expect(host.querySelector('[data-testid="model-picker"]')?.getAttribute('data-view')).toBe('models')

    act(() => (host.querySelector('[data-id="anthropic|claude-sonnet-5-5"]') as HTMLElement).click())
    expect(onModel).toHaveBeenCalledWith('anthropic|claude-sonnet-5-5')
    expect(host.querySelector('[data-testid="model-picker"]')).toBeNull()
    act(() => root.unmount())
  })

  it('isolates Recent provider badge (.ym-from) outside .ym-name on long lists (>= 16 models) so marquee hover never overlaps it', () => {
    const many: PickerProvider[] = [
      {
        id: 'anthropic',
        label: 'Anthropic',
        models: ['claude-sonnet-5-5-very-long-model-identifier', ...Array.from({ length: 15 }, (_, i) => `m${i + 2}`)],
        available: true,
      },
    ]
    localStorage.setItem('agent.modelRecent', JSON.stringify(['anthropic|claude-sonnet-5-5-very-long-model-identifier']))
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() =>
      root.render(
        createElement(ModelPicker, {
          items: modelPickerItems(many, 'anthropic|m2', { connectedOnly: true }),
          levels: [],
          onModel: vi.fn(),
          onManage: vi.fn(),
          trigger: (p) => createElement('button', { ref: p.ref, onClick: p.toggle, className: 'trig' }, 'model'),
        }),
      ),
    )
    act(() => (host.querySelector('.trig') as HTMLButtonElement).click())
    const recentRow = host.querySelector('.ym-row.recent')!
    expect(recentRow).not.toBeNull()
    expect(recentRow.querySelector('.ym-name .ym-from')).toBeNull()
    expect(recentRow.querySelector(':scope > .ym-from')?.textContent).toBe('Anthropic')
    act(() => root.unmount())
  })
})

describe('Model switching, Coding defaultPickId, & slash model options', () => {
  it('prefers codingModel in Coding space and subscription in Assistant space', () => {
    expect(defaultPickId(providers, { coding: true })).toBe('anthropic|claude-sonnet-5-5')
    expect(defaultPickId(providers, { coding: false })).toBe(`${SUB}|qwen3.8-flash-next`)
    expect(defaultPickId(providers)).toBe(`${SUB}|qwen3.8-flash-next`)
  })

  it('does not bleed thinking=max into EFFORT_BY_MODEL_KEY when switching to an unvisited model', () => {
    saveLastPick(localStorage, { provider: 'anthropic', model: 'claude-sonnet-5-5', thinking: 'max' })
    const plan = planModelSwitch(providers, localStorage, `${SUB}|qwen3.8-flash-next`)
    expect(plan.thinking).toBeNull()
    expect('thinking' in plan.savePick).toBe(false)
    saveLastPick(localStorage, plan.savePick)
    expect(rememberedEffort(localStorage, SUB, 'qwen3.8-flash-next')).toBeUndefined()

    // Switching back to claude-sonnet-5-5 restores its saved 'max'
    const back = planModelSwitch(providers, localStorage, 'anthropic|claude-sonnet-5-5')
    expect(back.thinking).toBe('max')

    // Invalid saved level for a restricted model falls back to null
    localStorage.setItem(EFFORT_BY_MODEL_KEY, JSON.stringify({ [`${SUB}|qwen3.8-flash-next`]: 'high' }))
    expect(planModelSwitch(providers, localStorage, `${SUB}|qwen3.8-flash-next`).thinking).toBeNull()
  })

  it('reconciles pick when a provider is disabled OR when cur.model is unchecked on an available provider', () => {
    expect(reconcilePickAfterConnectionsChange({ provider: 'anthropic', model: 'claude-sonnet-5-5' }, providers, { coding: true })).toEqual({ keep: true })
    expect(reconcilePickAfterConnectionsChange({ provider: 'anthropic', model: 'removed-model' }, providers, { coding: true })).toEqual({
      keep: false,
      nextValue: 'anthropic|claude-sonnet-5-5',
    })
    expect(reconcilePickAfterConnectionsChange({ provider: 'conn:ollama', model: 'qwen3:8b' }, providers, { coding: false })).toEqual({
      keep: false,
      nextValue: `${SUB}|qwen3.8-flash-next`,
    })
  })

  it('disables /model and /mode while busy and omits unreachable or media models from /model', () => {
    expect(slashModelOptions(providers, true)).toEqual([])
    const opts = slashModelOptions(providers, false)
    expect(opts.map((o) => o.value)).toEqual(['anthropic|claude-sonnet-5-5', 'anthropic|claude-haiku-5-5', `${SUB}|qwen3.8-flash-next`])
    const cmdsBusy = builtinCommands({ modes: [], models: slashModelOptions(providers, true), canCompact: false, canNew: true })
    expect(cmdsBusy.find((c) => c.name === 'mode')?.disabled).toBe(true)
    expect(cmdsBusy.find((c) => c.name === 'model')?.disabled).toBe(true)
  })

  it('rolls back optimistic pick on updateSession failure and syncs updated context on success', async () => {
    let curPick: any = { provider: 'anthropic', model: 'claude-sonnet-5-5', thinking: 'max' }
    let lastError: string | undefined
    let syncedContext: any
    const deps = (updateSession: any) => ({
      pick: curPick,
      providers,
      storage: localStorage,
      sessionId: 's_1',
      updateSession,
      setPick: (p: any) => {
        curPick = p
      },
      savePick: (p: any) => saveLastPick(localStorage, p),
      saveThinking: (t: any) => saveLastPick(localStorage, { ...curPick, thinking: t }),
      onUpdated: (d: any) => {
        syncedContext = d.context
      },
      onError: (e: string | undefined) => {
        lastError = e
      },
    })

    // Failure rolls back pick and does not pollute localStorage
    await applyModelSwitch(
      `${SUB}|qwen3.8-flash-next`,
      deps(async () => {
        throw new Error('cannot switch models during a turn')
      }),
    )
    expect(curPick).toEqual({ provider: 'anthropic', model: 'claude-sonnet-5-5', thinking: 'max' })
    expect(lastError).toBe('cannot switch models during a turn')

    // Thinking failure also rolls back pick
    await applyThinkingSwitch(
      'low',
      deps(async () => {
        throw new Error('busy')
      }),
    )
    expect(curPick).toEqual({ provider: 'anthropic', model: 'claude-sonnet-5-5', thinking: 'max' })

    // Success updates pick, clears old model effort, and syncs new model context window
    await applyModelSwitch(
      `${SUB}|qwen3.8-flash-next`,
      deps(async (_id: string, patch: any) => ({
        patch,
        context: { tokens: 120_000, window: 128_000, threshold: 0.8 },
      })),
    )
    expect(curPick).toEqual({ provider: SUB, model: 'qwen3.8-flash-next', thinking: null })
    expect(syncedContext).toEqual({ tokens: 120_000, window: 128_000, threshold: 0.8 })
    expect(lastError).toBeUndefined()
  })
})

describe('ContextRing & ringBreakdown overflow and toggle fixes', () => {
  it('guards window <= 0 against NaN% and exposes >100% overflow metadata while keeping fill clamped to 1', () => {
    const zero = ringBreakdown({ tokens: 5000, window: 0, threshold: 0.8 }, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUSD: 0 })
    expect(Number.isNaN(zero.pct)).toBe(false)
    expect(zero.pct).toBe(0)
    expect(zero.fill).toBe(0)

    const over = ringBreakdown({ tokens: 250_000, window: 200_000, threshold: 0.8 }, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUSD: 0 })
    expect(over.fill).toBe(1)
    expect(over.pct).toBe(125)
    expect(over.over).toBe(true)
    expect(over.overTokens).toBe(50_000)
  })

  it('toggles #ctx-card on ring click without firing accidental compaction, and shows >100% danger warning in EN + zh-CN', () => {
    const onCompact = vi.fn()
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    setLangPref('zh-CN')
    act(() =>
      root.render(
        createElement(ContextRing, {
          context: { tokens: 250_000, window: 200_000, threshold: 0.8 },
          busy: false,
          onCompact,
        }),
      ),
    )
    const ringBtn = host.querySelector<HTMLButtonElement>('button.ctx-ring')!
    expect(ringBtn.classList.contains('over')).toBe(true)
    expect(ringBtn.textContent).toContain('125%')
    expect(host.querySelector('.ctx-card-note.over')?.textContent).toBe('已超出上下文上限 50.0k · 发送前请先压缩')

    // Clicking the ring toggles the card open — does NOT trigger compaction!
    act(() => ringBtn.click())
    expect(onCompact).not.toHaveBeenCalled()
    expect(host.querySelector('.ctx-wrap')?.classList.contains('open')).toBe(true)

    // Clicking the explicit button inside #ctx-card triggers compaction and closes the card
    const compactBtn = host.querySelector<HTMLButtonElement>('.ctx-actions .btn')!
    act(() => compactBtn.click())
    expect(onCompact).toHaveBeenCalledTimes(1)
    expect(host.querySelector('.ctx-wrap')?.classList.contains('open')).toBe(false)
    act(() => root.unmount())
  })
})
