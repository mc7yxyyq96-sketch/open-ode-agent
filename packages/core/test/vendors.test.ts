import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  connectionModel,
  createSession,
  thinkingBodyFields,
  thinkingLevels,
  thinkingProviderOptions,
  vendorOf,
  type AgentEvent,
  type ResolvedConnection,
  type ThinkingLevel,
} from '../src'

/**
 * BL-052 recorded-fixture tests: each vendor's thinking controls and the way it needs thinking/signatures
 * passed back on tool-call follow-ups. No live keys — fake fetch replays recorded-shape responses.
 */

const conn = (preset: string, protocol: ResolvedConnection['protocol'], baseURL: string): ResolvedConnection => ({
  id: preset,
  name: preset,
  preset,
  protocol,
  baseURL,
  enabled: true,
  models: ['m'],
  keySource: 'stored',
  key: 'test-not-real',
})

function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-vendor-'))
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\n')
  return dir
}
async function run(model: any, dir: string, text = 'what does a.txt say?') {
  const s = createSession({ model, cwd: dir, skillDirs: [] })
  const events: AgentEvent[] = []
  for await (const e of s.send(text)) events.push(e)
  return { s, events }
}
const ok = (body: string, type = 'text/event-stream') => new Response(body, { status: 200, headers: { 'content-type': type } })

// ---------- OpenAI-compatible vendors (Qwen, GLM, Kimi) ----------
const sse = (chunks: object[]) => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n'
const base = { id: 'x', object: 'chat.completion.chunk', created: 0, model: 'm' }
const usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 }
const chatStep1 = sse([
  { ...base, choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'Read it first.' } }] },
  { ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: { name: 'Read', arguments: '{"file_path":"a.txt"}' } }] } }] },
  { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
  { ...base, choices: [], usage },
])
const chatStep2 = sse([
  { ...base, choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'It says hello.' } }] },
  { ...base, choices: [{ index: 0, delta: { content: 'The file says hello.' } }] },
  { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
  { ...base, choices: [], usage },
])

function chatFetch() {
  const bodies: any[] = []
  const fetch = (async (_url: any, init: any) => {
    const body = JSON.parse(init.body)
    bodies.push(body)
    // like Kimi/DeepSeek in thinking mode: a tool-call follow-up without the assistant's reasoning_content is rejected
    if (body.messages.some((m: any) => m.role === 'assistant' && m.tool_calls && !m.reasoning_content))
      return new Response('{"error":{"message":"reasoning_content is missing"}}', { status: 400 })
    return ok(bodies.length % 2 === 1 ? chatStep1 : chatStep2)
  }) as typeof globalThis.fetch
  return { bodies, fetch }
}

describe('BL-052 OpenAI-compatible vendor thinking', () => {
  const cases: [string, ThinkingLevel, Record<string, unknown>][] = [
    ['qwen', 'off', { enable_thinking: false }],
    ['qwen', 'low', { enable_thinking: true, thinking_budget: 2048 }],
    ['qwen', 'high', { enable_thinking: true, thinking_budget: 8192 }],
    ['glm', 'off', { thinking: { type: 'disabled' } }],
    ['glm', 'high', { thinking: { type: 'enabled' } }],
    ['kimi', 'off', { thinking: { type: 'disabled' } }],
    ['kimi', 'high', { thinking: { type: 'enabled' } }],
  ]
  for (const [preset, level, fields] of cases) {
    it(`${preset} @ ${level}: sends ${JSON.stringify(fields)} and passes reasoning_content back on the tool follow-up`, async () => {
      const { bodies, fetch } = chatFetch()
      const model = connectionModel(conn(preset, 'openai-chat', 'https://vendor.example/v1'), 'm', { fetch, thinking: level })
      const { events } = await run(model, tmp())
      expect(events.find((e) => e.type === 'error')).toBeUndefined()
      expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
      expect(bodies).toHaveLength(2)
      for (const b of bodies) expect(b).toMatchObject(fields)
      const asst = bodies[1].messages.find((m: any) => m.role === 'assistant')
      expect(asst.reasoning_content).toBe('Read it first.')
      expect(asst.tool_calls[0].id).toBe('call_0')
    })
  }

  it('qwen @ xhigh sets 16384 budget, @ max leaves the budget to the model; no level means no vendor fields at all', async () => {
    expect(thinkingBodyFields('qwen', 'xhigh')).toEqual({ enable_thinking: true, thinking_budget: 16384 })
    expect(thinkingBodyFields('qwen', 'max')).toEqual({ enable_thinking: true })
    const { bodies, fetch } = chatFetch()
    await run(connectionModel(conn('glm', 'openai-chat', 'https://vendor.example/v1'), 'm', { fetch }), tmp())
    expect(bodies[0].thinking).toBeUndefined()
    expect(bodies[0].enable_thinking).toBeUndefined()
  })

  it('generic connections (custom, local) get no vendor fields on unknown models and infer vendor on known model IDs', async () => {
    const { bodies, fetch } = chatFetch()
    await run(connectionModel(conn('custom', 'openai-chat', 'http://127.0.0.1:9/v1'), 'm', { fetch, thinking: 'high' }), tmp())
    expect(Object.keys(bodies[0]).filter((k) => /thinking|reasoning/.test(k))).toEqual([])
    expect(thinkingLevels('conn:x', { preset: 'custom', protocol: 'openai-chat' })).toEqual([])
    expect(thinkingLevels('conn:x', { preset: 'custom', protocol: 'openai-chat', baseURL: 'https://relay.example/v1' }, 'gpt-6-astra')).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(thinkingLevels('conn:x', { preset: 'custom', protocol: 'openai-chat', baseURL: 'https://relay.example/v1' }, 'claude-sonnet-5-5')).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(thinkingLevels('conn:x', { preset: 'custom', protocol: 'openai-chat', baseURL: 'https://relay.example/v1' }, 'deepseek-v4-pro')).toEqual(['off', 'low', 'high', 'max'])
    expect(thinkingLevels('conn:x', { preset: 'qwen', protocol: 'openai-chat' })).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(thinkingLevels('conn:x', { preset: 'kimi', protocol: 'openai-chat' })).toEqual(['off', 'high'])
    expect(thinkingLevels('conn:x', { preset: 'custom', protocol: 'anthropic' })).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(thinkingLevels('conn:x')).toEqual([])
    expect(vendorOf({ preset: 'qwen', protocol: 'gemini' })).toBe('gemini')
  })
})

// ---------- Gemini (native) ----------
const gemSSE = (chunks: object[]) => chunks.map((c) => `data: ${JSON.stringify(c)}\r\n\r\n`).join('')
const gemUsage = { promptTokenCount: 100, candidatesTokenCount: 10, totalTokenCount: 110, thoughtsTokenCount: 5 }
const gemStep1 = gemSSE([
  { candidates: [{ content: { role: 'model', parts: [{ text: 'Read it first.', thought: true }] }, index: 0 }] },
  {
    candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'Read', args: { file_path: 'a.txt' } }, thoughtSignature: 'SIG-CALL-1' }] }, finishReason: 'STOP', index: 0 }],
    usageMetadata: gemUsage,
  },
])
const gemStep2 = gemSSE([
  { candidates: [{ content: { role: 'model', parts: [{ text: 'The file says hello.', thoughtSignature: 'SIG-TEXT-2' }] }, finishReason: 'STOP', index: 0 }], usageMetadata: gemUsage },
])

describe('BL-052 Gemini', () => {
  it('turns thoughts on, keeps the tool-call thoughtSignature and sends it back on the functionCall part', async () => {
    const bodies: any[] = []
    const urls: string[] = []
    const fetch = (async (url: any, init: any) => {
      urls.push(String(url))
      const body = JSON.parse(init.body)
      bodies.push(body)
      // Gemini 3: a functionCall in history without its thoughtSignature is a 400
      const calls = body.contents.flatMap((c: any) => c.parts).filter((p: any) => p.functionCall)
      if (calls.some((p: any) => !p.thoughtSignature)) return new Response('{"error":{"code":400,"message":"missing thought_signature"}}', { status: 400 })
      return ok(bodies.length === 1 ? gemStep1 : gemStep2)
    }) as typeof globalThis.fetch
    const model = connectionModel(conn('gemini', 'gemini', 'https://generativelanguage.example/v1beta'), 'gemini-2.5-flash', { fetch, thinking: 'low' })
    const { s, events } = await run(model, tmp())
    expect(events.find((e) => e.type === 'error')).toBeUndefined()
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
    expect(urls[0]).toContain(':streamGenerateContent')
    expect(bodies).toHaveLength(2)
    expect(bodies[0].generationConfig.thinkingConfig).toMatchObject({ includeThoughts: true })
    expect(bodies[0].generationConfig.thinkingConfig.thinkingBudget).toBeGreaterThan(0)
    const call = bodies[1].contents.flatMap((c: any) => c.parts).find((p: any) => p.functionCall)
    expect(call).toMatchObject({ functionCall: { name: 'Read' }, thoughtSignature: 'SIG-CALL-1' })
    expect(events.some((e) => e.type === 'reasoning.delta')).toBe(true)
    // the final text's signature is kept in history for the next turn too
    const last: any = s.messages().at(-1)
    expect(last.role).toBe('assistant')
    expect(last.content.find((p: any) => p.type === 'text').providerOptions).toEqual({ google: { thoughtSignature: 'SIG-TEXT-2' } })
  })

  it('off sends a zero thinking budget and no includeThoughts', async () => {
    const bodies: any[] = []
    const fetch = (async (_url: any, init: any) => {
      bodies.push(JSON.parse(init.body))
      return ok(gemStep2)
    }) as typeof globalThis.fetch
    await run(connectionModel(conn('gemini', 'gemini', 'https://generativelanguage.example/v1beta'), 'gemini-2.5-flash', { fetch, thinking: 'off' }), tmp(), 'hi')
    const tc = bodies[0].generationConfig?.thinkingConfig ?? {}
    expect(tc.includeThoughts).not.toBe(true)
    expect(tc.thinkingBudget ?? 0).toBe(0)
  })
})

// ---------- Anthropic (native) ----------
const ev = (events: [string, object][]) => events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify({ type: e, ...d })}\n\n`).join('')
const msgStart = (id: string): [string, object] => ['message_start', { message: { id, type: 'message', role: 'assistant', model: 'claude-sonnet-4-5', content: [], stop_reason: null, usage: { input_tokens: 100, output_tokens: 1 } } }]
const antStep1 = ev([
  msgStart('msg_1'),
  ['content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }],
  ['content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'Read it first.' } }],
  ['content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'SIG-THINK-1' } }],
  ['content_block_stop', { index: 0 }],
  ['content_block_start', { index: 1, content_block: { type: 'redacted_thinking', data: 'REDACTED-BLOB' } }],
  ['content_block_stop', { index: 1 }],
  ['content_block_start', { index: 2, content_block: { type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} } }],
  ['content_block_delta', { index: 2, delta: { type: 'input_json_delta', partial_json: '{"file_path":"a.txt"}' } }],
  ['content_block_stop', { index: 2 }],
  ['message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 20 } }],
  ['message_stop', {}],
])
const antStep2 = ev([
  msgStart('msg_2'),
  ['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }],
  ['content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'The file says hello.' } }],
  ['content_block_stop', { index: 0 }],
  ['message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 8 } }],
  ['message_stop', {}],
])

describe('BL-052 Anthropic', () => {
  it('sets a thinking budget and sends signed + redacted thinking back before the tool_use', async () => {
    const bodies: any[] = []
    const fetch = (async (_url: any, init: any) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      // Anthropic: with thinking on, the assistant tool_use turn must start with its signed thinking blocks
      const asst = body.messages.filter((m: any) => m.role === 'assistant')
      for (const m of asst) {
        const first = Array.isArray(m.content) ? m.content[0] : undefined
        if (m.content.some?.((b: any) => b.type === 'tool_use') && !(first?.type === 'thinking' && first.signature))
          return new Response('{"type":"error","error":{"type":"invalid_request_error","message":"Expected thinking block"}}', { status: 400 })
      }
      return ok(bodies.length === 1 ? antStep1 : antStep2)
    }) as typeof globalThis.fetch
    const model = connectionModel(conn('anthropic', 'anthropic', 'https://anthropic.example/v1'), 'claude-sonnet-4-5', { fetch, thinking: 'high' })
    const { events } = await run(model, tmp())
    expect(events.find((e) => e.type === 'error')).toBeUndefined()
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
    expect(bodies).toHaveLength(2)
    expect(bodies[0].thinking).toMatchObject({ type: 'enabled' })
    expect(bodies[0].thinking.budget_tokens).toBeGreaterThan(0)
    const asst = bodies[1].messages.find((m: any) => m.role === 'assistant')
    expect(asst.content[0]).toEqual({ type: 'thinking', thinking: 'Read it first.', signature: 'SIG-THINK-1' })
    expect(asst.content[1]).toEqual({ type: 'redacted_thinking', data: 'REDACTED-BLOB' })
    expect(asst.content[2]).toMatchObject({ type: 'tool_use', id: 'toolu_1', name: 'Read' })
  })

  it('off does not ask for thinking', async () => {
    const bodies: any[] = []
    const fetch = (async (_url: any, init: any) => {
      bodies.push(JSON.parse(init.body))
      return ok(antStep2)
    }) as typeof globalThis.fetch
    await run(connectionModel(conn('anthropic', 'anthropic', 'https://anthropic.example/v1'), 'claude-sonnet-4-5', { fetch, thinking: 'off' }), tmp(), 'hi')
    expect(bodies[0].thinking?.type ?? 'disabled').toBe('disabled')
  })
})

describe('BL-052 built-in native providers', () => {
  it('built-in Anthropic and OpenAI send xhigh and max natively on GPT-6 / GPT-5.6 / Claude 5.x', async () => {
    const { createModel } = await import('../src')
    const bodies: any[] = []
    const fetch = (async (_url: any, init: any) => {
      bodies.push(JSON.parse(init.body))
      return new Response('{"error":{"message":"stop here"}}', { status: 400 })
    }) as typeof globalThis.fetch
    const a = createModel({ provider: 'anthropic', model: 'claude-haiku-4-5', env: { ANTHROPIC_API_KEY: 'test' }, fetch, thinking: 'low' })
    const a5 = createModel({ provider: 'anthropic', model: 'claude-fable-5-2', env: { ANTHROPIC_API_KEY: 'test' }, fetch, thinking: 'xhigh' })
    const oxh = createModel({ provider: 'openai', model: 'gpt-6-astra', env: { OPENAI_API_KEY: 'test' }, fetch, thinking: 'xhigh' })
    const omax = createModel({ provider: 'openai', model: 'gpt-6-astra', env: { OPENAI_API_KEY: 'test' }, fetch, thinking: 'max' })
    const o5 = createModel({ provider: 'openai', model: 'gpt-5', baseURL: 'https://relay.example/v1', env: { OPENAI_API_KEY: 'test' }, fetch, thinking: 'max' })
    for (const m of [a, a5, oxh, omax, o5]) await run(m.model, tmp(), 'hi')
    expect(bodies[0].thinking).toMatchObject({ type: 'enabled' })
    expect(bodies[1].thinking).toMatchObject({ type: 'adaptive' })
    expect(bodies[1].output_config).toMatchObject({ effort: 'xhigh' })
    expect(bodies[2].reasoning).toEqual({ effort: 'xhigh', summary: 'auto' })
    expect(bodies[3].reasoning).toEqual({ effort: 'max', summary: 'auto' })
    expect(bodies[4].reasoning).toEqual({ effort: 'high', summary: 'auto' })
    expect(thinkingLevels('anthropic')).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(thinkingLevels('openai')).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(thinkingLevels('deepseek')).toEqual(['off', 'low', 'high', 'max'])
  })

  it('requests reasoningSummary: auto on OpenAI Responses reasoning models when active, omits on off/non-reasoning without warnings, and streams live reasoning.delta', async () => {
    const { createModel } = await import('../src')

    // 1. Unit matrix for thinkingProviderOptions('openai', level, model)
    for (const model of ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-5', 'gpt-5.6-sol', 'o3', 'o4-mini', 'o1']) {
      expect(thinkingProviderOptions('openai', 'xhigh', model)).toEqual({ openai: { store: false, reasoningSummary: 'auto' } })
      expect(thinkingProviderOptions('openai', 'low', model)).toEqual({ openai: { store: false, reasoningSummary: 'auto' } })
      expect(thinkingProviderOptions('openai', undefined, model)).toEqual({ openai: { store: false, reasoningSummary: 'auto' } })
      expect(thinkingProviderOptions('openai', 'off', model)).toEqual({ openai: { store: false } })
    }
    for (const nonReasoning of ['gpt-4o', 'gpt-4.1', 'gpt-4-turbo', 'gpt-3.5-turbo', 'gpt-5-chat-latest', 'gpt-x', undefined]) {
      expect(thinkingProviderOptions('openai', 'high', nonReasoning)).toEqual({ openai: { store: false } })
      expect(thinkingProviderOptions('openai', undefined, nonReasoning)).toEqual({ openai: { store: false } })
    }

    // 2. Non-reasoning GPT-4o / GPT-4.1 on OpenAI Responses emit zero unsupported reasoningSummary warnings
    const nonReasoningBodies: any[] = []
    const respDoneSSE =
      `event: response.created\ndata: ${JSON.stringify({ type: 'response.created', response: { id: 'resp_nr', created_at: 0, model: 'gpt-4o' } })}\n\n` +
      `event: response.output_item.added\ndata: ${JSON.stringify({ type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'msg_nr', role: 'assistant', content: [] } })}\n\n` +
      `event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', item_id: 'msg_nr', output_index: 0, content_index: 0, delta: 'hello' })}\n\n` +
      `event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { id: 'resp_nr', usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } } })}\n\n`
    const nrFetch = (async (_u: any, init: any) => {
      nonReasoningBodies.push(JSON.parse(init.body))
      return ok(respDoneSSE)
    }) as typeof globalThis.fetch
    for (const nonReasoningModel of ['gpt-4o', 'gpt-4.1']) {
      const m = createModel({ provider: 'openai', model: nonReasoningModel, baseURL: 'https://relay.example/v1', env: { OPENAI_API_KEY: 'test' }, fetch: nrFetch, thinking: 'high' })
      const streamRes = await (m.model as any).doStream({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      })
      const reader = streamRes.stream.getReader()
      const first = await reader.read()
      await reader.cancel()
      const warnings = first.value?.type === 'stream-start' ? first.value.warnings : (streamRes.warnings ?? [])
      expect(warnings.filter((w: any) => w.feature === 'reasoningSummary')).toEqual([])
    }
    expect(nonReasoningBodies[0].reasoning).toBeUndefined()
    expect(nonReasoningBodies[1].reasoning).toBeUndefined()

    // 3. OpenAI Responses streams live reasoning_summary_text.delta -> reasoning.delta during xhigh thinking
    const summarySSE =
      `event: response.created\ndata: ${JSON.stringify({ type: 'response.created', response: { id: 'resp_1', created_at: 0, model: 'gpt-6.1-sol' } })}\n\n` +
      `event: response.output_item.added\ndata: ${JSON.stringify({ type: 'response.output_item.added', output_index: 0, item: { type: 'reasoning', id: 'rs_1', summary: [] } })}\n\n` +
      `event: response.reasoning_summary_part.added\ndata: ${JSON.stringify({ type: 'response.reasoning_summary_part.added', item_id: 'rs_1', output_index: 0, summary_index: 0, part: { type: 'summary_text', text: '' } })}\n\n` +
      `event: response.reasoning_summary_text.delta\ndata: ${JSON.stringify({ type: 'response.reasoning_summary_text.delta', item_id: 'rs_1', output_index: 0, summary_index: 0, delta: 'Inspecting workspace ' })}\n\n` +
      `event: response.reasoning_summary_text.delta\ndata: ${JSON.stringify({ type: 'response.reasoning_summary_text.delta', item_id: 'rs_1', output_index: 0, summary_index: 0, delta: 'before answering.' })}\n\n` +
      `event: response.reasoning_summary_part.done\ndata: ${JSON.stringify({ type: 'response.reasoning_summary_part.done', item_id: 'rs_1', output_index: 0, summary_index: 0, part: { type: 'summary_text', text: 'Inspecting workspace before answering.' } })}\n\n` +
      `event: response.output_item.done\ndata: ${JSON.stringify({ type: 'response.output_item.done', output_index: 0, item: { type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: 'Inspecting workspace before answering.' }] } })}\n\n` +
      `event: response.output_item.added\ndata: ${JSON.stringify({ type: 'response.output_item.added', output_index: 1, item: { type: 'message', id: 'msg_1', role: 'assistant', content: [] } })}\n\n` +
      `event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', item_id: 'msg_1', output_index: 1, content_index: 0, delta: 'All clear.' })}\n\n` +
      `event: response.output_item.done\ndata: ${JSON.stringify({ type: 'response.output_item.done', output_index: 1, item: { type: 'message', id: 'msg_1', role: 'assistant', content: [{ type: 'output_text', text: 'All clear.' }] } })}\n\n` +
      `event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { id: 'resp_1', usage: { input_tokens: 25, output_tokens: 12, output_tokens_details: { reasoning_tokens: 8 }, total_tokens: 37 } } })}\n\n`

    const streamBodies: any[] = []
    const streamFetch = (async (_u: any, init: any) => {
      streamBodies.push(JSON.parse(init.body))
      return ok(summarySSE)
    }) as typeof globalThis.fetch

    // Both built-in openai (xhigh + default undefined) and saved openai-responses connection (o4-mini) send summary: 'auto'
    const xhighModel = createModel({ provider: 'openai', model: 'gpt-6.1-sol', env: { OPENAI_API_KEY: 'test' }, fetch: streamFetch, thinking: 'xhigh' })
    const { events } = await run(xhighModel.model, tmp(), 'hi')
    expect(events.find((e) => e.type === 'error')).toBeUndefined()
    expect(streamBodies[0]).toMatchObject({ store: false, reasoning: { effort: 'xhigh', summary: 'auto' } })
    const reasoningText = events
      .filter((e): e is Extract<AgentEvent, { type: 'reasoning.delta' }> => e.type === 'reasoning.delta')
      .map((e) => e.text)
      .join('')
    expect(reasoningText).toBe('Inspecting workspace before answering.')

    const defaultModel = createModel({ provider: 'openai', model: 'gpt-6.1-sol', env: { OPENAI_API_KEY: 'test' }, fetch: streamFetch })
    await run(defaultModel.model, tmp(), 'hi')
    expect(streamBodies[1]).toMatchObject({ store: false, reasoning: { summary: 'auto' } })

    const offSolModel = createModel({ provider: 'openai', model: 'gpt-6-sol', env: { OPENAI_API_KEY: 'test' }, fetch: streamFetch, thinking: 'off' })
    await run(offSolModel.model, tmp(), 'hi')
    expect(streamBodies[2].reasoning).toEqual({ effort: 'none' })

    const savedResp = connectionModel(conn('openai', 'openai-responses', 'https://api.openai.example/v1'), 'o4-mini', { fetch: streamFetch, thinking: 'high' })
    await run(savedResp, tmp(), 'hi')
    expect(streamBodies[3]).toMatchObject({ store: false, reasoning: { effort: 'high', summary: 'auto' } })
  })
})
