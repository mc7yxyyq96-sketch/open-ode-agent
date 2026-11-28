import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import type { ModelMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import {
  addConnection,
  autoCompactLimit,
  builtinConnectionEnv,
  classifyStreamError,
  COMPACTION_MAX_OUTPUT_TOKENS,
  COMPACTION_MAX_TRANSCRIPT_TOKENS,
  connectionModel,
  connectionResolver,
  contextWindowFor,
  createModel,
  createSession,
  DEFAULT_MAX_OUTPUT_TOKENS,
  estimateMessageTokens,
  estimateTokens,
  isContextOverflowError,
  isValidThinkingLevel,
  LOCAL_COMPACTION_MAX_OUTPUT,
  LOCAL_COMPACTION_MAX_TRANSCRIPT_TOKENS,
  MemorySessionStore,
  migrateModelList,
  parseContextLimitFromError,
  renderTranscript,
  repairMessageToolPairs,
  rewriteModelId,
  sanitizeContextMessages,
  ScriptedMockModel,
  SUMMARY_BRIDGE_TEXT,
  THINKING_MAX_OUTPUT_TOKENS,
  updateConnection,
  type AgentEvent,
  type ResolvedConnection,
} from '../src'
import { createSessionOverflow, createTokenState } from '../src/loop-helpers'

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agent-p2-compact-'))
}

async function drain(gen: AsyncGenerator<AgentEvent, any>) {
  const events: AgentEvent[] = []
  for await (const e of gen) events.push(e)
  return events
}

const okSSE = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })

const chatSSE = (text: string, promptTokens = 120, completionTokens = 15) => {
  const base = { id: 'chatcmpl_1', object: 'chat.completion.chunk', created: 0, model: 'm' }
  const chunks = [
    { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: text } }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    { ...base, choices: [], usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens } },
  ]
  return okSSE(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n')
}

const anthropicSSE = (text: string, inputTokens = 100, outputTokens = 12) => {
  const evs: Array<[string, object]> = [
    ['message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [], stop_reason: null, usage: { input_tokens: inputTokens, output_tokens: 1 } } }],
    ['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { index: 0 }],
    ['message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: outputTokens } }],
    ['message_stop', {}],
  ]
  return okSSE(evs.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify({ type: e, ...d })}\n\n`).join(''))
}

const openAiResponsesSSE = (text: string) => {
  const evs = [
    { type: 'response.created', response: { id: 'resp_1', created_at: 0, model: 'gpt-5', status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { id: 'msg_1', type: 'message', role: 'assistant', content: [] } },
    { type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, content_index: 0, delta: text },
    {
      type: 'response.completed',
      response: {
        id: 'resp_1',
        created_at: 0,
        model: 'gpt-5',
        status: 'completed',
        output: [{ id: 'msg_1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
        usage: { input_tokens: 80, output_tokens: 10, total_tokens: 90 },
      },
    },
  ]
  return okSSE(evs.map((d) => `data: ${JSON.stringify(d)}\n\n`).join(''))
}

function makeConn(preset: string, protocol: ResolvedConnection['protocol'], baseURL: string, extra: Partial<ResolvedConnection> = {}): ResolvedConnection {
  return {
    id: `c_${preset}`,
    name: preset,
    preset,
    protocol,
    baseURL,
    enabled: true,
    models: ['m'],
    keySource: 'stored',
    key: 'sk-test-key-123456',
    ...extra,
  }
}

describe('bounded maxOutputTokens & output budget reservation', () => {
  it('bounds Anthropic max_tokens (never 128000), splits budget on Claude 4.5, clamps near 200K, and caps compaction at <=2048', async () => {
    const dir = tmpDir()
    const bodies55: any[] = []
    const fetch55 = (async (_u: any, init: any) => {
      bodies55.push(JSON.parse(init.body))
      return anthropicSSE(bodies55.length === 3 ? 'Compacted summary.' : 'ok', bodies55.length === 1 ? 188_000 : 500, 20)
    }) as typeof globalThis.fetch

    const m55 = createModel({ provider: 'anthropic', model: 'claude-sonnet-5-5', env: { ANTHROPIC_API_KEY: 'sk-ant-test' }, fetch: fetch55, thinking: 'high' })
    const s55 = createSession({ model: m55.model, modelId: m55.id, cwd: dir, skillDirs: [], compaction: { auto: false } })
    await drain(s55.send('first turn'))
    expect(bodies55[0].max_tokens).toBe(THINKING_MAX_OUTPUT_TOKENS)
    // After 188K reported tokens on a 200K window, next turn dynamically clamps max_tokens so input + max_tokens <= 200K
    await drain(s55.send('second turn near 200K'))
    expect(bodies55[1].max_tokens).toBeLessThan(12_000)
    expect(188_000 + bodies55[1].max_tokens).toBeLessThanOrEqual(200_000)

    // Manual compaction streams with max_tokens <= COMPACTION_MAX_OUTPUT_TOKENS (2048)
    const compactEv = await drain(s55.compact())
    expect(compactEv.some((e) => e.type === 'context.compacted')).toBe(true)
    expect(bodies55[2].stream).toBe(true)
    expect(bodies55[2].max_tokens).toBeLessThanOrEqual(COMPACTION_MAX_OUTPUT_TOKENS)

    // Claude 4.5 (legacy budget_tokens): total wire max_tokens stays bounded at THINKING_MAX_OUTPUT_TOKENS
    const bodies45: any[] = []
    const fetch45 = (async (_u: any, init: any) => {
      bodies45.push(JSON.parse(init.body))
      return anthropicSSE('ok')
    }) as typeof globalThis.fetch
    const m45 = connectionModel(makeConn('anthropic', 'anthropic', 'https://api.anthropic.com/v1'), 'claude-sonnet-4-5', { fetch: fetch45, thinking: 'high' })
    const s45 = createSession({ model: m45, modelId: 'conn:c_anthropic/claude-sonnet-4-5', cwd: dir, skillDirs: [] })
    await drain(s45.send('hello'))
    expect(bodies45[0].max_tokens).toBe(THINKING_MAX_OUTPUT_TOKENS)
    expect(bodies45[0].thinking.budget_tokens).toBeLessThan(bodies45[0].max_tokens)

    // Thinking off uses DEFAULT_MAX_OUTPUT_TOKENS (16_384)
    const bodiesOff: any[] = []
    const mOff = connectionModel(makeConn('anthropic', 'anthropic', 'https://api.anthropic.com/v1'), 'claude-haiku-4-5', {
      fetch: (async (_u: any, init: any) => (bodiesOff.push(JSON.parse(init.body)), anthropicSSE('ok'))) as typeof globalThis.fetch,
      thinking: 'off',
    })
    await drain(createSession({ model: mOff, cwd: dir, skillDirs: [] }).send('hello'))
    expect(bodiesOff[0].max_tokens).toBe(DEFAULT_MAX_OUTPUT_TOKENS)
  })

  it('autoCompactLimit reserves output budget so high thresholds still compact before overflowing', () => {
    expect(autoCompactLimit(200_000, 0.95, THINKING_MAX_OUTPUT_TOKENS)).toBe(200_000 - THINKING_MAX_OUTPUT_TOKENS - 2_048)
    expect(autoCompactLimit(200_000, 0.8, THINKING_MAX_OUTPUT_TOKENS)).toBe(160_000)
  })
})

describe('token estimation, tool schemas, encrypted reasoning, & context windows', () => {
  it('accurately counts late CJK tails and encrypted / redacted reasoning blocks', () => {
    const mixed = 'a'.repeat(2_000) + '中文测试内容'.repeat(500)
    // 2000 ASCII (~500 tok) + 3000 CJK (3000 tok) = 3500 tokens (previously undercounted as ~1250!)
    expect(estimateTokens(mixed)).toBe(3_500)

    const encBlob = 'E'.repeat(6_000)
    const openAiReasoningMsg: ModelMessage = {
      role: 'assistant',
      content: [
        {
          type: 'reasoning',
          text: '',
          providerOptions: { openai: { itemId: 'rs_1', reasoningEncryptedContent: encBlob } },
        } as any,
        { type: 'text', text: 'done' },
      ],
    }
    expect(estimateMessageTokens(openAiReasoningMsg)).toBeGreaterThanOrEqual(1_000)

    const redactedMsg: ModelMessage = {
      role: 'assistant',
      content: [{ type: 'reasoning', text: '', providerOptions: { anthropic: { redactedData: encBlob } } } as any],
    }
    expect(estimateMessageTokens(redactedMsg)).toBeGreaterThanOrEqual(1_000)
  })

  it('includes tool schema overhead before first call and includes outputTokens after finish-step', async () => {
    const dir = tmpDir()
    const fetch = (async () => chatSSE('short answer', 15_000, 2_500)) as typeof globalThis.fetch
    const model = connectionModel(makeConn('qwen', 'openai-chat', 'https://dashscope.example/v1'), 'qwen3.8-flash-next', { fetch })
    const s = createSession({ model, modelId: 'conn:c_qwen/qwen3.8-flash-next', cwd: dir, skillDirs: [] })
    // Before any model call, built-in tool schemas are included in contextUsage().tokens
    const initial = s.contextUsage()
    expect(initial.window).toBe(262_144)
    expect(initial.tokens).toBeGreaterThan(3_000)

    await drain(s.send('hello'))
    // After finish-step (15_000 input + 2_500 output), contextUsage reflects both input and output tokens
    expect(s.contextUsage().tokens).toBe(17_500)
  })

  it('resolves vendor context windows and propagates connection & per-model contextWindow overrides', () => {
    expect(contextWindowFor('relay/qwen3.8-flash-next')).toBe(262_144)
    expect(contextWindowFor('conn:x/qwen-plus')).toBe(262_144)
    expect(contextWindowFor('conn:x/qwen2.5-72b')).toBe(131_072)
    expect(contextWindowFor('conn:x/kimi-k3.1-pro')).toBe(256_000)
    expect(contextWindowFor('conn:x/MiniMax-M3.1-Flash')).toBe(200_000)
    expect(contextWindowFor('conn:x/glm-5')).toBe(128_000)
    expect(contextWindowFor('openai/gpt-4o')).toBe(128_000)
    expect(contextWindowFor('openai/o3')).toBe(128_000)

    const home = tmpDir()
    const c = addConnection(home, {
      preset: 'custom',
      protocol: 'openai-chat',
      baseURL: 'https://relay.example.test/v1',
      name: 'Relay',
      contextWindow: 64_000,
      models: [
        { id: 'fast-m', enabled: true },
        { id: 'big-m', enabled: true, contextWindow: 192_000 },
      ],
    })
    const resolve = connectionResolver(home, new Map([[c.id, 'sk-test']]), {})
    const m1 = createModel({ provider: `conn:${c.id}`, model: 'fast-m', resolveConnection: resolve })
    const m2 = createModel({ provider: `conn:${c.id}`, model: 'big-m', resolveConnection: resolve })
    expect(createSession({ model: m1.model, modelId: m1.id, cwd: home, skillDirs: [] }).contextUsage().window).toBe(64_000)
    expect(createSession({ model: m2.model, modelId: m2.id, cwd: home, skillDirs: [] }).contextUsage().window).toBe(192_000)

    const updated = updateConnection(home, c.id, { contextWindow: 96_000 })
    expect(updated.contextWindow).toBe(96_000)
    expect(createSession({ model: m1.model, modelId: m1.id, cwd: home, skillDirs: [] }).contextUsage().window).toBe(96_000)
  })
})

describe('reactive context-overflow detection & auto-recovery', () => {
  it('classifies context overflow and parses token limits across OpenAI, Anthropic, Sub2API, Gemini, vLLM, and Open Ode Agent relay', () => {
    const cases: Array<[any, number | undefined]> = [
      [{ statusCode: 400, responseBody: JSON.stringify({ error: { code: 'context_length_exceeded', message: "This model's maximum context length is 128000 tokens. However, your messages resulted in 140000 tokens." } }) }, 128_000],
      [{ statusCode: 400, responseBody: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 204123 tokens > 200000 maximum' } }) }, 200_000],
      [{ statusCode: 400, message: 'Failed to process error response', responseBody: JSON.stringify({ error: { message: 'input length and max_tokens exceed context limit: 150000 + 64000 > 200000' } }) }, 200_000],
      [new Error('Pi AI Context Window Exceeded'), undefined],
      [{ statusCode: 400, message: 'The input token count (1050000) exceeds the maximum number of tokens allowed (1048576).' }, 1_048_576],
      [{ statusCode: 400, message: 'Decoder prompt (length 40000) is longer than the maximum model length of 32768.' }, 32_768],
      [{ statusCode: 400, responseBody: JSON.stringify({ error: { code: 'context_length_exceeded', message: '对话内容已超过模型上下文上限，请压缩或新建对话' } }) }, undefined],
    ]
    for (const [err, expectedLimit] of cases) {
      const c = classifyStreamError(err)
      expect(c.contextOverflow).toBe(true)
      expect(isContextOverflowError(err)).toBe(true)
      expect(c.contextLimit).toBe(expectedLimit)
      expect(parseContextLimitFromError(c.message)).toBe(expectedLimit)
    }

    // Ordinary 400s are NOT classified as context overflow
    const badSchema = classifyStreamError({ statusCode: 400, message: 'Invalid schema for function Bash' })
    expect(badSchema.contextOverflow).toBeUndefined()
    expect(isContextOverflowError({ statusCode: 400, message: 'Invalid API key' })).toBe(false)
  })

  it('recovers reactively from both HTTP 400 overflow (clamping window) and mid-stream SSE overflow', async () => {
    const dir = tmpDir()
    // 1. HTTP 400 overflow with server-disclosed 24000 limit
    let turn3Attempt = 0
    const seenBodies: any[] = []
    const fetch400 = (async (_u: any, init: any) => {
      const body = JSON.parse(init.body)
      seenBodies.push(body)
      const sysText = JSON.stringify(body.messages ?? [])
      if (sysText.includes('compacting a coding-agent')) {
        return chatSSE('Compacted earlier turns cleanly.', 300, 30)
      }
      if (seenBodies.length <= 2) return chatSSE(`reply ${seenBodies.length}`, 6_000, 100)
      turn3Attempt++
      if (turn3Attempt === 1) {
        return new Response(
          JSON.stringify({ error: { message: 'input length and max_tokens exceed context limit: 18000 + 16384 > 24000' } }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        )
      }
      return chatSSE('recovered after HTTP 400!', 1_200, 25)
    }) as typeof globalThis.fetch

    const m1 = connectionModel(makeConn('custom', 'openai-chat', 'https://relay.example.test/v1'), 'claude-relay', { fetch: fetch400 })
    const s1 = createSession({ model: m1, modelId: 'conn:c_custom/claude-relay', cwd: dir, skillDirs: [] })
    expect(s1.contextUsage().window).toBe(200_000)
    await drain(s1.send('turn 1'))
    await drain(s1.send('turn 2'))
    const ev1 = await drain(s1.send('turn 3'))
    expect(ev1.some((e) => e.type === 'context.compacting')).toBe(true)
    expect(ev1.some((e) => e.type === 'context.compacted')).toBe(true)
    expect(ev1.find((e) => e.type === 'error')).toBeUndefined()
    expect(ev1.filter((e) => e.type === 'message.done').map((e: any) => e.text)).toEqual(['recovered after HTTP 400!'])
    expect(s1.contextUsage().window).toBe(24_000)

    // 2. Mid-stream SSE error chunk ("Pi AI Context Window Exceeded") on HTTP 200 stream
    let sseOverflowSent = false
    const fetchSSE = (async (_u: any, init: any) => {
      const body = JSON.parse(init.body)
      const allText = JSON.stringify(body.messages ?? [])
      if (allText.includes('compacting a coding-agent')) return chatSSE('Summary after SSE overflow.', 200, 20)
      if (!allText.includes('trigger sse overflow')) return chatSSE('ok', 1_000, 20)
      if (!sseOverflowSent) {
        sseOverflowSent = true
        return okSSE(`data: ${JSON.stringify({ error: { message: 'Pi AI Context Window Exceeded' } })}\n\ndata: [DONE]\n\n`)
      }
      return chatSSE('recovered after SSE error!', 800, 20)
    }) as typeof globalThis.fetch

    const m2 = connectionModel(makeConn('custom', 'openai-chat', 'https://sub2api.example.test/v1'), 'gpt-5', { fetch: fetchSSE })
    const s2 = createSession({ model: m2, modelId: 'conn:c_custom/gpt-5', cwd: dir, skillDirs: [] })
    await drain(s2.send('setup 1'))
    await drain(s2.send('setup 2'))
    const ev2 = await drain(s2.send('trigger sse overflow'))
    expect(ev2.some((e) => e.type === 'context.compacted')).toBe(true)
    expect(ev2.find((e) => e.type === 'error')).toBeUndefined()
    expect(ev2.filter((e) => e.type === 'message.done').map((e: any) => e.text)).toEqual(['recovered after SSE error!'])
  })
})

describe('streaming compaction, thinking: off, progressive shrink, & deterministic fallback', () => {
  it('disables thinking during compaction across DeepSeek and liveConnectionModel, shrinks on overflow, and falls back deterministically', async () => {
    const dir = tmpDir()
    // Built-in DeepSeek with thinking: 'high' must turn thinking 'disabled' on compaction calls
    const dsBodies: any[] = []
    const dsFetch = (async (_u: any, init: any) => {
      dsBodies.push(JSON.parse(init.body))
      return chatSSE(dsBodies.length === 3 ? 'DeepSeek summary.' : 'ds reply')
    }) as typeof globalThis.fetch
    const ds = createModel({ provider: 'deepseek', model: 'deepseek-reasoner', env: { DEEPSEEK_API_KEY: 'sk-ds' }, fetch: dsFetch, thinking: 'high' })
    const sDs = createSession({ model: ds.model, modelId: ds.id, cwd: dir, skillDirs: [] })
    await drain(sDs.send('q1'))
    await drain(sDs.send('q2'))
    expect(dsBodies[0].thinking).toEqual({ type: 'enabled' })
    const dsCompact = await drain(sDs.compact())
    expect(dsCompact.some((e) => e.type === 'context.compacted')).toBe(true)
    expect(dsBodies[2].thinking).toEqual({ type: 'disabled' })
    expect(dsBodies[2].reasoning_effort).toBeUndefined()
    expect(dsBodies[2].max_tokens).toBeLessThanOrEqual(COMPACTION_MAX_OUTPUT_TOKENS)

    // Progressive shrink (first summary call overflows, second succeeds with smaller transcript)
    const shrinkLengths: number[] = []
    let summaryTries = 0
    const shrinkFetch = (async (_u: any, init: any) => {
      const body = JSON.parse(init.body)
      const txt = JSON.stringify(body.messages ?? [])
      if (!txt.includes('compacting a coding-agent')) return chatSSE('long answer '.repeat(400), 2_000, 200)
      summaryTries++
      shrinkLengths.push(txt.length)
      if (summaryTries === 1) {
        return new Response(JSON.stringify({ error: { code: 'context_length_exceeded', message: 'context_length_exceeded' } }), { status: 400 })
      }
      return chatSSE('Shrunk summary succeeded!')
    }) as typeof globalThis.fetch
    const mShrink = connectionModel(makeConn('qwen', 'openai-chat', 'https://dashscope.example/v1'), 'qwen-max', { fetch: shrinkFetch, thinking: 'high' })
    const sShrink = createSession({ model: mShrink, cwd: dir, skillDirs: [], compaction: { contextWindow: 8_000 } })
    await drain(sShrink.send(' request 1 ' + 'A'.repeat(6_000)))
    await drain(sShrink.send(' request 2 ' + 'B'.repeat(6_000)))
    const shrinkEv = await drain(sShrink.compact())
    expect(summaryTries).toBe(2)
    expect(shrinkLengths[1]!).toBeLessThan(shrinkLengths[0]!)
    expect((shrinkEv.find((e) => e.type === 'context.compacted') as any)?.summary).toBe('Shrunk summary succeeded!')

    // Deterministic fallback when all summary attempts fail with context_length_exceeded
    const alwaysOverflowFetch = (async (_u: any, init: any) => {
      const txt = JSON.stringify(JSON.parse(init.body).messages ?? [])
      if (!txt.includes('compacting a coding-agent')) return chatSSE('ok')
      return new Response(JSON.stringify({ error: { code: 'context_length_exceeded', message: 'context_length_exceeded' } }), { status: 400 })
    }) as typeof globalThis.fetch
    const mFallback = connectionModel(makeConn('qwen', 'openai-chat', 'https://dashscope.example/v1'), 'qwen-max', { fetch: alwaysOverflowFetch })
    const sFallback = createSession({ model: mFallback, cwd: dir, skillDirs: [] })
    await drain(sFallback.send('implement feature X'))
    await drain(sFallback.send('now add unit tests'))
    const fbEv = await drain(sFallback.compact())
    const fbDone = fbEv.find((e) => e.type === 'context.compacted') as any
    expect(fbDone).toBeTruthy()
    expect(fbDone.summary).toContain('implement feature X')

  })
})

describe('message integrity, stateless OpenAI Responses, & cross-vendor model switching', () => {
  it('repairs orphan tool pairs, bridges <context-summary>, coalesces failed user turns, and repairs crashed runs before manual compact', async () => {
    const orphanHistory: ModelMessage[] = [
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'stray_0', toolName: 'Bash', output: { type: 'text', value: 'orphan' } }] },
      { role: 'user', content: 'run ls' },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'call_mid', toolName: 'Bash', input: { command: 'ls' } }] },
      // Missing tool-result for call_mid before next user message!
      { role: 'user', content: 'why did it stop?' },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'stray_1', toolName: 'Read', output: { type: 'text', value: 'stray' } }] },
    ]
    const repaired = repairMessageToolPairs(orphanHistory)
    expect(repaired.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'user'])
    expect((repaired[2]!.content as any)[0]).toMatchObject({ type: 'tool-result', toolCallId: 'call_mid' })

    // sanitizeContextMessages bridges <context-summary> before user AND coalesces consecutive user messages
    const postSummary: ModelMessage[] = [
      { role: 'user', content: '<context-summary>\nEarlier summary\n</context-summary>' },
      { role: 'user', content: 'failed turn 1' },
      { role: 'user', content: 'retry turn 2' },
    ]
    const sanitized = sanitizeContextMessages(postSummary, { vendor: 'anthropic', thinking: false })
    expect(sanitized.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(sanitized[1]!.content).toBe(SUMMARY_BRIDGE_TEXT)
    expect(sanitized[2]!.content).toBe('failed turn 1\n\nretry turn 2')

    // Manual compact() runs repairRun() first when a previous turn left a dangling run checkpoint
    const dir = tmpDir()
    const store = new MemorySessionStore()
    const nowIso = new Date().toISOString()
    store.create({ id: 'crash_s', cwd: dir, model: 'conn:c/m', createdAt: nowIso })
    store.append('crash_s', { role: 'user', content: 'edit file' })
    store.append('crash_s', { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'dangling_1', toolName: 'Bash', input: { command: 'pwd' } }] })
    store.updateMeta('crash_s', {
      run: { runId: 'r1', pid: 999999, startedAt: nowIso, updatedAt: nowIso, userIndex: 0, step: 1, phase: 'tools', pending: ['dangling_1'], prompt: 'edit file' },
    })
    const m = connectionModel(makeConn('qwen', 'openai-chat', 'https://dashscope.example/v1'), 'qwen-max', {
      fetch: (async () => chatSSE('Cleaned summary.')) as typeof globalThis.fetch,
    })
    const s = createSession({ sessionId: 'crash_s', store, model: m, cwd: dir, skillDirs: [] })
    const ev = await drain(s.compact())
    expect(ev.some((e) => e.type === 'context.compacted')).toBe(true)
    expect(store.get('crash_s')!.messages.some((msg) => msg.role === 'tool')).toBe(true)
  })

  it('sends store: false on OpenAI Responses, strips bare itemIds without encrypted content, and survives cross-vendor switching', async () => {
    const dir = tmpDir()
    const store = new MemorySessionStore()
    store.create({ id: 'xv', cwd: dir, model: 'openai/gpt-5', createdAt: new Date().toISOString() })
    // Turn from OpenAI Responses with bare itemId (no reasoningEncryptedContent) + tool call
    store.append('xv', { role: 'user', content: 'check a.txt' })
    store.append('xv', {
      role: 'assistant',
      content: [
        { type: 'reasoning', text: '', providerOptions: { openai: { itemId: 'rs_bare_orphan' } } } as any,
        { type: 'tool-call', toolCallId: 'call_1', toolName: 'Read', input: { file_path: 'a.txt' }, providerOptions: { openai: { itemId: 'fc_bare_1' } } } as any,
      ],
    })
    store.append('xv', {
      role: 'tool',
      content: [{ type: 'tool-result', toolCallId: 'call_1', toolName: 'Read', output: { type: 'text', value: 'hello' } }],
    })
    store.append('xv', {
      role: 'assistant',
      content: [{ type: 'text', text: 'It says hello.', providerOptions: { openai: { itemId: 'msg_bare_1' } } } as any],
    })

    // 1. OpenAI Responses call sends store: false and strips bare rs_/fc_/msg_ item_reference IDs
    const oaiBodies: any[] = []
    const oaiModel = createModel({
      provider: 'openai',
      model: 'gpt-5',
      env: { OPENAI_API_KEY: 'sk-oai' },
      fetch: (async (_u: any, init: any) => {
        oaiBodies.push(JSON.parse(init.body))
        return openAiResponsesSSE('OpenAI follow-up ok')
      }) as typeof globalThis.fetch,
      thinking: 'medium',
    })
    const sOai = createSession({ sessionId: 'xv', store, model: oaiModel.model, modelId: oaiModel.id, cwd: dir, skillDirs: [] })
    const oaiEv = await drain(sOai.send('follow up on openai'))
    expect(oaiEv.find((e) => e.type === 'error')).toBeUndefined()
    expect(oaiBodies[0].store).toBe(false)
    expect(JSON.stringify(oaiBodies[0].input)).not.toContain('rs_bare_orphan')
    expect(JSON.stringify(oaiBodies[0].input)).not.toContain('fc_bare_1')

    // 2. Switch the SAME session to DeepSeek thinking mode: empty OpenAI reasoning block is backfilled so DeepSeek doesn't 400
    const dsBodies: any[] = []
    const dsModel = connectionModel(makeConn('deepseek', 'openai-chat', 'https://api.deepseek.com/v1'), 'deepseek-reasoner', {
      fetch: (async (_u: any, init: any) => {
        const body = JSON.parse(init.body)
        dsBodies.push(body)
        if (body.messages.some((m: any) => m.role === 'assistant' && m.tool_calls && !m.reasoning_content)) {
          return new Response(JSON.stringify({ error: { message: 'Missing reasoning_content' } }), { status: 400 })
        }
        return chatSSE('DeepSeek follow-up ok')
      }) as typeof globalThis.fetch,
      thinking: 'high',
    })
    const sDs = createSession({ sessionId: 'xv', store, model: dsModel, modelId: 'conn:c_deepseek/deepseek-reasoner', cwd: dir, skillDirs: [] })
    const dsEv = await drain(sDs.send('follow up on deepseek'))
    expect(dsEv.find((e) => e.type === 'error')).toBeUndefined()
    expect(dsBodies[0].messages.find((m: any) => m.tool_calls)?.reasoning_content).toBeTruthy()

    // 3. Switch the SAME session (whose tool turn has no Anthropic signature) to Anthropic thinking='high': downgrades thinking cleanly instead of 400ing
    const antBodies: any[] = []
    const antModel = connectionModel(makeConn('anthropic', 'anthropic', 'https://api.anthropic.com/v1'), 'claude-sonnet-4-5', {
      fetch: (async (_u: any, init: any) => {
        const body = JSON.parse(init.body)
        antBodies.push(body)
        if (body.thinking?.type === 'enabled') {
          return new Response(JSON.stringify({ type: 'error', error: { message: 'Expected thinking block with signature' } }), { status: 400 })
        }
        return anthropicSSE('Anthropic follow-up ok')
      }) as typeof globalThis.fetch,
      thinking: 'high',
    })
    const sAnt = createSession({ sessionId: 'xv', store, model: antModel, modelId: 'conn:c_anthropic/claude-sonnet-4-5', cwd: dir, skillDirs: [] })
    const antEv = await drain(sAnt.send('follow up on anthropic'))
    expect(antEv.find((e) => e.type === 'error')).toBeUndefined()
  })

  it('sets *_PROTOCOL even when *_BASE_URL is in env, keeps relay model IDs untouched, and validates per-model thinking levels', () => {
    const home = tmpDir()
    const relay = addConnection(home, {
      preset: 'anthropic',
      name: 'Relay Anthropic',
      protocol: 'openai-chat',
      baseURL: 'https://relay.example.test/v1',
      models: [{ id: 'claude-3-5-sonnet-20241022', enabled: true }],
    })
    // Even when ANTHROPIC_BASE_URL is already set in env, ANTHROPIC_PROTOCOL must still be exported!
    const envOut = builtinConnectionEnv(home, new Map([[relay.id, 'sk-relay']]), { ANTHROPIC_BASE_URL: 'https://override.example.test/v1' })
    expect(envOut).toEqual({
      ANTHROPIC_API_KEY: 'sk-relay',
      ANTHROPIC_PROTOCOL: 'openai-chat',
    })

    // Third-party relay baseURL preserves legacy/custom model IDs; official vendor URL rewrites them
    expect(rewriteModelId('claude-3-5-sonnet-20241022', 'anthropic', 'https://relay.example.test/v1')).toBe('claude-3-5-sonnet-20241022')
    expect(rewriteModelId('claude-3-5-sonnet-20241022', 'anthropic', 'https://api.anthropic.com/v1')).toBe('claude-sonnet-5-5')
    expect(migrateModelList([{ id: 'gpt-4o', enabled: true }], 'openai', 'https://newapi.example.test/v1')).toEqual({
      models: [{ id: 'gpt-4o', enabled: true }],
      changed: false,
    })

    // Per-model thinking level validation
    expect(isValidThinkingLevel('openai', 'high', undefined, 'gpt-5')).toBe(true)
    expect(isValidThinkingLevel('openai', 'max', undefined, 'gpt-5')).toBe(false)
    expect(isValidThinkingLevel('conn:g', 'low', { preset: 'gemini', protocol: 'gemini' }, 'gemini-3.8-pro')).toBe(true)
    expect(isValidThinkingLevel('conn:g', 'off', { preset: 'gemini', protocol: 'gemini' }, 'gemini-3.8-pro')).toBe(false)
    expect(isValidThinkingLevel('conn:g', 'medium', { preset: 'gemini', protocol: 'gemini' }, 'gemini-3.8-pro')).toBe(false)
  })
})

describe('thrashing compaction prevention & fast bounded compaction', () => {
  const toolCallSSE = (id: string, name: string, input: object) => {
    const base = { id: 'chatcmpl_tc', object: 'chat.completion.chunk', created: 0, model: 'qwen3.8-flash-next' }
    const chunks = [
      { ...base, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(input) } }] } }] },
      { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
      { ...base, choices: [], usage: { prompt_tokens: 4_000, completion_tokens: 40, total_tokens: 4_040 } },
    ]
    return okSSE(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n')
  }

  const tinyPng = () => {
    const crcTable = Array.from({ length: 256 }, (_, n) => {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      return c >>> 0
    })
    const crc = (b: Buffer) => {
      let c = 0xffffffff
      for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8)
      return (c ^ 0xffffffff) >>> 0
    }
    const chunk = (type: string, data: Buffer) => {
      const len = Buffer.alloc(4)
      len.writeUInt32BE(data.length)
      const td = Buffer.concat([Buffer.from(type, 'ascii'), data])
      const c = Buffer.alloc(4)
      c.writeUInt32BE(crc(td))
      return Buffer.concat([len, td, c])
    }
    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(2, 0)
    ihdr.writeUInt32BE(2, 4)
    ihdr.set([8, 2, 0, 0, 0], 8)
    const raw = Buffer.alloc((2 * 3 + 1) * 2, 0x7f)
    for (let y = 0; y < 2; y++) raw[y * (2 * 3 + 1)] = 0
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
  }

  it('qwen3.8-flash-next Read image completes cleanly with image_url in user role and zero overflow/compaction', async () => {
    const dir = tmpDir()
    const imgPath = path.join(dir, 'hero.png')
    fs.writeFileSync(imgPath, tinyPng())
    const seen: any[] = []
    let step = 0
    const fetch = (async (_u: any, init: any) => {
      const body = JSON.parse(String(init.body))
      seen.push(body)
      step++
      if (step === 1) return toolCallSSE('call_read_img', 'Read', { file_path: imgPath })
      // Reject if raw base64 ever leaks into a tool message (mirrors upstream/SDK failure mode)
      if (body.messages.some((m: any) => m.role === 'tool' && typeof m.content === 'string' && m.content.includes('"type":"file"'))) {
        return new Response(JSON.stringify({ error: { code: 'context_length_exceeded', message: 'Prompt exceeds max tokens' } }), { status: 400 })
      }
      return chatSSE('Character sheet verified.', 5_500, 40)
    }) as typeof globalThis.fetch

    const conn = makeConn('relay', 'openai-chat', 'https://relay.example.test/v1')
    const model = connectionModel(conn, 'qwen3.8-flash-next', { fetch, thinking: 'xhigh' })
    const s = createSession({ model, modelId: 'conn:c_relay/qwen3.8-flash-next', cwd: dir, skillDirs: [] })
    const events = await drain(s.send('show hero image'))
    expect(events.some((e) => e.type === 'context.compacting')).toBe(false)
    expect(events.find((e) => e.type === 'error')).toBeUndefined()
    expect(events.filter((e) => e.type === 'message.done').map((e: any) => e.text)).toEqual(['Character sheet verified.'])
    expect(seen).toHaveLength(2)
    const lastUser = seen[1].messages.at(-1)
    expect(lastUser.role).toBe('user')
    expect(JSON.stringify(lastUser.content)).toContain('"type":"image_url"')
  })

  it('guards createSessionOverflow against anomalous no-limit clamping and enforces post-compaction min growth in shouldAutoCompact', async () => {
    const dir = tmpDir()
    const store = new MemorySessionStore()
    store.create({ id: 'ov', cwd: dir, model: 'qwen3.8-flash-next', createdAt: new Date().toISOString() })
    store.append('ov', { role: 'user', content: 'start' })
    store.append('ov', { role: 'assistant', content: [{ type: 'text', text: 'working' }] })

    let cur = 20_000
    let win = 262_144
    const onOverflowAnomalous = createSessionOverflow({
      window: () => win,
      setWindow: (n) => { win = n },
      keepLimit: () => {},
      autoCompact: true,
      currentTokens: () => cur,
      baseTokens: () => 12_000,
      canCompactAuto: () => false,
      compact: async function* () { return false },
    })
    // 20K on a 262K window (< 25% of 262K and below floor 22096) must NOT clamp window down to 17K
    await drain(onOverflowAnomalous(undefined))
    expect(win).toBe(262_144)

    // Plausible overflow near a 32K window clamps safely no lower than floor = max(4096, ceil(base * 1.5) + 4096)
    win = 32_768
    cur = 25_000
    await drain(onOverflowAnomalous(undefined))
    expect(win).toBe(Math.ceil(12_000 * 1.5) + 4_096)

    // shouldAutoCompact requires min growth after a prior compaction so a session near/above limit doesn't re-compact every 2 messages
    store.updateMeta('ov', {
      compactions: [{ index: 1, summary: 'S', message: 'S', reason: 'auto', beforeTokens: 30_000, afterTokens: 17_200, at: new Date().toISOString() }],
    })
    store.append('ov', { role: 'user', content: 'next' })
    store.append('ov', { role: 'assistant', content: [{ type: 'text', text: 'tiny reply' }] })
    const ts = createTokenState({
      store,
      id: 'ov',
      model: new ScriptedMockModel([]),
      customSystemPrompt: true,
      systemText: () => 'x'.repeat(68_000), // ~17_000 tokens
      imageTokens: () => 0,
      toolSchemas: () => [],
    })
    // limit at window=24_000, threshold=0.8 is 19_200; minGrowth = max(1_000, floor(19_200 * 0.25)) = 4_800 => effectiveLimit = 22_000
    // currentTokens is ~17_050 (above half window, or even if win were 18_000 where limit=13_500 < afterTokens=17_200!), it must NOT trigger!
    expect(ts.canCompactAuto()).toBe(true)
    expect(ts.shouldAutoCompact(18_000, 0.8)).toBe(false)
  })

  it('prevents mid-turn infinite compaction loop when a compaction frees less than 10% tokens', async () => {
    const dir = tmpDir()
    // Long summary keeps post-compact tokens >= 90% of beforeEst (~3,200+)
    const hugeSummary = 'Summary line '.repeat(800)
    const model = new ScriptedMockModel({
      summary: hugeSummary,
      turns: [[
        { toolCalls: [{ name: 'Glob', input: { pattern: '*.md' } }] },
        { text: 'Should compact before reaching this step.' },
      ]],
      afterCompaction: [[
        { toolCalls: [{ name: 'Glob', input: { pattern: '*.ts' } }] },
        { toolCalls: [{ name: 'Glob', input: { pattern: '*.json' } }] },
        { text: 'All done.' },
      ]],
    })
    const s = createSession({
      model,
      cwd: dir,
      skillDirs: [],
      systemPrompt: 'sys '.repeat(1800),
      compaction: { contextWindow: 6_000, threshold: 0.5 },
    })
    // Step 1 crosses limit (3,000) -> compacts ONCE; huge summary keeps post >= 90% of pre -> compactFailed blocks repeat compactions on subsequent Glob steps
    const events = await drain(s.send('find files ' + 'x'.repeat(5_600)))
    const compactings = events.filter((e) => e.type === 'context.compacting')
    expect(compactings).toHaveLength(1)
    expect(events.filter((e) => e.type === 'message.done').map((e: any) => e.text)).toEqual(['All done.'])
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
  })

  it('enforces tighter compaction budgets, recency-aware CJK-safe transcript clipping, bounded Gemini 2.5 thinkingBudget, low effort on always-thinking models, and session affinity', async () => {
    expect(COMPACTION_MAX_OUTPUT_TOKENS).toBe(2_048)
    expect(LOCAL_COMPACTION_MAX_OUTPUT).toBe(1_536)
    expect(COMPACTION_MAX_TRANSCRIPT_TOKENS).toBe(24_000)
    expect(LOCAL_COMPACTION_MAX_TRANSCRIPT_TOKENS).toBe(12_000)

    // Recency-aware clipping: old tool results clipped tightly, recent tail preserved richer when > 16 messages and explicit clip is unset
    const longHistory: ModelMessage[] = []
    for (let i = 0; i < 10; i++) {
      longHistory.push(
        { role: 'assistant', content: [{ type: 'tool-call', toolCallId: `c${i}`, toolName: 'Bash', input: { command: `cmd_${i} ` + 'a'.repeat(1_200) } }] },
        { role: 'tool', content: [{ type: 'tool-result', toolCallId: `c${i}`, toolName: 'Bash', output: { type: 'text', value: `res_${i} ` + 'b'.repeat(1_800) } }] },
      )
    }
    const rendered = renderTranscript(longHistory)
    // Message 0 is older (20 - 12 = index 8): command (1200) & result (1800) should be clipped well below 900 chars
    const firstCallLine = rendered.split('\n').find((l) => l.includes('cmd_0'))!
    const firstResLine = rendered.split('\n').find((l) => l.includes('res_0'))!
    expect(firstCallLine.length).toBeLessThan(400)
    expect(firstResLine.length).toBeLessThan(600)
    // Recent message 9 should retain much more detail (> 1000 chars)
    const lastResLine = rendered.split('\n').find((l) => l.includes('res_9'))!
    expect(lastResLine.length).toBeGreaterThan(1_200)

    // Mixed ASCII-middle / dense-CJK head+tail still stays within opts.maxTokens after iterative shrink
    const mixedHistory: ModelMessage[] = [
      { role: 'user', content: '核心设定一二三四'.repeat(300) },
      { role: 'assistant', content: 'ascii '.repeat(4_000) },
      { role: 'user', content: '最终需求五六七八'.repeat(300) },
    ]
    const mixedRendered = renderTranscript(mixedHistory, 240_000, { maxTokens: 1_200 })
    expect(estimateTokens(mixedRendered)).toBeLessThanOrEqual(1_200)

    // Always-thinking Anthropic model (claude-sonnet-5-5) uses low thinking + <= COMPACTION_MAX_OUTPUT_TOKENS + affinity header during compaction
    const dir = tmpDir()
    const antHeaders: Array<Record<string, string>> = []
    const antBodies: any[] = []
    const antFetch = (async (_u: any, init: any) => {
      antHeaders.push(Object.fromEntries(new Headers(init.headers).entries()))
      antBodies.push(JSON.parse(String(init.body)))
      return anthropicSSE(antBodies.length >= 3 ? 'Compact summary.' : 'ok')
    }) as typeof globalThis.fetch
    const mAnt = connectionModel(makeConn('anthropic', 'anthropic', 'https://api.anthropic.com/v1'), 'claude-sonnet-5-5', { fetch: antFetch, thinking: 'high' })
    const sAnt = createSession({ model: mAnt, modelId: 'conn:c_anthropic/claude-sonnet-5-5', cwd: dir, skillDirs: [] })
    await drain(sAnt.send('t1'))
    await drain(sAnt.send('t2'))
    await drain(sAnt.compact())
    expect(antBodies[2].max_tokens).toBeLessThanOrEqual(2_048)
    // Always-thinking adaptive model uses low effort (not high/default and not rejected disabled)
    expect(JSON.stringify(antBodies[2])).not.toContain('"effort":"high"')
    expect(JSON.stringify(antBodies[2]).includes('"effort":"low"') || JSON.stringify(antBodies[2]).includes('"thinking"')).toBe(true)
    expect(antHeaders[2]!['x-session-affinity']).toBeTruthy()

    // Gemini 2.5 Pro always-thinking bounds thinkingBudget well below compaction maxOutputTokens (2048)
    const gemBodies: any[] = []
    const gemSSE = (text: string) =>
      okSSE(
        `data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 } })}\n\n`,
      )
    const gemFetch = (async (_u: any, init: any) => {
      gemBodies.push(JSON.parse(String(init.body)))
      return gemSSE(gemBodies.length >= 3 ? 'Gemini compact summary.' : 'ok')
    }) as typeof globalThis.fetch
    const mGem = connectionModel(makeConn('gemini', 'gemini', 'https://generativelanguage.googleapis.com/v1beta'), 'gemini-2.5-pro', { fetch: gemFetch, thinking: 'high' })
    const sGem = createSession({ model: mGem, modelId: 'conn:c_gemini/gemini-2.5-pro', cwd: dir, skillDirs: [] })
    await drain(sGem.send('g1'))
    await drain(sGem.send('g2'))
    await drain(sGem.compact())
    expect(gemBodies[2].generationConfig.maxOutputTokens).toBeLessThanOrEqual(2_048)
    expect(gemBodies[2].generationConfig.thinkingConfig.thinkingBudget).toBeLessThanOrEqual(512)
  })
})
