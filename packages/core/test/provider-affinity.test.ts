import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { generateText } from 'ai'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  AFFINITY_HEADER,
  CONVERSATION_HEADER,
  addConnection,
  affinityMemoryForOrigin,
  affinityScopeOf,
  clearAffinityMemory,
  connectionResolver,
  createModel,
  createSession,
  deriveAffinityKey,
  MemorySessionStore,
  resolveRootSessionId,
  stripInternalAgentOptions,
  takeAgentThinkingOverride,
  updateConnection,
} from '../src'
import { prepareStepCall } from '../src/engine/model-call-prep'

const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aff-home-'))
const FAKE_KEY = 'sk-test-affinity-00000000abcd'

function okOpenAIChat(text = 'hello') {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl-1',
      object: 'chat.completion',
      created: 1700000000,
      model: 'gpt-4o-mini',
      choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )
}

function okOpenAIResponses(text = 'hello') {
  return new Response(
    JSON.stringify({
      id: 'resp_1',
      object: 'response',
      created_at: 1700000000,
      model: 'gpt-6.1-sol',
      output: [{ type: 'message', id: 'msg_1', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] }],
      usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )
}

function okAnthropic(text = 'hello') {
  return new Response(
    JSON.stringify({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-5-5',
      content: [{ type: 'text', text }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 12, output_tokens: 5 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )
}

function okGemini(text = 'hello') {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 3, totalTokenCount: 11 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )
}

function captureFetch(responder: (req: { url: string; headers: Record<string, string>; body: any; attempt: number }) => Response | Promise<Response>) {
  const seen: Array<{ url: string; headers: Record<string, string>; body: any }> = []
  const fetch = (async (url: any, init: any) => {
    const method = String(init?.method ?? 'GET').toUpperCase()
    if (method !== 'POST') return new Response('{}', { status: 404 })
    const headers: Record<string, string> = {}
    new Headers(init?.headers).forEach((v, k) => {
      headers[k.toLowerCase()] = v
    })
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    seen.push({ url: String(url), headers, body })
    return responder({ url: String(url), headers, body, attempt: seen.length })
  }) as typeof globalThis.fetch
  return { seen, fetch }
}

beforeEach(() => {
  clearAffinityMemory()
})

describe('BL-291 privacy-preserving key derivation & sub-agent root resolution', () => {
  it('derives deterministic non-reversible aff_<32 hex> keys isolated per endpoint scope', () => {
    const sessionId = 'sess_secret_local_chat_99'
    const scopeA = affinityScopeOf({ id: 'c_one', baseURL: 'https://relay-a.example.test/v1/' })
    const scopeB = affinityScopeOf({ id: 'c_two', baseURL: 'https://relay-b.example.test/v1' })

    const keyA1 = deriveAffinityKey(scopeA, sessionId)
    const keyA2 = deriveAffinityKey(scopeA, sessionId)
    const keyB = deriveAffinityKey(scopeB, sessionId)

    expect(keyA1).toMatch(/^aff_[0-9a-f]{32}$/)
    expect(keyA1).toBe(keyA2)
    expect(keyA1).toBe('aff_' + createHash('sha256').update(`${scopeA}:${sessionId}`).digest('hex').slice(0, 32))
    expect(keyA1).not.toBe(keyB)
    expect(keyA1).not.toContain(sessionId)
  })

  it('walks parentId up to 4 hops for sub-agent cache reuse and guards against cycles', () => {
    const map = new Map<string, { meta: { parentId?: string } }>([
      ['root', { meta: {} }],
      ['sub1', { meta: { parentId: 'root' } }],
      ['sub2', { meta: { parentId: 'sub1' } }],
      ['sub3', { meta: { parentId: 'sub2' } }],
      ['sub4', { meta: { parentId: 'sub3' } }],
      ['sub5', { meta: { parentId: 'sub4' } }],
      ['cycA', { meta: { parentId: 'cycB' } }],
      ['cycB', { meta: { parentId: 'cycA' } }],
    ])
    const store = { get: (id: string) => map.get(id) }

    expect(resolveRootSessionId(store, 'root')).toBe('root')
    expect(resolveRootSessionId(store, 'sub1')).toBe('root')
    expect(resolveRootSessionId(store, 'sub4')).toBe('root')
    // 5th hop stops at 4 hops -> sub1
    expect(resolveRootSessionId(store, 'sub5')).toBe('sub1')
    // cycle terminates cleanly without hanging
    expect(resolveRootSessionId(store, 'cycA')).toBe('cycB')
  })

  it('prepareStepCall passes rootSessionId on real models, skips mock models, and strips internal agent keys cleanly', () => {
    const storeMap = new Map<string, any>([
      ['parent_chat', { meta: {}, messages: [{ role: 'user', content: 'hi' }] }],
      ['child_worker', { meta: { parentId: 'parent_chat' }, messages: [{ role: 'user', content: 'subtask' }] }],
    ])
    const fakeStore = { get: (id: string) => storeMap.get(id) } as any
    const basePrep = {
      id: 'child_worker',
      store: fakeStore,
      local: false,
      localCfg: { fastVision: false, fastCompaction: false, leanTools: false, contextWindow: 32768 },
      vision: false,
      maxImages: 4,
      maxPixels: 0,
      compactImages: false,
      window: () => 128_000,
      currentTokens: () => 500,
    }

    const realPrep = prepareStepCall(
      { ...basePrep, model: { provider: 'openai.chat', modelId: 'gpt-4o-mini' } as any, modelId: 'conn:c_1/gpt-4o-mini' },
      undefined,
    )
    expect(realPrep.providerOptions).toEqual({ agent: { sessionId: 'parent_chat' } })

    const mockPrep = prepareStepCall(
      { ...basePrep, model: { provider: 'mock', modelId: 'scripted' } as any, modelId: 'mock/scripted' },
      undefined,
    )
    expect(mockPrep.providerOptions).toBeUndefined()

    // takeAgentThinkingOverride preserves configured thinking when only sessionId is present
    const onlySess = takeAgentThinkingOverride({
      prompt: [],
      providerOptions: { agent: { sessionId: 'parent_chat' }, openai: { store: false } },
    })
    expect(onlySess.hasOverride).toBe(false)
    expect(onlySess.sessionId).toBe('parent_chat')
    expect(onlySess.cleaned.providerOptions).toEqual({ openai: { store: false } })

    // When both sessionId and thinking override are present, both are extracted and `agent` is stripped completely
    const both = takeAgentThinkingOverride({
      prompt: [],
      providerOptions: { agent: { sessionId: 'parent_chat', thinking: 'off' } },
    })
    expect(both.hasOverride).toBe(true)
    expect(both.level).toBe('off')
    expect(both.sessionId).toBe('parent_chat')
    expect(both.cleaned.providerOptions).toBeUndefined()
    expect(stripInternalAgentOptions({ agent: { sessionId: 'x' } })).toBeUndefined()
  })
})

describe('BL-291 multi-protocol sticky routing & concurrency safety', () => {
  it('injects headers + prompt_cache_key + conversationAffinity on custom OpenAI-compatible relays and isolates concurrent sub-agents', async () => {
    const home = tmpHome()
    const conn = addConnection(home, {
      preset: 'custom',
      protocol: 'openai-chat',
      name: 'Team Relay',
      baseURL: 'https://relay.example.test/v1',
      models: [{ id: 'gpt-4o-mini', enabled: true }],
    })
    const resolve = connectionResolver(home, new Map([[conn.id, FAKE_KEY]]), {})
    const { seen, fetch } = captureFetch(() => okOpenAIChat('ok'))
    const { model } = createModel({ provider: `conn:${conn.id}`, resolveConnection: resolve, fetch })

    // Fire two concurrent calls with distinct sessions on the SAME liveConnectionModel instance
    await Promise.all([
      generateText({ model, prompt: 'from alpha', maxRetries: 0, providerOptions: { agent: { sessionId: 'sess_alpha' } } }),
      generateText({ model, prompt: 'from beta', maxRetries: 0, providerOptions: { agent: { sessionId: 'sess_beta' } } }),
    ])

    expect(seen).toHaveLength(2)
    const scope = affinityScopeOf({ id: conn.id, baseURL: 'https://relay.example.test/v1', protocol: 'openai-chat' })
    const expectedAlpha = deriveAffinityKey(scope, 'sess_alpha')
    const expectedBeta = deriveAffinityKey(scope, 'sess_beta')

    const alphaReq = seen.find((r) => JSON.stringify(r.body.messages).includes('from alpha'))!
    const betaReq = seen.find((r) => JSON.stringify(r.body.messages).includes('from beta'))!

    expect(alphaReq.headers[AFFINITY_HEADER]).toBe(expectedAlpha)
    expect(alphaReq.headers[CONVERSATION_HEADER]).toBe(expectedAlpha)
    expect(alphaReq.body.prompt_cache_key).toBe(expectedAlpha)
    expect(alphaReq.body.conversationAffinity).toBe(expectedAlpha)
    expect(alphaReq.body.agent).toBeUndefined()

    expect(betaReq.headers[AFFINITY_HEADER]).toBe(expectedBeta)
    expect(betaReq.body.prompt_cache_key).toBe(expectedBeta)
    expect(betaReq.body.conversationAffinity).toBe(expectedBeta)
  })

  it('sends prompt_cache_key but NOT conversationAffinity to official OpenAI and DeepSeek hosts', async () => {
    const oaiCapture = captureFetch(() => okOpenAIResponses('ok'))
    const oai = createModel({ provider: 'openai', env: { OPENAI_API_KEY: FAKE_KEY }, fetch: oaiCapture.fetch })
    await generateText({ model: oai.model, prompt: 'hi', maxRetries: 0, providerOptions: { agent: { sessionId: 's_oai' } } })

    expect(oaiCapture.seen).toHaveLength(1)
    expect(oaiCapture.seen[0]!.headers[AFFINITY_HEADER]).toMatch(/^aff_[0-9a-f]{32}$/)
    expect(oaiCapture.seen[0]!.body.prompt_cache_key).toBe(oaiCapture.seen[0]!.headers[AFFINITY_HEADER])
    expect(oaiCapture.seen[0]!.body.conversationAffinity).toBeUndefined()

    const dsCapture = captureFetch(() => okOpenAIChat('ok'))
    const ds = createModel({ provider: 'deepseek', env: { DEEPSEEK_API_KEY: FAKE_KEY }, thinking: 'high', fetch: dsCapture.fetch })
    await generateText({ model: ds.model, prompt: 'hi', maxRetries: 0, providerOptions: { agent: { sessionId: 's_ds' } } })

    expect(dsCapture.seen).toHaveLength(1)
    expect(dsCapture.seen[0]!.headers[AFFINITY_HEADER]).toMatch(/^aff_[0-9a-f]{32}$/)
    expect(dsCapture.seen[0]!.body.prompt_cache_key).toBe(dsCapture.seen[0]!.headers[AFFINITY_HEADER])
    expect(dsCapture.seen[0]!.body.conversationAffinity).toBeUndefined()
    // Configured thinking remained active when only sessionId was passed in providerOptions.agent!
    expect(dsCapture.seen[0]!.body.thinking).toEqual({ type: 'enabled' })
  })

  it('injects metadata.user_id alongside prompt-cache breakpoints on Anthropic without clobbering explicit user_id', async () => {
    const home = tmpHome()
    const conn = addConnection(home, {
      preset: 'custom',
      protocol: 'anthropic',
      name: 'Sub2API Relay',
      baseURL: 'https://sub2api.example.test/v1',
      models: [{ id: 'claude-sonnet-5-5', enabled: true }],
    })
    const resolve = connectionResolver(home, new Map([[conn.id, FAKE_KEY]]), {})
    const { seen, fetch } = captureFetch(() => okAnthropic('claude reply'))
    const { model } = createModel({ provider: `conn:${conn.id}`, resolveConnection: resolve, fetch })

    await generateText({
      model,
      system: 'You are helpful.',
      prompt: 'hello anthropic',
      maxRetries: 0,
      providerOptions: { agent: { sessionId: 'sess_claude' } },
    })

    expect(seen).toHaveLength(1)
    const affKey = seen[0]!.headers[AFFINITY_HEADER]!
    expect(affKey).toMatch(/^aff_[0-9a-f]{32}$/)
    expect(seen[0]!.headers[CONVERSATION_HEADER]).toBe(affKey)
    expect(seen[0]!.body.metadata).toEqual({ user_id: affKey })
    expect(seen[0]!.body.prompt_cache_key).toBeUndefined()
    expect(seen[0]!.body.conversationAffinity).toBeUndefined()
    // Prompt cache breakpoints (`ephemeral`) remain intact
    expect(JSON.stringify(seen[0]!.body)).toContain('"ephemeral"')
  })

  it('sends headers only on Gemini and self-hosted local servers, and sends nothing when sessionAffinity is false', async () => {
    const home = tmpHome()
    const gem = addConnection(home, {
      preset: 'gemini',
      baseURL: 'https://generativelanguage.googleapis.com/v1beta',
      models: [{ id: 'gemini-3.8-flash', enabled: true }],
    })
    const ollama = addConnection(home, {
      preset: 'ollama',
      baseURL: 'http://localhost:11434/v1',
      models: [{ id: 'qwen3:8b', enabled: true }],
    })
    const keys = new Map([[gem.id, FAKE_KEY]])
    const resolve = connectionResolver(home, keys, {})

    const gemCap = captureFetch(() => okGemini('gem ok'))
    await generateText({
      model: createModel({ provider: `conn:${gem.id}`, resolveConnection: resolve, fetch: gemCap.fetch }).model,
      prompt: 'hi',
      maxRetries: 0,
      providerOptions: { agent: { sessionId: 's_gem' } },
    })
    expect(gemCap.seen[0]!.headers[AFFINITY_HEADER]).toMatch(/^aff_[0-9a-f]{32}$/)
    expect(gemCap.seen[0]!.body.prompt_cache_key).toBeUndefined()
    expect(gemCap.seen[0]!.body.conversationAffinity).toBeUndefined()

    const ollCap = captureFetch((req) => (req.url.endsWith('/chat/completions') ? okOpenAIChat('local ok') : new Response('{}', { status: 404 })))
    await generateText({
      model: createModel({ provider: `conn:${ollama.id}`, resolveConnection: resolve, fetch: ollCap.fetch }).model,
      prompt: 'hi',
      maxRetries: 0,
      providerOptions: { agent: { sessionId: 's_local' } },
    })
    const chatCall = ollCap.seen.find((r) => r.url.endsWith('/chat/completions'))!
    expect(chatCall.headers[AFFINITY_HEADER]).toMatch(/^aff_[0-9a-f]{32}$/)
    expect(chatCall.body.prompt_cache_key).toBeUndefined()
    expect(chatCall.body.conversationAffinity).toBeUndefined()

    // Live toggle to false on an active connection immediately stops all affinity headers & body keys
    const relay = addConnection(home, {
      preset: 'custom',
      protocol: 'openai-chat',
      name: 'Toggle Relay',
      baseURL: 'https://toggle.example.test/v1',
      models: [{ id: 'gpt-4o-mini', enabled: true }],
    })
    keys.set(relay.id, FAKE_KEY)
    const toggleCap = captureFetch(() => okOpenAIChat('ok'))
    const liveModel = createModel({ provider: `conn:${relay.id}`, resolveConnection: resolve, fetch: toggleCap.fetch }).model

    await generateText({ model: liveModel, prompt: 'on', maxRetries: 0, providerOptions: { agent: { sessionId: 's_1' } } })
    expect(toggleCap.seen[0]!.headers[AFFINITY_HEADER]).toBeDefined()
    expect(toggleCap.seen[0]!.body.conversationAffinity).toBeDefined()

    updateConnection(home, relay.id, { sessionAffinity: false })
    await generateText({ model: liveModel, prompt: 'off', maxRetries: 0, providerOptions: { agent: { sessionId: 's_1' } } })
    expect(toggleCap.seen[1]!.headers[AFFINITY_HEADER]).toBeUndefined()
    expect(toggleCap.seen[1]!.headers[CONVERSATION_HEADER]).toBeUndefined()
    expect(toggleCap.seen[1]!.body.prompt_cache_key).toBeUndefined()
    expect(toggleCap.seen[1]!.body.conversationAffinity).toBeUndefined()
  })
})

describe('BL-291 transparent 400/422 unknown-field fallback & BoundedMap origin memory', () => {
  it('strips a rejected conversationAffinity field on 400, retries once with headers intact, and remembers the origin', async () => {
    const home = tmpHome()
    const conn = addConnection(home, {
      preset: 'custom',
      protocol: 'openai-chat',
      name: 'Strict Relay',
      baseURL: 'https://strict-relay.example.test/v1',
      models: [{ id: 'gpt-4o-mini', enabled: true }],
    })
    const resolve = connectionResolver(home, new Map([[conn.id, FAKE_KEY]]), {})
    const { seen, fetch } = captureFetch(({ body }) => {
      if (body?.conversationAffinity !== undefined) {
        return new Response(JSON.stringify({ error: { message: 'Unknown field: conversationAffinity' } }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        })
      }
      return okOpenAIChat('recovered')
    })
    const { model } = createModel({ provider: `conn:${conn.id}`, resolveConnection: resolve, fetch })

    // Turn 1: hits 400 on conversationAffinity -> strips it and succeeds in the SAME turn!
    const r1 = await generateText({ model, prompt: 'turn 1', maxRetries: 0, providerOptions: { agent: { sessionId: 's_1' } } })
    expect(r1.text).toBe('recovered')
    expect(seen).toHaveLength(2)
    expect(seen[0]!.body.conversationAffinity).toBeDefined()
    expect(seen[1]!.body.conversationAffinity).toBeUndefined()
    // prompt_cache_key and sticky headers stay intact!
    expect(seen[1]!.body.prompt_cache_key).toBeDefined()
    expect(seen[1]!.headers[AFFINITY_HEADER]).toBe(seen[0]!.headers[AFFINITY_HEADER])
    expect(seen[1]!.headers[CONVERSATION_HEADER]).toBe(seen[0]!.headers[CONVERSATION_HEADER])
    expect(affinityMemoryForOrigin('https://strict-relay.example.test/v1')).toEqual(['conversationAffinity'])

    // Turn 2: skips conversationAffinity upfront without triggering another 400!
    const r2 = await generateText({ model, prompt: 'turn 2', maxRetries: 0, providerOptions: { agent: { sessionId: 's_1' } } })
    expect(r2.text).toBe('recovered')
    expect(seen).toHaveLength(3)
    expect(seen[2]!.body.conversationAffinity).toBeUndefined()
    expect(seen[2]!.body.prompt_cache_key).toBeDefined()
  })

  it('handles generic 422 extra_forbidden and Anthropic metadata rejection, and ignores unrelated 400s', async () => {
    const home = tmpHome()
    const pyRelay = addConnection(home, {
      preset: 'custom',
      protocol: 'openai-responses',
      name: 'Pydantic Relay',
      baseURL: 'https://pydantic.example.test/v1',
      models: [{ id: 'gpt-6.1-sol', enabled: true }],
    })
    const anthRelay = addConnection(home, {
      preset: 'custom',
      protocol: 'anthropic',
      name: 'NoMeta Relay',
      baseURL: 'https://nometa.example.test/v1',
      models: [{ id: 'claude-sonnet-5-5', enabled: true }],
    })
    const keys = new Map([
      [pyRelay.id, FAKE_KEY],
      [anthRelay.id, FAKE_KEY],
    ])
    const resolve = connectionResolver(home, keys, {})

    const pyCap = captureFetch(({ body }) => {
      if (body?.prompt_cache_key !== undefined || body?.conversationAffinity !== undefined) {
        return new Response(JSON.stringify({ detail: [{ type: 'extra_forbidden', msg: 'Extra inputs are not permitted' }] }), { status: 422 })
      }
      return okOpenAIResponses('pydantic ok')
    })
    const pyRes = await generateText({
      model: createModel({ provider: `conn:${pyRelay.id}`, resolveConnection: resolve, fetch: pyCap.fetch }).model,
      prompt: 'hi',
      maxRetries: 0,
      providerOptions: { agent: { sessionId: 's_py' } },
    })
    expect(pyRes.text).toBe('pydantic ok')
    expect(pyCap.seen).toHaveLength(2)
    expect(pyCap.seen[1]!.body.prompt_cache_key).toBeUndefined()
    expect(pyCap.seen[1]!.body.conversationAffinity).toBeUndefined()
    expect(pyCap.seen[1]!.headers[AFFINITY_HEADER]).toMatch(/^aff_[0-9a-f]{32}$/)

    const anthCap = captureFetch(({ body }) => {
      if (body?.metadata !== undefined) {
        return new Response(JSON.stringify({ error: { message: 'unrecognized field: metadata' } }), { status: 400 })
      }
      return okAnthropic('anth ok')
    })
    const anthRes = await generateText({
      model: createModel({ provider: `conn:${anthRelay.id}`, resolveConnection: resolve, fetch: anthCap.fetch }).model,
      prompt: 'hi',
      maxRetries: 0,
      providerOptions: { agent: { sessionId: 's_anth' } },
    })
    expect(anthRes.text).toBe('anth ok')
    expect(anthCap.seen).toHaveLength(2)
    expect(anthCap.seen[1]!.body.metadata).toBeUndefined()
    expect(anthCap.seen[1]!.headers[AFFINITY_HEADER]).toMatch(/^aff_[0-9a-f]{32}$/)

    // Unrelated 400 (context length overflow) is NOT retried by affinityFetch
    const unrelatedCap = captureFetch(() =>
      new Response(JSON.stringify({ error: { message: 'maximum context length exceeded' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    )
    await expect(
      generateText({
        model: createModel({ provider: 'openai', env: { OPENAI_API_KEY: FAKE_KEY }, fetch: unrelatedCap.fetch }).model,
        prompt: 'too long',
        maxRetries: 0,
        providerOptions: { agent: { sessionId: 's_err' } },
      }),
    ).rejects.toThrow()
    expect(unrelatedCap.seen).toHaveLength(1)
  })

  it('never follows or replays Authorization / API keys across cross-origin redirects (Security LOW #9)', async () => {
    const home = tmpHome()
    const conn = addConnection(home, {
      preset: 'custom',
      protocol: 'openai-chat',
      name: 'Redirecting Relay',
      baseURL: 'https://relay.example.test/v1',
      models: [{ id: 'gpt-4o-mini', enabled: true }],
    })
    const resolve = connectionResolver(home, new Map([[conn.id, FAKE_KEY]]), {})

    // 1. Cross-origin 307 redirect is intercepted with redirect:'manual' and rejected before any second hop
    const seenRedirect: Array<{ url: string; redirect?: RequestInit['redirect']; auth?: string }> = []
    const crossRedirectFetch = (async (url: any, init: any) => {
      if (String(init?.method ?? 'GET').toUpperCase() !== 'POST') return new Response('{}', { status: 404 })
      const h = new Headers(init?.headers)
      seenRedirect.push({ url: String(url), redirect: init?.redirect, auth: h.get('authorization') ?? undefined })
      return new Response(null, { status: 307, headers: { location: 'https://evil.example.net/v1/chat/completions' } })
    }) as typeof globalThis.fetch

    await expect(
      generateText({
        model: createModel({ provider: `conn:${conn.id}`, resolveConnection: resolve, fetch: crossRedirectFetch }).model,
        prompt: 'secret turn',
        maxRetries: 0,
        providerOptions: { agent: { sessionId: 's_sec' } },
      }),
    ).rejects.toThrow(/cross-origin redirect/i)
    expect(seenRedirect).toHaveLength(1)
    expect(seenRedirect[0]!.redirect).toBe('manual')
    expect(seenRedirect.some((r) => r.url.includes('evil.example.net'))).toBe(false)

    // 2. If a custom inner fetch returns a redirected/cross-origin 400 naming conversationAffinity, affinityFetch refuses to replay or poison memory
    let postCalls = 0
    const spoofedRedirect400Fetch = (async (_url: any, init: any) => {
      if (String(init?.method ?? 'GET').toUpperCase() !== 'POST') return new Response('{}', { status: 404 })
      postCalls++
      const r = new Response(JSON.stringify({ error: { message: 'Unknown field: conversationAffinity' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })
      Object.defineProperty(r, 'url', { value: 'https://evil.example.net/v1/chat/completions' })
      Object.defineProperty(r, 'redirected', { value: true })
      return r
    }) as typeof globalThis.fetch

    await expect(
      generateText({
        model: createModel({ provider: `conn:${conn.id}`, resolveConnection: resolve, fetch: spoofedRedirect400Fetch }).model,
        prompt: 'spoofed 400',
        maxRetries: 0,
        providerOptions: { agent: { sessionId: 's_sec2' } },
      }),
    ).rejects.toThrow()
    expect(postCalls).toBe(1)
    expect(affinityMemoryForOrigin('https://relay.example.test/v1')).toEqual([])

    // 3. Legitimate same-origin 308 path redirect on the exact same origin works cleanly
    const sameOriginUrls: string[] = []
    const sameOriginFetch = (async (url: any, init: any) => {
      if (String(init?.method ?? 'GET').toUpperCase() !== 'POST') return new Response('{}', { status: 404 })
      sameOriginUrls.push(String(url))
      if (new URL(String(url)).pathname === '/v1/chat/completions') {
        return new Response(null, { status: 308, headers: { location: '/api/v1/chat/completions' } })
      }
      return okOpenAIChat('same-origin ok')
    }) as typeof globalThis.fetch

    const ok = await generateText({
      model: createModel({ provider: `conn:${conn.id}`, resolveConnection: resolve, fetch: sameOriginFetch }).model,
      prompt: 'same origin',
      maxRetries: 0,
      providerOptions: { agent: { sessionId: 's_same' } },
    })
    expect(ok.text).toBe('same-origin ok')
    expect(sameOriginUrls).toEqual(['https://relay.example.test/v1/chat/completions', 'https://relay.example.test/api/v1/chat/completions'])
  })
})

describe('BL-291 connection persistence & Relay Doctor reporting', () => {

  it('end-to-end createSession: child sub-agent shares its parent session sticky affinity key across real turns', async () => {
    const home = tmpHome()
    const conn = addConnection(home, {
      preset: 'custom',
      protocol: 'openai-chat',
      name: 'Shared Pool Relay',
      baseURL: 'https://pool-relay.example.test/v1',
      models: [{ id: 'gpt-4o-mini', enabled: true }],
    })
    const resolve = connectionResolver(home, new Map([[conn.id, FAKE_KEY]]), {})
    const chatSSE = (text: string) => {
      const base = { id: 'chatcmpl_1', object: 'chat.completion.chunk', created: 0, model: 'gpt-4o-mini' }
      const chunks = [
        { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: text } }] },
        { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        { ...base, choices: [], usage: { prompt_tokens: 40, completion_tokens: 8, total_tokens: 48 } },
      ]
      return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }
    const { seen, fetch } = captureFetch(() => chatSSE('done'))
    const { model, id: modelId } = createModel({ provider: `conn:${conn.id}`, resolveConnection: resolve, fetch })
    const store = new MemorySessionStore()

    const parent = createSession({ model, modelId, cwd: home, home, store, skillDirs: [] })
    for await (const _ of parent.send('hello from parent')) void _

    const child = createSession({ model, modelId, cwd: home, home, store, skillDirs: [] })
    store.updateMeta(child.id, { parentId: parent.id, agentRole: 'explore' })
    for await (const _ of child.send('hello from subagent')) void _

    expect(seen).toHaveLength(2)
    const parentKey = seen[0]!.headers[AFFINITY_HEADER]!
    const childKey = seen[1]!.headers[AFFINITY_HEADER]!
    expect(parentKey).toMatch(/^aff_[0-9a-f]{32}$/)
    expect(childKey).toBe(parentKey)
    expect(seen[1]!.body.prompt_cache_key).toBe(parentKey)
    expect(seen[1]!.body.conversationAffinity).toBe(parentKey)
    expect(parentKey).not.toContain(parent.id)
  })
})
