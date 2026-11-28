import { describe, expect, it } from 'vitest'
import { ScriptedMockModel } from '../src/provider/mock'

// BL-357d: a mock step can hang (a provider call that never answers) until it is aborted
describe('mock hangMs', () => {
  it('waits, and an abort ends the wait at once', async () => {
    const m = new ScriptedMockModel([{ text: 'late', hangMs: 60_000 }])
    const ac = new AbortController()
    const t0 = Date.now()
    const p = m.doStream({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }], abortSignal: ac.signal } as any)
    setTimeout(() => ac.abort(), 30)
    await expect(p).rejects.toThrow(/aborted/)
    expect(Date.now() - t0).toBeLessThan(2000)
    const quick = new ScriptedMockModel([{ text: 'hi', hangMs: 20 }])
    expect((await quick.doStream({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }] } as any)).stream).toBeTruthy()
  })
})
