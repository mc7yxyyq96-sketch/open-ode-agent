import { describe, expect, it } from 'vitest'
import { applyEvent, changedFields, emptyState, mergeChange, providerName, settingsFromEvent, settingsText, splitModel, type ChatState } from '../src'

const upd = (model: string, mode = 'default', extra: Record<string, string> = {}) => ({ type: 'session.updated', mode, model, ...extra }) as any
const notices = (st: ChatState) => st.items.filter((i) => i.kind === 'notice') as any[]

describe('BL-104 settings helpers', () => {
  it('splits provider/model keeping slashes in the model id', () => {
    expect(splitModel('conn:or-1/meta/llama-3')).toEqual({ provider: 'conn:or-1', model: 'meta/llama-3' })
    expect(splitModel('bare')).toEqual({ provider: '', model: 'bare' })
  })
  it('names providers: connection label, removed connection, readable built-ins', () => {
    expect(providerName({ provider: 'conn:x', providerLabel: 'Ollama' })).toBe('Ollama')
    expect(providerName({ provider: 'conn:x' })).toBe('removed connection')
    expect(providerName({ provider: 'deepseek' })).toBe('DeepSeek')
  })
  it('lists only changed fields and writes old → new', () => {
    const a = settingsFromEvent(upd('conn:o/qwen', 'default', { providerLabel: 'Ollama' }))
    const b = settingsFromEvent(upd('conn:o/qwen', 'acceptEdits', { providerLabel: 'Ollama' }))
    expect(changedFields(b, a)).toEqual(['mode'])
    expect(settingsText({ now: b, from: a, changed: ['mode'] })).toBe('Mode: Ask → Accept edits')
    expect(settingsText({ now: a, changed: changedFields(a) })).toBe('Mode: Ask · Model: qwen · Ollama')
    const t = settingsFromEvent(upd('deepseek/deepseek-pro', 'default', { thinking: 'high' }))
    expect(settingsText({ now: t, from: { ...t, thinking: undefined }, changed: ['thinking'] })).toBe('Thinking: Default → High')
  })
  it('merges a change into the previous one, keeping the earliest from', () => {
    const a = settingsFromEvent(upd('mock/scripted'))
    const b = settingsFromEvent(upd('mock/scripted', 'plan'))
    const c = settingsFromEvent(upd('mock/scripted'))
    expect(mergeChange({ now: b, from: a, changed: ['mode'] }, { now: c, from: b, changed: ['mode'] }).changed).toEqual([])
  })
})

describe('BL-104 reducer', () => {
  it('no raw conn id in the text; first notice lists everything when nothing was seeded', () => {
    const st = applyEvent(emptyState(), upd('conn:ollama-1/qwen3-coder:30b', 'default', { providerLabel: 'Ollama' }))
    expect(notices(st)[0].text).toBe('Mode: Ask · Model: qwen3-coder:30b · Ollama')
    expect(notices(st)[0].text).not.toContain('conn:')
    expect(st.settings).toMatchObject({ provider: 'conn:ollama-1', model: 'qwen3-coder:30b', providerLabel: 'Ollama' })
  })
  it('back-to-back changes fold into one row; a round trip leaves no row; a message in between keeps rows apart', () => {
    let st: ChatState = { ...emptyState(), settings: settingsFromEvent(upd('conn:o/qwen', 'default', { providerLabel: 'Ollama' })) }
    st = applyEvent(st, upd('conn:o/qwen', 'acceptEdits', { providerLabel: 'Ollama' }))
    st = applyEvent(st, upd('conn:o/gpt', 'acceptEdits', { providerLabel: 'Ollama' }))
    expect(notices(st)).toHaveLength(1)
    expect(notices(st)[0].text).toBe('Mode: Ask → Accept edits · Model: qwen · Ollama → gpt · Ollama')
    expect(notices(st)[0].settings.changed).toEqual(['mode', 'model'])
    st = applyEvent(st, upd('conn:o/qwen', 'default', { providerLabel: 'Ollama' }))
    expect(notices(st)).toHaveLength(0)
    st = applyEvent(st, upd('conn:o/qwen', 'plan', { providerLabel: 'Ollama' }))
    st = applyEvent(st, { type: 'turn.start', text: 'hi' } as any)
    st = applyEvent(st, upd('conn:o/qwen', 'default', { providerLabel: 'Ollama' }))
    expect(notices(st).map((n) => n.text)).toEqual(['Mode: Ask → Plan', 'Mode: Plan → Ask'])
  })
  it('an unchanged update (e.g. re-sent state) adds nothing', () => {
    const s0: ChatState = { ...emptyState(), settings: settingsFromEvent(upd('mock/scripted')) }
    expect(applyEvent(s0, upd('mock/scripted')).items).toHaveLength(0)
  })
})
