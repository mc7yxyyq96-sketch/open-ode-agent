import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  connectionModel,
  createModel,
  createSession,
  effectiveThinking,
  isGemini3,
  modelThinkingOverrides,
  thinkingBodyFields,
  thinkingLevels,
  vendorOf,
  vendorThinkingLevels,
  withCacheBreakpoints,
  type AgentEvent,
  type ResolvedConnection,
} from '../src'

/**
 * BL-052b recorded-fixture tests: Anthropic prompt caching (breakpoints + cache usage read back),
 * per-model thinking limits (GLM-5, Kimi code/thinking, Gemini 2.5 Pro / Gemini 3, Claude 3.x) and
 * OpenRouter's unified reasoning field. No live keys.
 */

const conn = (preset: string, protocol: ResolvedConnection['protocol'], baseURL: string, models = ['m']): ResolvedConnection => ({
  id: preset,
  name: preset,
  preset,
  protocol,
  baseURL,
  enabled: true,
  models,
  keySource: 'stored',
  key: 'test-not-real',
})
function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-vendor-b-'))
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\n')
  return dir
}
async function run(model: any, dir: string, text = 'what does a.txt say?') {
  const s = createSession({ model, cwd: dir, skillDirs: [] })
  const events: AgentEvent[] = []
  for await (const e of s.send(text)) events.push(e)
  return { s, events }
}
const ok = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })

// ---------- Anthropic prompt caching ----------
const ev = (events: [string, object][]) => events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify({ type: e, ...d })}\n\n`).join('')
const msgStart = (id: string, usage: object): [string, object] => ['message_start', { message: { id, type: 'message', role: 'assistant', model: 'claude-sonnet-4-5', content: [], stop_reason: null, usage } }]
const antStep1 = ev([
  msgStart('msg_1', { input_tokens: 40, output_tokens: 1, cache_creation_input_tokens: 1500, cache_read_input_tokens: 0 }),
  ['content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} } }],
  ['content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"file_path":"a.txt"}' } }],
  ['content_block_stop', { index: 0 }],
  ['message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 20 } }],
  ['message_stop', {}],
])
const antStep2 = ev([
  msgStart('msg_2', { input_tokens: 30, output_tokens: 1, cache_creation_input_tokens: 60, cache_read_input_tokens: 1500 }),
  ['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }],
  ['content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'The file says hello.' } }],
  ['content_block_stop', { index: 0 }],
  ['message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 8 } }],
  ['message_stop', {}],
])
const marked = (b: any) => b?.cache_control?.type === 'ephemeral'
function breakpoints(body: any) {
  const sys = Array.isArray(body.system) ? body.system.filter(marked).length : 0
  const msgs = body.messages.map((m: any) => (Array.isArray(m.content) ? m.content.some(marked) : false))
  return { sys, msgs, total: sys + msgs.filter(Boolean).length }
}
function antFetch() {
  const bodies: any[] = []
  const fetch = (async (_url: any, init: any) => {
    const body = JSON.parse(init.body)
    bodies.push(body)
    // the API allows at most 4 cache breakpoints per request
    if (breakpoints(body).total > 4) return new Response('{"type":"error","error":{"type":"invalid_request_error","message":"too many cache_control"}}', { status: 400 })
    return ok(bodies.length % 2 === 1 ? antStep1 : antStep2)
  }) as typeof globalThis.fetch
  return { bodies, fetch }
}

describe('BL-052b Anthropic prompt caching', () => {
  it('marks the system prompt and the last two messages, and reads cache read/write tokens back', async () => {
    const { bodies, fetch } = antFetch()
    const model = connectionModel(conn('anthropic', 'anthropic', 'https://anthropic.example/v1'), 'claude-sonnet-4-5', { fetch, thinking: 'off' })
    const { events } = await run(model, tmp())
    expect(events.find((e) => e.type === 'error')).toBeUndefined()
    expect(bodies).toHaveLength(2)
    // step 1: system + the only user message
    expect(breakpoints(bodies[0])).toEqual({ sys: 1, msgs: [true], total: 2 })
    expect(bodies[0].system.at(-1).cache_control).toEqual({ type: 'ephemeral' })
    // step 2: the cached prefix moves forward to the tool call + tool result
    expect(breakpoints(bodies[1])).toEqual({ sys: 1, msgs: [false, true, true], total: 3 })
    const usage = events.filter((e) => e.type === 'usage') as any[]
    expect(usage).toHaveLength(2)
    expect(usage[0]).toMatchObject({ cacheWriteTokens: 1500 })
    expect(usage[0].cacheReadTokens ?? 0).toBe(0)
    expect(usage[1]).toMatchObject({ cacheReadTokens: 1500, cacheWriteTokens: 60 })
  })

  it('caches on the built-in Anthropic provider too, and never on OpenAI-compatible vendors', async () => {
    const { bodies, fetch } = antFetch()
    const a = createModel({ provider: 'anthropic', model: 'claude-sonnet-4-5', env: { ANTHROPIC_API_KEY: 'test' }, fetch })
    await run(a.model, tmp(), 'hi')
    expect(breakpoints(bodies[0]).total).toBe(2)
    const chat: any[] = []
    const f2 = (async (_u: any, init: any) => {
      chat.push(init.body)
      return new Response('{"error":{"message":"stop"}}', { status: 400 })
    }) as typeof globalThis.fetch
    await run(connectionModel(conn('qwen', 'openai-chat', 'https://vendor.example/v1'), 'm', { fetch: f2 }), tmp(), 'hi')
    expect(chat[0]).not.toContain('cache_control')
  })

  it('withCacheBreakpoints keeps existing marks and caps at three', () => {
    const own = { anthropic: { cacheControl: { type: 'ephemeral', ttl: '1h' } } }
    const p = withCacheBreakpoints([
      { role: 'system', content: 'a' },
      { role: 'user', content: [] },
      { role: 'assistant', content: [] },
      { role: 'system', content: 'b' },
      { role: 'user', content: [], providerOptions: own },
    ] as any[])
    const marks = p.map((m: any) => m.providerOptions?.anthropic?.cacheControl ?? null)
    expect(marks).toEqual([null, null, { type: 'ephemeral' }, { type: 'ephemeral' }, own.anthropic.cacheControl])
    expect(withCacheBreakpoints([])).toEqual([])
  })
})

// ---------- per-model thinking limits ----------
describe('BL-052b per-model thinking levels', () => {
  it('knows which models can turn thinking off or take which levels', () => {
    expect(vendorThinkingLevels('glm', 'glm-4.6')).toEqual(['off', 'high'])
    expect(vendorThinkingLevels('glm', 'glm-5.1')).toEqual(['high'])
    expect(vendorThinkingLevels('kimi', 'kimi-k2.7-code')).toEqual(['high'])
    expect(vendorThinkingLevels('kimi', 'kimi-k2-thinking-turbo')).toEqual(['high'])
    expect(vendorThinkingLevels('kimi', 'kimi-k2.5')).toEqual(['off', 'high'])
    expect(vendorThinkingLevels('gemini', 'gemini-2.5-flash')).toEqual(['off', 'low', 'high', 'max'])
    expect(vendorThinkingLevels('gemini', 'gemini-2.5-pro')).toEqual(['low', 'high', 'max'])
    expect(vendorThinkingLevels('gemini', 'gemini-3-pro-preview')).toEqual(['low', 'high'])
    expect(vendorThinkingLevels('gemini', 'models/gemini-flash-latest')).toEqual(['low', 'high'])
    expect(vendorThinkingLevels('anthropic', 'claude-3-5-haiku-latest')).toEqual([])
    expect(vendorThinkingLevels('anthropic', 'claude-3-7-sonnet-latest')).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(vendorThinkingLevels('anthropic', 'claude-sonnet-4-5')).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(vendorThinkingLevels('anthropic', 'claude-sonnet-5-5')).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(vendorThinkingLevels('anthropic', 'claude-fable-5-2')).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(vendorThinkingLevels('openai', 'gpt-6-astra')).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(vendorThinkingLevels('openai', 'gpt-6.1-sol')).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(vendorThinkingLevels('openai', 'gpt-6-sol')).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(vendorThinkingLevels('openai', 'gpt-6-luna')).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(vendorThinkingLevels('openai', 'gpt-6.1-terra')).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(vendorThinkingLevels('openai', 'gpt-5.6-sol')).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(vendorThinkingLevels('openai', 'gpt-5')).toEqual(['off', 'low', 'medium', 'high'])
    expect(vendorThinkingLevels('openai', 'gpt-4o')).toEqual([])
    expect(vendorThinkingLevels('openrouter', 'z-ai/glm-5')).toEqual(['high'])
    expect(vendorThinkingLevels('openrouter', 'google/gemini-3-pro-preview')).toEqual(['low', 'high'])
    expect(vendorThinkingLevels('openrouter', 'openai/gpt-6-astra')).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(vendorThinkingLevels('openrouter', 'anthropic/claude-sonnet-5.5')).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(vendorThinkingLevels('openrouter', 'meta-llama/llama-4')).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(isGemini3('gemini-2.5-pro')).toBe(false)
    expect(isGemini3('gemini-3.1-flash')).toBe(true)
  })

  it('moves an unsupported level to the nearest one; off on an always-thinking model sends nothing', () => {
    expect(effectiveThinking('gemini', 'gemini-3-pro', 'max')).toBe('high')
    expect(effectiveThinking('gemini', 'gemini-3-pro', 'off')).toBeUndefined()
    expect(effectiveThinking('glm', 'glm-5', 'low')).toBe('high')
    expect(effectiveThinking('glm', 'glm-4.6', 'low')).toBe('high')
    expect(effectiveThinking('anthropic', 'claude-3-5-sonnet', 'high')).toBeUndefined()
    expect(effectiveThinking('qwen', 'qwen3-max', 'low')).toBe('low')
    expect(effectiveThinking('qwen', 'x', undefined)).toBeUndefined()
    expect(thinkingBodyFields('glm', 'off', 'glm-5.1')).toBeUndefined()
    expect(thinkingBodyFields('glm', 'off', 'glm-4.6')).toEqual({ thinking: { type: 'disabled' } })
    expect(thinkingBodyFields('kimi', 'off', 'kimi-k2.7-code')).toBeUndefined()
  })

  it('lists only the models that differ from the provider', () => {
    expect(modelThinkingOverrides('conn:g', ['glm-4.6', 'glm-5.1'], { preset: 'glm', protocol: 'openai-chat' })).toEqual({ 'glm-5.1': ['high'] })
    expect(modelThinkingOverrides('anthropic', ['claude-sonnet-4-5', 'claude-sonnet-5-5', 'claude-3-5-haiku-latest'])).toEqual({
      'claude-sonnet-5-5': ['low', 'medium', 'high', 'xhigh', 'max'],
      'claude-3-5-haiku-latest': [],
    })
    expect(modelThinkingOverrides('openai', ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-luna'])).toEqual({
      'gpt-6.1-sol': ['low', 'medium', 'high', 'xhigh', 'max'],
      'gpt-6-astra': ['low', 'medium', 'high', 'xhigh', 'max'],
    })
    expect(modelThinkingOverrides('deepseek', ['deepseek-chat'])).toEqual({})
    expect(thinkingLevels('conn:g', { preset: 'gemini', protocol: 'gemini' }, 'gemini-3-pro')).toEqual(['low', 'high'])
  })

  it('GLM-5 @ off sends no thinking field on the wire (the API would reject disabled)', async () => {
    const bodies: any[] = []
    const fetch = (async (_u: any, init: any) => {
      bodies.push(JSON.parse(init.body))
      return new Response('{"error":{"message":"stop"}}', { status: 400 })
    }) as typeof globalThis.fetch
    const c = conn('glm', 'openai-chat', 'https://vendor.example/v1', ['glm-5.1'])
    await run(connectionModel(c, 'glm-5.1', { fetch, thinking: 'off' }), tmp(), 'hi')
    await run(connectionModel(c, 'glm-5.1', { fetch, thinking: 'high' }), tmp(), 'hi')
    expect(bodies[0].thinking).toBeUndefined()
    expect(bodies.at(-1).thinking).toEqual({ type: 'enabled' })
  })
})

// ---------- Gemini per-model ----------
const gemDone = `data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'hi' }] }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1, totalTokenCount: 6 } })}\r\n\r\n`
async function gemBody(model: string, thinking: any) {
  const bodies: any[] = []
  const fetch = (async (_u: any, init: any) => {
    bodies.push(JSON.parse(init.body))
    return ok(gemDone)
  }) as typeof globalThis.fetch
  const { events } = await run(connectionModel(conn('gemini', 'gemini', 'https://generativelanguage.example/v1beta'), model, { fetch, thinking }), tmp(), 'hi')
  expect(events.find((e) => e.type === 'error')).toBeUndefined()
  return bodies[0].generationConfig?.thinkingConfig
}

describe('BL-052b Gemini per-model thinking', () => {
  it('Gemini 3 takes thinkingLevel (max → high), no budget; off leaves the API default', async () => {
    expect(await gemBody('gemini-3-pro-preview', 'max')).toEqual({ thinkingLevel: 'high', includeThoughts: true })
    expect(await gemBody('gemini-3-pro-preview', 'low')).toEqual({ thinkingLevel: 'low', includeThoughts: true })
    expect(await gemBody('gemini-3-pro-preview', 'off')).toBeUndefined()
  })

  it('Gemini 2.5 Pro never gets a zero budget (it has a 128-token minimum)', async () => {
    const off = await gemBody('gemini-2.5-pro', 'off')
    expect(off?.thinkingBudget).not.toBe(0)
    const low = await gemBody('gemini-2.5-pro', 'low')
    expect(low.includeThoughts).toBe(true)
    expect(low.thinkingBudget).toBeGreaterThanOrEqual(128)
  })
})

// ---------- OpenRouter ----------
const sse = (chunks: object[]) => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n'
const base = { id: 'x', object: 'chat.completion.chunk', created: 0, model: 'm' }
const usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 }
// OpenRouter streams reasoning in `reasoning` (not reasoning_content)
const orStep1 = sse([
  { ...base, choices: [{ index: 0, delta: { role: 'assistant', reasoning: 'Read it first.' } }] },
  { ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: { name: 'Read', arguments: '{"file_path":"a.txt"}' } }] } }] },
  { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
  { ...base, choices: [], usage },
])
const orStep2 = sse([
  { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: 'The file says hello.' } }] },
  { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
  { ...base, choices: [], usage },
])

describe('BL-052b OpenRouter', () => {
  it('is its own vendor with all six levels', () => {
    expect(vendorOf({ preset: 'openrouter', protocol: 'openai-chat' })).toBe('openrouter')
    expect(thinkingLevels('conn:o', { preset: 'openrouter', protocol: 'openai-chat' })).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(thinkingBodyFields('openrouter', 'off', 'openai/gpt-5')).toEqual({ reasoning: { effort: 'none' } })
    expect(thinkingBodyFields('openrouter', 'xhigh', 'openai/gpt-6-astra')).toEqual({ reasoning: { effort: 'xhigh' } })
    expect(thinkingBodyFields('openrouter', 'max', 'google/gemini-3-pro-preview')).toEqual({ reasoning: { effort: 'high' } })
    expect(thinkingBodyFields('openrouter', 'off', 'z-ai/glm-5')).toBeUndefined()
    expect(thinkingBodyFields('openrouter', undefined, 'x/y')).toBeUndefined()
  })

  it('sends reasoning.effort, streams the `reasoning` field and passes it back on the tool follow-up', async () => {
    const bodies: any[] = []
    const fetch = (async (_u: any, init: any) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      return ok(bodies.length === 1 ? orStep1 : orStep2)
    }) as typeof globalThis.fetch
    const model = connectionModel(conn('openrouter', 'openai-chat', 'https://openrouter.example/api/v1'), 'anthropic/claude-sonnet-4.5', { fetch, thinking: 'low' })
    const { events } = await run(model, tmp())
    expect(events.find((e) => e.type === 'error')).toBeUndefined()
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
    expect(bodies).toHaveLength(2)
    for (const b of bodies) expect(b.reasoning).toEqual({ effort: 'low' })
    expect(bodies[0].thinking).toBeUndefined()
    expect(events.filter((e) => e.type === 'reasoning.delta').map((e: any) => e.text ?? e.delta).join('')).toContain('Read it first.')
    const asst = bodies[1].messages.find((m: any) => m.role === 'assistant')
    expect(asst.reasoning_content ?? asst.reasoning).toBe('Read it first.')
  })
})
