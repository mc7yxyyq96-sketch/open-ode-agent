import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  convertDeepSeekUsage,
  createModel,
  createSession,
  estimateDeepSeekCostUSD,
  isDeepSeekPeak,
  ScriptedMockModel,
  type AgentEvent,
} from '../src'

/** Build a DeepSeek-style SSE body (thinking mode: reasoning_content deltas, DeepSeek cache usage fields). */
function sse(chunks: object[]) {
  return chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n'
}
const base = { id: 'x', object: 'chat.completion.chunk', created: 0, model: 'deepseek-flash' }
const usage = { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050, prompt_cache_hit_tokens: 800, prompt_cache_miss_tokens: 200, completion_tokens_details: { reasoning_tokens: 20 } }
const step1 = sse([
  { ...base, choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'Need to read the file first.' } }] },
  {
    ...base,
    choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: { name: 'Read', arguments: '{"file_path":"a.txt"}' } }] } }],
  },
  { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
  { ...base, choices: [], usage },
])
const step2 = sse([
  { ...base, choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'It says hello.' } }] },
  { ...base, choices: [{ index: 0, delta: { content: 'The file says hello.' } }] },
  { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
  { ...base, choices: [], usage },
])

describe('deepseek provider path', () => {
  it('passes reasoning_content back on tool-call follow-ups and reads DeepSeek cache usage', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ds-'))
    fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\n')
    const bodies: any[] = []
    const fakeFetch = (async (_url: any, init: any) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      // emulate DeepSeek: a tool-call follow-up without the assistant's reasoning_content is a 400
      const asst = body.messages.filter((m: any) => m.role === 'assistant')
      if (asst.some((m: any) => !m.reasoning_content))
        return new Response(JSON.stringify({ error: { message: 'reasoning_content missing', type: 'invalid_request_error' } }), { status: 400 })
      return new Response(bodies.length === 1 ? step1 : step2, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }) as typeof fetch
    const { model } = createModel({ provider: 'deepseek', model: 'deepseek-flash', env: { DEEPSEEK_API_KEY: 'test' }, fetch: fakeFetch })
    const s = createSession({ model, cwd: dir, skillDirs: [] })
    const events: AgentEvent[] = []
    for await (const e of s.send('what does a.txt say?')) events.push(e)

    expect(events.find((e) => e.type === 'error')).toBeUndefined()
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
    expect(bodies).toHaveLength(2)
    expect(bodies[0].stream_options).toEqual({ include_usage: true })
    const asst = bodies[1].messages.find((m: any) => m.role === 'assistant')
    expect(asst.reasoning_content).toBe('Need to read the file first.')
    expect(asst.tool_calls[0].function.name).toBe('Read')
    expect(events.filter((e) => e.type === 'reasoning.done').map((e: any) => e.text)).toEqual(['Need to read the file first.', 'It says hello.'])
    // thinking is closed before the answer streams (clients render it above the answer)
    const types = events.map((e) => e.type)
    expect(types.lastIndexOf('reasoning.done')).toBeLessThan(types.indexOf('message.delta'))
    expect(types.indexOf('reasoning.done')).toBeLessThan(types.indexOf('tool.call'))
    const u = events.find((e) => e.type === 'usage') as any
    expect(u).toMatchObject({ inputTokens: 1000, outputTokens: 50, cacheReadTokens: 800, reasoningTokens: 20 })
  })

  it('tool schemas are plain JSON Schema objects DeepSeek accepts', async () => {
    let body: any
    const fakeFetch = (async (_u: any, init: any) => {
      body = JSON.parse(init.body)
      return new Response(sse([{ ...base, choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] }]), { status: 200 })
    }) as typeof fetch
    const { model } = createModel({ provider: 'deepseek', env: { DEEPSEEK_API_KEY: 'test' }, fetch: fakeFetch })
    const s = createSession({ model, cwd: os.tmpdir(), skillDirs: [] })
    for await (const _ of s.send('hi'));
    expect(body.tools.map((t: any) => t.function.name).sort()).toEqual(['AskUserQuestion', 'Bash', 'BashOutput', 'Edit', 'Glob', 'Grep', 'HelperStatus', 'KillBash', 'LoadCodeTools', 'MoveFile', 'Read', 'Split', 'SteerHelper', 'StopHelper', 'Task', 'TodoWrite', 'Write'])
    for (const t of body.tools) {
      expect(t.function.parameters.type).toBe('object')
      expect(t.function.parameters.$schema).toBeUndefined()
    }
  })

  it('stores mock reasoning in history', async () => {
    const model = new ScriptedMockModel([{ reasoning: 'think', toolCalls: [{ name: 'Glob', input: { pattern: '*' } }] }, { text: 'done' }])
    // a fresh dir: globbing '*' over a crowded shared os.tmpdir() can take longer than the test timeout
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ds-reason-'))
    const s = createSession({ model, cwd, skillDirs: [] })
    try {
      for await (const _ of s.send('go'));
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
    const second = model.calls[1]!.prompt.find((m) => m.role === 'assistant') as any
    expect(second.content[0]).toMatchObject({ type: 'reasoning', text: 'think' })
  })

  it('converts DeepSeek usage and estimates cost', () => {
    const u = convertDeepSeekUsage(usage)
    expect(u.inputTokens).toMatchObject({ total: 1000, cacheRead: 800, noCache: 200 })
    expect(u.outputTokens).toMatchObject({ total: 50, reasoning: 20, text: 30 })
    const offPeak = new Date('2026-10-28T15:00:00Z')
    const peak = new Date('2026-10-28T07:00:00Z')
    expect(isDeepSeekPeak(offPeak)).toBe(false)
    expect(isDeepSeekPeak(peak)).toBe(true)
    expect(isDeepSeekPeak(new Date('2026-10-31T07:00:00Z'))).toBe(false) // Saturday
    const c = estimateDeepSeekCostUSD('deepseek-chat', { inputTokens: 1000, cacheReadTokens: 800, outputTokens: 50 }, offPeak)!
    expect(c).toBeCloseTo((800 * 0.003 + 200 * 0.15 + 50 * 0.6) / 1e6, 12)
    expect(estimateDeepSeekCostUSD('deepseek-chat', { inputTokens: 1000, cacheReadTokens: 800, outputTokens: 50 }, peak)).toBeCloseTo(2 * c, 12)
    expect(estimateDeepSeekCostUSD('unknown', { inputTokens: 1, outputTokens: 1 })).toBeUndefined()
  })
})

describe('deepseek thinking option', () => {
  it.each([
    ['off', { thinking: { type: 'disabled' } }],
    ['high', { thinking: { type: 'enabled' }, reasoning_effort: 'high' }],
  ] as const)('--thinking %s sets the request body', async (level, expected) => {
    let body: any
    const fakeFetch = (async (_u: any, init: any) => {
      body = JSON.parse(init.body)
      return new Response(sse([{ ...base, choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] }]), { status: 200 })
    }) as typeof fetch
    const { model } = createModel({ provider: 'deepseek', thinking: level, env: { DEEPSEEK_API_KEY: 'test' }, fetch: fakeFetch })
    const s = createSession({ model, cwd: os.tmpdir(), skillDirs: [] })
    for await (const _ of s.send('hi'));
    expect(body).toMatchObject(expected)
  })
})
