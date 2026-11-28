import { describe, expect, it } from 'vitest'
import type { PickerProvider } from '../src/renderer/src/lib/model-picker'
import { attachFate, imageChip, likelyVision, relayGroups, relayLabel, relayStatus, relaySummary } from '../src/renderer/src/lib/vision-relay'
import { attachSummary } from '../src/renderer/src/lib/attachments'

const ds: PickerProvider = { id: 'deepseek', models: ['deepseek-flash'], available: true, keyEnv: 'DEEPSEEK_API_KEY' }
const oa: PickerProvider = { id: 'openai', models: ['o1-mini', 'gpt-4o'], available: true, keyEnv: 'OPENAI_API_KEY' }
const off: PickerProvider = { id: 'anthropic', models: ['claude-sonnet-4-5'], available: false, keyEnv: 'ANTHROPIC_API_KEY' }
const all = [ds, oa, off]

describe('vision relay wording (BL-054b)', () => {
  it('labels relay models and image chips', () => {
    expect(relayLabel('openai/gpt-4o', all)).toBe('gpt-4o · OpenAI')
    expect(relayLabel('conn:gone/m', all)).toBe('m · saved connection')
    expect(relayLabel('plain')).toBe('plain')
    expect(imageChip({})).toBeUndefined()
    expect(imageChip({ toModel: true })?.tone).toBe('seen')
    expect(imageChip({ toModel: false })).toEqual({ tone: 'text', text: 'Text-only model · got the file path' })
    expect(imageChip({ toModel: false, relay: 'openai/gpt-4o', label: (x) => relayLabel(x, all) })).toEqual({ tone: 'relay', text: 'Text-only model · described by gpt-4o · OpenAI' })
    // the live "describedBy" wins and works even when vision is unknown (reopened history)
    expect(imageChip({ describedBy: 'mock/vision' })?.tone).toBe('relay')
  })

  it('says what happens to attachments on send', () => {
    expect(attachFate(undefined)).toBeUndefined()
    expect(attachFate(true, 'x/y')).toBe('the model sees them')
    expect(attachFate(false)).toMatch(/file paths/)
    expect(attachFate(false, 'openai/gpt-4o', (x) => relayLabel(x, all))).toBe('text-only model: gpt-4o · OpenAI describes them first')
    expect(attachSummary([{ name: 'a.png' } as any], false, 'openai/gpt-4o')).toMatch(/describes them first/)
  })

  it('summarises relay rows: fresh, cached, partial and failed', () => {
    const base = { model: 'openai/gpt-4o', failed: [], cached: 0, durationMs: 1234 }
    expect(relaySummary({ ...base, described: ['a.png'], tokens: 1500, costUSD: 0.002 })).toEqual({ tone: 'ok', title: 'Described a.png for the text-only model', meta: 'openai/gpt-4o · 1.5k tokens · $0.0020 · 1.2s', errors: [] })
    expect(relaySummary({ ...base, described: ['a.png', 'b.png', 'c.png'], cached: 3 }).meta).toBe('openai/gpt-4o · from cache')
    const part = relaySummary({ ...base, described: ['a.png'], failed: [{ name: 'b.png', error: 'HTTP 400' }], tokens: 10 })
    expect(part.tone).toBe('warn')
    expect(part.errors).toEqual(['b.png: HTTP 400'])
    expect(relaySummary({ ...base, described: [], failed: [{ name: '', error: 'Vision relay x unavailable: no key' }] })).toMatchObject({ tone: 'error', title: 'Vision relay unavailable' })
    expect(relaySummary({ ...base, described: [], failed: [{ name: 'a.png', error: 'boom' }] }).title).toBe("Couldn't describe a.png")
  })

  it('builds relay choices and the status line', () => {
    expect(likelyVision('openai/gpt-4o')).toBe(true)
    expect(likelyVision('deepseek/deepseek-flash')).toBe(false)
    const g = relayGroups(all)
    expect(g[0]!.options[0]).toMatchObject({ value: '' })
    expect(g.map((x) => x.label)).toEqual(['Relay', 'DeepSeek', 'OpenAI'])
    // vision-capable models first, and marked
    expect(g[2]!.options.map((o) => o.label)).toEqual(['gpt-4o · sees images', 'o1-mini'])
    expect(relayGroups(all, 'anthropic/claude-sonnet-4-5').at(-1)).toEqual({ label: 'Saved', options: [{ value: 'anthropic/claude-sonnet-4-5', label: 'anthropic/claude-sonnet-4-5 (not available now)', vision: true }] })
    expect(relayStatus(all).tone).toBe('off')
    expect(relayStatus(all, 'openai/gpt-4o')).toMatchObject({ tone: 'on' })
    expect(relayStatus(all, 'deepseek/deepseek-flash').text).toMatch(/may not see images/)
    expect(relayStatus(all, 'anthropic/claude-sonnet-4-5').text).toMatch(/not available/)
  })
})
