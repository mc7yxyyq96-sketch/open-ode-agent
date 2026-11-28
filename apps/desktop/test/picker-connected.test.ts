// @vitest-environment jsdom
/**
 * t261u (「没连接的模型不要出现在模型选择器里」): the composer's model menu lists connected models only — no key / no
 * login / turned-off connection / stopped local server / rejected key → not listed, not even the chat's current model
 * (the pill still names it). Empty groups disappear; with nothing connected the menu shows the empty state with
 * 「管理模型和连接…」. Before: the current model stayed listed, marked 「不可用」, and stopped local servers were listed.
 */
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLangPref } from '../src/renderer/src/i18n'
import { modelPickerItems, providerUsable } from '../src/renderer/src/lib/model-picker'
import { Composer } from '../src/renderer/src/ui/Composer'
import { pickerRows } from '../src/renderer/src/ui/ModelPicker'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as any).ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
}
beforeEach(() => void vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null))
afterEach(() => {
  vi.restoreAllMocks()
  setLangPref('en')
  localStorage.clear()
  document.body.innerHTML = ''
})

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
  // no key
  { id: 'anthropic', models: ['claude-x'], available: false, keyEnv: 'ANTHROPIC_API_KEY', thinking: ['off', 'low', 'high', 'max'] },
  // a turned-off connection with an image model
  { id: 'conn:zp', label: '智谱', models: ['glm-5.3', 'cogview-4'], available: false, connection: { id: 'zp', preset: 'glm', protocol: 'openai', enabled: false }, modelInfo: { 'cogview-4': { name: 'CogView-4', kind: 'image' } }, thinking: [] },
  // a local server that is not running (keyless; the server marks it)
  { id: 'conn:ollama', label: 'Ollama', models: ['qwen3-coder:30b'], available: true, reachable: false, connection: { id: 'ollama', preset: 'ollama', protocol: 'openai', keySource: 'none' }, thinking: [] },
]

async function render(over: Record<string, unknown> = {}) {
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const box = document.createElement('div')
  document.body.append(box)
  const r = createRoot(box)
  const props = {
    draft: '', setDraft: () => {}, onSend: () => {}, onStop: () => {}, busy: false, disabled: false, modes: ['default'], setMode: () => {},
    providers, model: 'anthropic|claude-x', setModel: vi.fn(), thinking: null, thinkingLevels: [], setThinking: vi.fn(),
    usage: { inputTokens: 0, outputTokens: 0 }, onOpenFolder: () => {}, onSkills: () => {}, commands: [],
    ...over,
  }
  await act(async () => r.render(createElement(Composer as any, props)))
  const open = () => act(async () => box.querySelector<HTMLElement>('[data-testid="model-chip"]')!.click())
  return { box, act, open }
}
const listed = (box: HTMLElement) => [...box.querySelectorAll<HTMLElement>('[data-testid="model-picker"] [role="option"]')].map((r) => r.dataset.id)

describe('only connected models in the model menu (t261u)', () => {
  it('a stopped local server is not usable', () => {
    expect(providerUsable(providers[3])).toBe(false)
    expect(providerUsable({ ...providers[3], reachable: undefined })).toBe(true)
  })
  it('connectedOnly drops the disconnected current model (other pickers still keep it, muted)', () => {
    expect(modelPickerItems(providers, 'anthropic|claude-x', { media: true, connectedOnly: true }).map((i) => i.id)).toEqual([`${SUB}|qwen3.8-flash-next`, `${SUB}|plain`])
    expect(modelPickerItems(providers, 'anthropic|claude-x').find((i) => i.id === 'anthropic|claude-x')?.unavailable).toBe(true)
  })
  it('the composer menu lists the connected models only — not the current one, no 「unavailable」, no empty groups', async () => {
    const { box, open } = await render()
    // the pill still names the chat's model
    expect(box.querySelector('[data-testid="model-chip"]')?.textContent).toContain('claude-x')
    await open()
    expect(listed(box)).toEqual([`${SUB}|qwen3.8-flash-next`, `${SUB}|plain`])
    const pop = box.querySelector('[data-testid="model-picker"]')!
    expect(pop.textContent).not.toMatch(/unavailable|claude-x|qwen3-coder|CogView|Ollama|智谱/)
    expect(pop.querySelector('[data-testid="mp-group-image"]')).toBeNull()
  })
  it('nothing connected: the empty state with 「Manage models and connections…」', async () => {
    const { box, open } = await render({ providers: providers.slice(1) })
    await open()
    expect(listed(box)).toEqual([])
    const add = box.querySelector('[data-testid="model-add-empty"]')
    expect(add?.textContent).toBe('Manage models and connections…')
  })
  it('最近 never offers a disconnected model, and stays hidden while the list is short (≤ 4 models, nothing to scroll past)', () => {
    const items = modelPickerItems(providers, 'anthropic|claude-x', { media: true, connectedOnly: true })
    const recent = ['anthropic|claude-x', 'conn:ollama|qwen3-coder:30b', `${SUB}|plain`]
    const title = () => ''
    expect(pickerRows(items, '', recent, title, 'Recent').some((r) => r.key.startsWith('recent:'))).toBe(false) // 2 models
    const many = [...items, ...['a', 'b', 'c'].map((m) => ({ ...items[1]!, id: `${SUB}|${m}`, label: m }))]
    const rec = pickerRows(many, '', recent, title, 'Recent').filter((r) => r.key.startsWith('recent:'))
    expect(rec.map((r) => r.it.id)).toEqual([`${SUB}|plain`])
  })
})
