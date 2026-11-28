// @vitest-environment jsdom
/**
 * lane/picker-yan (t257u) supersedes the menu layout below: the menu now opens on a route row + slider, the list is
 * its second view (after Yan Agent). Kept: ONE pill, levels never close the menu.
 * lane/picker-fix (t245u, t248u): the composer's model + effort control is ONE pill
 * "Qwen3.8 Flash · Max" that opens ONE menu: the models, then a thinking-effort slider (click/drag the track, or
 * click a >=28px full-width level label). Picking a model closes the menu; changing the level does not.
 * Before: two half pills; the effort half used the class `effort` (height 12px), so it shrank and its top/bottom
 * took no clicks; its popover was a hover slider that covered rows. The Electron probe (scripts/shots-picker-fix.mjs)
 * checks the real layout with elementFromPoint.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { Composer } from '../src/renderer/src/ui/Composer'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as any).ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
}
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})
afterEach(() => {
  vi.restoreAllMocks()
  setLangPref('en')
  localStorage.clear()
  document.body.innerHTML = ''
})

const css = fs.readFileSync(path.resolve(import.meta.dirname, '../src/renderer/src/styles.css'), 'utf8')
/** every declaration block whose selector list contains exactly `sel` */
const blocks = (sel: string) =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1]!.split(',').some((s) => s.trim() === sel)).map((m) => m[2]!)

const SUB = 'conn:c_sub'
const providers: any[] = [
  {
    id: SUB,
    label: 'Ode Agent',
    models: ['qwen3.8-flash-next', 'plain'],
    available: true,
    connection: { id: 'c_sub', preset: 'custom', protocol: 'openai' },
    thinking: ['off', 'low', 'medium', 'max'],
    modelThinking: { 'qwen3.8-flash-next': ['off', 'low', 'medium', 'max'], plain: [] },
    modelInfo: { 'qwen3.8-flash-next': { name: 'Qwen3.8 Flash Next', thinkingDefault: 'low' } },
  },
]

async function render(over: Record<string, unknown> = {}) {
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const box = document.createElement('div')
  document.body.append(box)
  const r = createRoot(box)
  const props = {
    draft: '',
    setDraft: () => {},
    onSend: () => {},
    onStop: () => {},
    busy: false,
    disabled: false,
    modes: ['default'],
    setMode: () => {},
    providers,
    model: `${SUB}|qwen3.8-flash-next`,
    setModel: vi.fn(),
    thinking: 'max',
    thinkingLevels: ['off', 'low', 'medium', 'max'],
    setThinking: vi.fn(),
    usage: { inputTokens: 0, outputTokens: 0 },
    onOpenFolder: () => {},
    onSkills: () => {},
    commands: [],
    ...over,
  }
  await act(async () => r.render(createElement(Composer as any, props)))
  return { box, act, props }
}
const frame = () => new Promise((res) => setTimeout(res, 30))

describe('one pill, one menu (t245u/t246u)', () => {
  const chip = (box: HTMLElement) => box.querySelector<HTMLElement>('[data-testid="model-chip"]')!
  it('shows model and effort in one chip, with no separate effort button', async () => {
    const { box } = await render()
    expect(chip(box)).not.toBeNull()
    expect(chip(box).querySelector('.chip-model-name')?.textContent).toBe('Qwen3.8 Flash')
    expect(chip(box).querySelector('[data-testid="think-tag"]')?.textContent).toContain('Max')
    expect(box.querySelector('[data-testid="effort-chip"]')).toBeNull()
    expect(box.querySelectorAll('.composer-bar .chip.model, .composer-bar [class*="effort-chip"]').length).toBe(1)
  })
  it('no chip carries the 12px meter class `effort` (it squashed the old effort half)', async () => {
    const { box } = await render()
    expect([...box.querySelectorAll('button.chip')].some((b) => b.classList.contains('effort'))).toBe(false)
    expect(blocks('.effort').join(';')).toMatch(/height:\s*12px/)
  })
  it('a model without levels: just the model name, no effort part', async () => {
    const { box } = await render({ model: `${SUB}|plain`, thinkingLevels: [] })
    expect(chip(box).querySelector('[data-testid="think-tag"]')).toBeNull()
    await (await import('react')).act(async () => chip(box).click())
    expect(box.querySelector('[data-testid="model-effort-rows"]')).toBeNull()
  })
  it('Codex pill: name + effort + chevron at rest (no Brain icon), Select effort ⌄ while control card is open, and name + effort + chevron on model list', async () => {
    const { box, act } = await render()
    expect(chip(box).classList.contains('ym-pill')).toBe(true)
    expect(chip(box).querySelector('.ym-pill-icon')).toBeNull()
    expect(chip(box).querySelector('.think-dot')).toBeNull()
    expect(chip(box).querySelector('.ym-pill-chev')).not.toBeNull()

    await act(async () => chip(box).click())
    expect(chip(box).classList.contains('selecting-effort')).toBe(true)
    expect(chip(box).querySelector('.ym-pill-select')?.textContent).toBe('Select effort')
    expect(chip(box).querySelector('.ym-pill-chev')).not.toBeNull()

    await act(async () => box.querySelector<HTMLElement>('[data-testid="model-route"]')!.click())
    expect(chip(box).classList.contains('selecting-effort')).toBe(false)
    expect(chip(box).querySelector('.chip-model-name')?.textContent).toBe('Qwen3.8 Flash')
    expect(chip(box).querySelector('[data-testid="think-tag"]')?.textContent).toContain('Max')
  })
  it('opens on the Codex compact control card first, and clicking <model> > opens the Select model list', async () => {
    const { box, act } = await render()
    await act(async () => chip(box).click())
    const pop = box.querySelector('[data-testid="model-picker"]')!
    expect(pop.getAttribute('data-view')).toBe('control')
    expect(pop.querySelector('[data-testid="model-route"]')?.textContent).toContain('Qwen3.8 Flash Next')
    expect(pop.querySelector('[data-testid="effort-level"]')?.textContent).toBe('Max')
    const slider = pop.querySelector<HTMLElement>('[data-testid="model-effort-rows"] [role="slider"]')!
    expect(slider.getAttribute('aria-valuetext')).toBe('Max')
    const dots = [...pop.querySelectorAll<HTMLElement>('[data-testid="model-effort-rows"] [data-effort]')]
    expect(dots.map((r) => r.dataset.effort)).toEqual(['off', 'low', 'medium', 'max'])
    expect(dots.find((r) => r.classList.contains('on'))?.dataset.effort).toBe('max')
    expect(dots.find((r) => r.dataset.default === 'true')?.dataset.effort).toBe('low')
    expect(box.querySelector('[data-testid="effort-popover"]')).toBeNull()

    await act(async () => pop.querySelector<HTMLElement>('[data-testid="model-route"]')!.click())
    expect(pop.getAttribute('data-view')).toBe('models')
    expect([...pop.querySelectorAll('.ym-list [role="option"]')].map((r) => (r as HTMLElement).dataset.id)).toEqual([`${SUB}|qwen3.8-flash-next`, `${SUB}|plain`])
  })
  it('the menu CSS uses tokens only and matches the 24px Codex capsule geometry', () => {
    const yan = fs.readFileSync(path.resolve(import.meta.dirname, '../src/renderer/src/ui/model-picker-yan.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(yan).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i)
    expect(yan).toMatch(/\.ym-track \{[^}]*height:\s*24px/)
    expect(yan).toMatch(/\.ym-route \{[^}]*height:\s*22px/)
  })
  it('clicking a level keeps the control card open; clicking a model row in Select model picks it and closes cleanly', async () => {
    const { box, act, props } = await render()
    await act(async () => chip(box).click())
    for (const l of ['off', 'low', 'medium']) {
      const sel = `[data-testid="model-effort-rows"] [data-effort="${l}"]`
      await act(async () => box.querySelector<HTMLElement>(sel)!.click())
      expect(props.setThinking).toHaveBeenLastCalledWith(l)
      expect(box.querySelector('[data-testid="model-picker"]')).not.toBeNull()
    }
    await act(async () => box.querySelector<HTMLElement>('[data-testid="model-route"]')!.click())
    await act(async () => box.querySelector<HTMLElement>(`[role="option"][data-id="${SUB}|plain"]`)!.click())
    expect(props.setModel).toHaveBeenCalledWith(`${SUB}|plain`)
    expect(box.querySelector('[data-testid="model-picker"]')).toBeNull()
  })
  it('keyboard: model-route has focus on open, ArrowDown reaches the slider, left/right change the level, Esc closes', async () => {
    const { box, act, props } = await render()
    await act(async () => chip(box).click())
    await act(frame)
    const route = box.querySelector<HTMLElement>('[data-testid="model-route"]')!
    expect(document.activeElement).toBe(route)
    const key = (el: Element, k: string) => act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })))
    await key(route, 'ArrowDown')
    const slider = box.querySelector<HTMLElement>('[data-testid="model-effort-rows"] [role="slider"]')!
    expect(document.activeElement).toBe(slider)
    // current is Max -> left lands on Medium; the menu stays open
    await key(slider, 'ArrowLeft')
    expect(props.setThinking).toHaveBeenLastCalledWith('medium')
    expect(box.querySelector('[data-testid="model-picker"]')).not.toBeNull()
    await key(slider, 'Escape')
    expect(box.querySelector('[data-testid="model-picker"]')).toBeNull()
  })
  it('typing a filter narrows the list (long lists >= 16 models get the filter field)', async () => {
    const { box, act } = await render({ providers: [{ ...providers[0], models: Array.from({ length: 16 }, (_, i) => (i ? `m${i}` : 'qwen3.8-flash-next')) }] })
    await act(async () => chip(box).click())
    await act(async () => box.querySelector<HTMLElement>('[data-testid="model-route"]')!.click())
    const input = box.querySelector<HTMLInputElement>('[data-testid="model-filter"]')!
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => (set.call(input, 'm3'), input.dispatchEvent(new Event('input', { bubbles: true }))))
    expect([...box.querySelectorAll('.ym-list [role="option"]')].map((r) => (r as HTMLElement).dataset.id)).toEqual([`${SUB}|m3`])
    expect(box.querySelector('[role="slider"]')).toBeNull()
  })
})
