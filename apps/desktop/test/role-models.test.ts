import { describe, expect, it } from 'vitest'
import type { PickerProvider } from '../src/renderer/src/lib/model-picker'
import { isUsable, modelText, pinnedCount, roleModelGroups, roleModelSummary, roleModelValue, valueToPin } from '../src/renderer/src/lib/role-models'

const ds: PickerProvider = { id: 'deepseek', models: ['deepseek-flash', 'deepseek-v4-pro'], available: true, keyEnv: 'DEEPSEEK_API_KEY' }
const oa: PickerProvider = { id: 'openai', models: ['gpt-5'], available: false, keyEnv: 'OPENAI_API_KEY' }
const kimi: PickerProvider = { id: 'conn:c_k', label: 'Kimi', models: ['kimi-k2'], available: true, connection: { id: 'c_k', preset: 'kimi', protocol: 'openai-chat', tint: '#4f6bed', enabled: true } }
const all = [ds, oa, kimi]

describe('Settings → Sub-agents model choices (BL-051)', () => {
  it('builds defaults first, then the usable models by provider (keyless providers left out, t186u)', () => {
    const g = roleModelGroups(all, {}, 'deepseek/deepseek-flash')
    expect(g.map((x) => x.label)).toEqual(['Defaults', 'DeepSeek', 'Kimi'])
    expect(g[0]!.options).toEqual([
      { value: '', label: 'Default · main model' },
      { value: 'inherit', label: 'Always the main model' },
    ])
    expect(g[2]).toMatchObject({ tint: '#4f6bed', options: [{ value: 'conn:c_k/kimi-k2', label: 'kimi-k2' }] })
    expect(g).toHaveLength(3)
    expect(roleModelGroups(all, { model: 'conn:c_k/kimi-k2' })[0]!.options[0]!.label).toBe('Default · kimi-k2 · Kimi')
  })

  it('keeps a pinned model that is gone, and maps values to pins', () => {
    const g = roleModelGroups(all, { pinned: 'conn:c_x/old' })
    expect(g.at(-1)).toEqual({ label: 'Not available now', options: [{ value: 'conn:c_x/old', label: 'conn:c_x/old' }] })
    expect(roleModelValue({})).toBe('')
    expect(roleModelValue({ pinned: 'inherit' })).toBe('inherit')
    expect(valueToPin('')).toBeNull()
    expect(valueToPin('deepseek/deepseek-flash')).toBe('deepseek/deepseek-flash')
  })

  it('summarises where each role model comes from, flagging unusable pins', () => {
    const main = 'deepseek/deepseek-flash'
    expect(roleModelSummary(all, {}, main)).toEqual({ text: 'Follows the main model · deepseek-flash · DeepSeek', tone: 'main' })
    expect(roleModelSummary(all, { pinned: 'inherit', model: 'openai/gpt-5' }, main)).toEqual({ text: 'Always the main model · deepseek-flash · DeepSeek', tone: 'main' })
    expect(roleModelSummary(all, { model: 'conn:c_k/kimi-k2' }, main)).toEqual({ text: 'Role file · kimi-k2 · Kimi', tone: 'role' })
    expect(roleModelSummary(all, { pinned: 'deepseek/deepseek-v4-pro' }, main)).toEqual({ text: 'Pinned · deepseek-v4-pro · DeepSeek', tone: 'pinned' })
    expect(roleModelSummary(all, { pinned: 'openai/gpt-5' }, main).tone).toBe('missing')
    expect(isUsable(all, 'conn:c_k/nope')).toBe(false)
    expect(isUsable(all, 'bare-model')).toBe(true)
    expect(modelText(all, 'mock/fast')).toBe('mock/fast')
  })

  it('counts pinned roles', () => {
    expect(pinnedCount([{}, {}])).toBe('2 roles · all on their defaults')
    expect(pinnedCount([{ pinned: 'inherit' }, {}, {}])).toBe('1 of 3 roles set here')
  })
})
