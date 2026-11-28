import { describe, expect, it } from 'vitest'
import { ScriptedMockModel } from '../src/provider'

// BL-091b follow-up: a rebuilt session gets a fresh mock model; its tool-call ids must not repeat the old ones

const script = { turns: [[{ toolCalls: [{ name: 'Bash', input: { command: 'ls' } }] }]] }
const prompt = [{ role: 'user', content: [{ type: 'text', text: 'go' }] }] as any

async function firstId(m: ScriptedMockModel, stream: boolean): Promise<string> {
  if (!stream) return (await m.doGenerate({ prompt } as any)).content.find((c: any) => c.type === 'tool-call').toolCallId
  const r = await m.doStream({ prompt } as any)
  const reader = r.stream.getReader()
  for (;;) {
    const { value, done } = await reader.read()
    if (done) throw new Error('no tool call')
    if (value.type === 'tool-call') return value.toolCallId
  }
}

describe('mock provider tool-call ids', () => {
  it('stay unique across model instances (stream and generate)', async () => {
    const a = await firstId(new ScriptedMockModel(script as any), true)
    const b = await firstId(new ScriptedMockModel(script as any), true)
    expect(a).toMatch(/^call_\w+_1_0$/)
    expect(a).not.toBe(b)
    expect(await firstId(new ScriptedMockModel(script as any), false)).not.toBe(await firstId(new ScriptedMockModel(script as any), false))
  })
})
