import { describe, expect, it } from 'vitest'
import { modelChipLabel, modelPickerItems, providerLabel, unavailableHint, type PickerProvider } from '../src/renderer/src/lib/model-picker'

const ds: PickerProvider = { id: 'deepseek', label: 'DeepSeek (proxy)', models: ['deepseek-flash', 'deepseek-v4-pro'], available: true, keyEnv: 'DEEPSEEK_API_KEY', connection: { id: 'c_1', preset: 'deepseek', protocol: 'openai-chat', tint: '#4d6bfe' } }
const oa: PickerProvider = { id: 'openai', models: ['gpt-5'], available: false, keyEnv: 'OPENAI_API_KEY' }
const mock: PickerProvider = { id: 'mock', models: ['scripted'], available: false }
const kimi: PickerProvider = { id: 'conn:c_k', label: 'Kimi', models: ['kimi-k2'], available: true, keyEnv: 'MOONSHOT_API_KEY', connection: { id: 'c_k', preset: 'kimi', protocol: 'openai-chat', tint: '#4f6bed', enabled: true, keySource: 'stored' } }
const off: PickerProvider = { id: 'conn:c_off', label: 'Off one', models: ['x'], available: false, connection: { id: 'c_off', preset: 'custom', protocol: 'openai-chat', enabled: false } }
const nokey: PickerProvider = { id: 'conn:c_g', label: 'Gemini', models: ['gemini-2.5-pro'], available: false, keyEnv: 'GEMINI_API_KEY', connection: { id: 'c_g', preset: 'gemini', protocol: 'gemini', enabled: true, keySource: 'missing' } }
const empty: PickerProvider = { id: 'conn:c_e', label: 'Empty', models: [], available: false, connection: { id: 'c_e', preset: 'ollama', protocol: 'openai-chat', enabled: true, keySource: 'none' } }

describe('model picker groups (BL-050b)', () => {
  it('lists only usable providers (t186u): no keyless built-ins, off/empty connections or an unrunnable mock', () => {
    const items = modelPickerItems([ds, oa, mock, kimi, off, nokey, empty], 'conn:c_k|kimi-k2')
    expect([...new Set(items.map((i) => i.section))]).toEqual(['DeepSeek (proxy)', 'Kimi'])
    expect(items.map((i) => i.id)).toEqual(['deepseek|deepseek-flash', 'deepseek|deepseek-v4-pro', 'conn:c_k|kimi-k2'])
    expect(items.find((i) => i.checked)?.id).toBe('conn:c_k|kimi-k2')
    expect(items.find((i) => i.id === 'conn:c_k|kimi-k2')?.tint).toBe('#4f6bed')
    expect(items.some((i) => i.disabled || i.description)).toBe(false)
    expect(modelPickerItems([oa, nokey, off, empty, mock])).toEqual([])
  })
  it('keeps a current model that became unusable, alone and marked unavailable (nothing switches silently)', () => {
    const items = modelPickerItems([kimi, off], 'conn:c_off|x')
    expect(items.map((i) => i.id)).toEqual(['conn:c_k|kimi-k2', 'conn:c_off|x'])
    expect(items[1]).toMatchObject({ checked: true, disabled: true, unavailable: true, description: 'Connection is off' })
    // key removed: the other models of that provider stay hidden
    const gone = modelPickerItems([ds, oa], 'openai|gpt-6-sol')
    expect(gone.map((i) => i.id)).toEqual(['deepseek|deepseek-flash', 'deepseek|deepseek-v4-pro', 'openai|gpt-6-sol'])
    expect(gone[2]).toMatchObject({ unavailable: true, description: 'Add a key on Connections' })
    // a model no longer in a usable provider's list stays listed after its group
    const extra = modelPickerItems([kimi, ds], 'conn:c_k|old-model')
    expect(extra.map((i) => i.label)).toEqual(['kimi-k2', 'old-model', 'deepseek-flash', 'deepseek-v4-pro'])
    expect(extra[1]).toMatchObject({ checked: true, unavailable: true })
  })
  it('explains why a group is unavailable, never with an env var name', () => {
    expect(unavailableHint(nokey)).toBe('Add a key on Connections')
    expect(unavailableHint(off)).toBe('Connection is off')
    expect(unavailableHint(empty)).toBe('No models enabled')
    expect(unavailableHint(oa)).toBe('Add a key on Connections')
    expect(unavailableHint(kimi)).toBeUndefined()
    for (const p of [ds, oa, kimi, nokey]) expect(JSON.stringify(modelPickerItems([ds, oa, kimi, nokey], `${p.id}|${p.models[0]}`))).not.toMatch(/_API_KEY/)
  })
  it('labels', () => {
    expect(providerLabel({ id: 'anthropic' })).toBe('Anthropic')
    expect(providerLabel(kimi)).toBe('Kimi')
    expect(modelChipLabel([kimi], 'conn:c_k|kimi-k2')).toBe('kimi-k2 · Kimi')
    expect(modelChipLabel([], 'conn:gone|m')).toBe('m · removed connection')
    expect(modelChipLabel([ds], 'deepseek|deepseek-flash')).toBe('deepseek-flash')
    expect(modelChipLabel([ds], undefined)).toBe('')
  })
})
