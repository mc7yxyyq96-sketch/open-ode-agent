import { describe, expect, it } from 'vitest'
import { applyEvent, emptyState, withStepPause } from '../src'

describe('step-limit notice', () => {
  it('a max_steps end offers Continue with the step count, and a reopened chat keeps that row', () => {
    const st = applyEvent(emptyState(), { type: 'done', reason: 'max_steps', steps: 40, seq: 1 })
    expect(st.busy).toBe(false)
    expect(st.items.at(-1)).toMatchObject({ kind: 'notice', text: 'Step limit reached (40 steps). The task is paused.', resume: { steps: 40 } })
    const bare = applyEvent(emptyState(), { type: 'done', reason: 'max_steps', seq: 1 })
    expect(bare.items.at(-1)).toMatchObject({ kind: 'notice', text: 'Stopped: step limit reached.' })
    expect(bare.items.at(-1)).not.toMatchObject({ resume: { steps: 0 } })
    expect((bare.items.at(-1) as { resume?: unknown }).resume).toBeUndefined()
    const reopened = withStepPause([{ kind: 'user' }], { steps: 40, at: 't' })
    expect(reopened.at(-1)).toMatchObject({ kind: 'notice', resume: { steps: 40 } })
    expect(withStepPause([{ kind: 'user' }], undefined)).toHaveLength(1)
  })
})
