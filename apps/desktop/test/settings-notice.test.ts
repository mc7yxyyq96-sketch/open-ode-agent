import { describe, expect, it } from 'vitest'
import { settingsFromEvent } from '@ode/client'
import { liveProviderName, noticeLabel, noticeSegments, seedSettings } from '../src/renderer/src/lib/settings-notice'
import type { PickerProvider } from '../src/renderer/src/lib/model-picker'

const providers: PickerProvider[] = [
  { id: 'mock', models: ['scripted'], available: true },
  { id: 'deepseek', label: 'DeepSeek (work)', models: ['deepseek-flash'], available: true, connection: { id: 'ds', preset: 'deepseek', protocol: 'openai-chat', tint: '#4d6bfe' } },
  { id: 'conn:o1', label: 'Ollama (renamed)', models: ['qwen', 'gpt'], available: true, connection: { id: 'o1', preset: 'ollama', protocol: 'openai-chat', tint: '#888888' } },
]
const s = (model: string, mode = 'default', extra: Record<string, string> = {}) => settingsFromEvent({ mode, model, ...extra })

describe('BL-104 settings notice segments', () => {
  it('prefers the live connection name, falls back to the event label, flags removed ones', () => {
    expect(liveProviderName(s('conn:o1/qwen', 'default', { providerLabel: 'Ollama' }), providers)).toBe('Ollama (renamed)')
    expect(liveProviderName(s('conn:gone/qwen', 'default', { providerLabel: 'Old box' }), providers)).toBe('Old box')
    expect(liveProviderName(s('conn:gone/qwen'), providers)).toBe('removed connection')
    expect(liveProviderName(s('mock/scripted'), providers)).toBe('Mock (scripted)')
  })
  it('model change: tint, old model and old provider only when it differs', () => {
    const segs = noticeSegments({ now: s('conn:o1/gpt'), from: s('conn:o1/qwen'), changed: ['model'] }, providers)
    expect(segs).toEqual([{ field: 'model', key: 'Model', value: 'gpt', sub: 'Ollama (renamed)', tint: '#888888', from: 'qwen' }])
    const cross = noticeSegments({ now: s('conn:o1/gpt'), from: s('mock/scripted'), changed: ['model'] }, providers)
    expect(cross[0]).toMatchObject({ from: 'scripted', fromSub: 'Mock (scripted)' })
    expect(noticeLabel(cross)).toBe('Model: scripted · Mock (scripted) → gpt · Ollama (renamed)')
  })
  it('mode and thinking segments; thinking hidden on a first notice without a level', () => {
    const first = noticeSegments({ now: s('mock/scripted', 'plan'), changed: ['mode', 'model', 'thinking'] }, providers)
    expect(first.map((x) => x.field)).toEqual(['mode', 'model'])
    expect(first[0]).toMatchObject({ value: 'Plan', mode: 'plan' })
    expect(first[0]!.from).toBeUndefined()
    const t = noticeSegments({ now: s('deepseek/deepseek-flash', 'default', { thinking: 'high' }), from: s('deepseek/deepseek-flash'), changed: ['thinking'] }, providers)
    expect(noticeLabel(t)).toBe('Thinking: Default → High')
  })
  it('seeds the view settings from the session detail', () => {
    expect(seedSettings({ mode: 'acceptEdits', meta: { model: 'conn:o1/meta/llama', thinking: 'low' } }, providers)).toEqual({ mode: 'acceptEdits', provider: 'conn:o1', model: 'meta/llama', providerLabel: 'Ollama (renamed)', thinking: 'low' })
    expect(seedSettings({ mode: 'default', meta: { model: 'mock/scripted' } }, [])).toEqual({ mode: 'default', provider: 'mock', model: 'scripted' })
  })
})
