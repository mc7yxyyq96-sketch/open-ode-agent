import type { SessionDetail } from '@ode/server'
import { describe, expect, it, vi } from 'vitest'
import { acknowledgeInterrupted, applyModelDetail, sessionResponses } from '../src/renderer/src/lib/session-response'
import { applyModelSwitch, applyThinkingSwitch } from '../src/renderer/src/lib/model-switch'

const detail = (id = 'a', model = 'one') => ({
  meta: { id, model: 'openai/' + model, thinking: 'low' }, mode: 'plan', vision: false,
  interrupted: { cause: 'crash', step: 1, phase: 'tools', pending: [] },
}) as SessionDetail

function setup() {
  const view = { current: 'a' }
  const generation = { current: 1 }
  const start = sessionResponses(view, generation)
  function visit(id: string) {
    view.current = id
    generation.current++
  }
  let resolve!: (value: SessionDetail) => void
  let reject!: (reason: Error) => void
  const pending = new Promise<SessionDetail>((ok, fail) => { resolve = ok; reject = fail })
  const deps = {
    sessionId: 'a', providers: [], pick: { provider: 'openai', model: 'one' }, storage: undefined,
    setPick: vi.fn(), savePick: vi.fn(), saveThinking: vi.fn(), onUpdated: vi.fn(), onError: vi.fn(),
    current: start('a', 'model'), updateSession: vi.fn(() => pending),
  }
  return { start, visit, deps, resolve, reject }
}

describe('settings and recovery actions are bound to the initiating session view', () => {
  it('drops late permission-mode replies, including an earlier visit to the same chat', async () => {
    const { start, visit, deps, resolve } = setup()
    let selected = detail()
    const current = start('a', 'mode')
    const update = deps.updateSession().then(reply => { if (current(reply)) selected = reply })
    visit('b')
    selected = detail('b')
    expect(current()).toBe(false)
    resolve(detail('a', 'two'))
    await update
    expect(selected.meta.id).toBe('b')
    visit('a')
    expect(current()).toBe(false)
    expect(start('b', 'mode')()).toBe(false)
    expect(start('a', 'mode')(detail('b'))).toBe(false)
  })
  it('drops delayed setting results across 100 alternating views, including reopens of the same folder', async () => {
    const { start, visit } = setup()
    const deliver: Array<() => Promise<void>> = []
    const applied: string[] = []
    for (let i = 0; i < 100; i++) {
      const id = ['a', 'b', 'a', 'c'][i % 4]!
      visit(id)
      const result = detail(id, String(i))
      result.meta.cwd = id === 'c' ? '/project-two' : '/project-one'
      for (const setting of ['mode', 'model'] as const) {
        const current = start(id, setting)
        deliver.push(async () => {
          const response = await Promise.resolve(result)
          if (current(response)) applied.push(setting + '-' + response.meta.model)
        })
      }
    }
    await Promise.all(deliver.reverse().map(send => send()))
    expect(applied).toEqual(['model-openai/99', 'mode-openai/99'])
  })
  it('keeps the latest request per setting without overwriting concurrent settings', () => {
    const { start, deps } = setup()
    const first = start('a', 'mode')
    const second = start('a', 'mode')
    expect(first()).toBe(false)
    expect(second()).toBe(true)
    expect(deps.current()).toBe(true)
    const active = detail()
    const next = applyModelDetail(active, { ...detail('a', 'two'), interrupted: undefined, vision: true })
    expect(next).toMatchObject({ vision: true, mode: 'plan', meta: { model: 'openai/two' }, interrupted: active.interrupted })
    expect(applyModelDetail(active, detail('b'))).toBe(active)
  })
  it('cannot save a late optimistic model or roll back a different chat’s thinking selection', async () => {
    const model = setup()
    const pick = applyModelSwitch('openai|two', model.deps)
    model.visit('b')
    model.resolve(detail('a', 'two'))
    await pick
    expect(model.deps.savePick).not.toHaveBeenCalled()
    expect(model.deps.onUpdated).not.toHaveBeenCalled()
    expect(model.deps.onError).not.toHaveBeenCalled()
    const thinking = setup()
    const change = applyThinkingSwitch('high', thinking.deps)
    thinking.visit('b')
    thinking.visit('a')
    thinking.reject(new Error('late failure'))
    await change
    expect(thinking.deps.setPick).toHaveBeenCalledTimes(1)
    expect(thinking.deps.onError).not.toHaveBeenCalled()
    await applyModelSwitch('openai|three', thinking.deps)
    expect(thinking.deps.updateSession).toHaveBeenCalledTimes(1)
  })
  it('preserves Continue on rejection and does not dismiss a newer interruption on acknowledgement', async () => {
    const active = detail()
    const { deps, resolve } = setup()
    let state: SessionDetail | undefined = active
    const update = (reduce: (prev?: SessionDetail) => SessionDetail | undefined) => { state = reduce(state) }
    await expect(acknowledgeInterrupted(active, async () => { throw new Error('offline') }, deps.current, update)).rejects.toThrow('offline')
    expect(state.interrupted).toBe(active.interrupted)
    const action = acknowledgeInterrupted(active, deps.updateSession, deps.current, update)
    expect(state.interrupted).toBe(active.interrupted)
    const next = detail()
    state = next
    resolve(active)
    await action
    expect(state.interrupted).toBe(next.interrupted)
    await acknowledgeInterrupted(next, deps.updateSession, deps.current, update)
    expect(state.interrupted).toBeUndefined()
  })
})
