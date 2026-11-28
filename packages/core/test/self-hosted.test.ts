// BL-282b: self-hosted model servers (LAN or a public URL) — detection, thinking switches, server probe, compact images
import { generateText } from 'ai'
import { beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  clearServerProbes,
  clearThinkingKnobMemory,
  contextFromModels,
  createModel,
  createSession,
  deployInfo,
  isLoopbackURL,
  isOllamaConnection,
  isQwen3Hybrid,
  isSelfHosted,
  kindFromModels,
  ollamaShowContext,
  probeServer,
  refusedKnobs,
  selfHostedFetch,
  SERVER_WINDOW_CAP,
  serverRoot,
  thinkingKnobMemory,
  vendorOf,
  withKnobsFor,
  withNoThink,
} from '../src'
import { isRemoteSelfHosted } from '../src/provider/connection-model'
import { encodeJpeg } from '../src/context/jpeg-encode'
import { decodePng, encodePng, fitImage } from '../src/context/image-resize'

beforeEach(() => {
  clearServerProbes()
  clearThinkingKnobMemory()
})

describe('BL-282b which connections are self-hosted', () => {
  const custom = (baseURL: string, extra: Record<string, unknown> = {}) => ({ preset: 'custom', protocol: 'openai-chat' as const, baseURL, ...extra })
  it('LAN addresses, local hostnames, plain-HTTP IPs and probed engines are self-hosted; public HTTPS relays are not', () => {
    for (const u of ['http://192.168.1.20:8000/v1', 'http://10.0.0.5/v1', 'http://100.101.1.2:8000/v1', 'http://[fd00::5]:8000/v1', 'http://gpu-box:8000/v1', 'http://gpu.lan:8000/v1', 'http://ai.home.arpa/v1', 'http://srv.intranet/v1'])
      expect(deployInfo(custom(u)), u).toEqual({ selfHosted: true, reason: 'lan' })
    expect(deployInfo(custom('http://203.0.113.7:8000/v1'), 'qwen3-32b')).toEqual({ selfHosted: true, reason: 'custom-endpoint' })
    for (const u of ['https://llm.mycompany.com/v1', 'https://oneapi.example.cn/v1', 'https://relay.example.com/v1']) {
      expect(deployInfo(custom(u), 'qwen3-32b'), u).toEqual({ selfHosted: false, reason: 'cloud-host' })
      expect(deployInfo(custom(u, { serverKind: 'vllm' }), 'qwen3-32b'), `${u} probed`).toEqual({ selfHosted: true, reason: 'custom-endpoint' })
    }
    for (const u of ['https://api.deepseek.com/v1', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'https://openrouter.ai/api/v1', 'https://api.siliconflow.cn/v1', 'https://ark.cn-beijing.volces.com/api/v3', 'https://open.bigmodel.cn/api/paas/v4'])
      expect(deployInfo(custom(u)), u).toEqual({ selfHosted: false, reason: 'cloud-host' })
    expect(deployInfo({ preset: 'ollama', baseURL: 'https://gpu.example.com/v1' }).reason).toBe('local-preset')
    expect(deployInfo({ preset: 'deepseek', protocol: 'openai-chat', baseURL: 'https://proxy.example.com/v1' })).toEqual({ selfHosted: false, reason: 'cloud-preset' })
    expect(deployInfo(custom('https://proxy.example.com/v1', { protocol: 'anthropic' }))).toEqual({ selfHosted: false, reason: 'native-protocol' })
    expect(deployInfo(undefined).selfHosted).toBe(false)
  })
  it('public HTTPS relays stay cloud regardless of model name unless deploy: self-hosted or serverKind is detected', () => {
    const r = custom('https://relay.example.com/v1')
    for (const m of ['gpt-6.1-sol', 'gpt-4o', 'o3-mini', 'claude-sonnet-4', 'gemini-2.5-pro', 'deepseek-chat', 'qwen-max', 'qwen3-max', 'gpt-oss-20b', 'qwen3-32b', 'llama3.1:70b'])
      expect(isSelfHosted(r, m), m).toBe(false)
    expect(deployInfo(r, 'gpt-4o')).toEqual({ selfHosted: false, reason: 'cloud-host' })
    expect(isSelfHosted(custom('https://relay.example.com/v1', { deploy: 'self-hosted' }), 'gpt-4o')).toBe(true)
    expect(isSelfHosted(custom('https://relay.example.com/v1', { serverKind: 'ollama' }), 'qwen3-32b')).toBe(true)
  })
  it('Qwen-style names on LAN or HTTP IP or probed server stay self-hosted; public HTTPS domains and DashScope are cloud', () => {
    const names = ['Qwen3.8-Flash-Next', 'qwen3.5-plus', 'qwen3.5-flash', 'qwen3.5-max', 'Qwen3.5-Plus', 'qwen-max', 'qwen3-max']
    for (const m of names) {
      expect(deployInfo(custom('http://203.0.113.7:8000/v1'), m), m).toEqual({ selfHosted: true, reason: 'custom-endpoint' })
      expect(deployInfo(custom('https://llm.mycompany.com/v1', { serverKind: 'vllm' }), m), m).toEqual({ selfHosted: true, reason: 'custom-endpoint' })
      expect(deployInfo(custom('https://llm.mycompany.com/v1'), m), m).toEqual({ selfHosted: false, reason: 'cloud-host' })
    }
    for (const u of ['http://192.168.1.20:8000/v1', 'http://10.0.0.5/v1', 'http://gpu.lan:8000/v1']) {
      for (const m of names)
        expect(deployInfo(custom(u), m), `${u} ${m}`).toEqual({ selfHosted: true, reason: 'lan' })
    }
    const dash = 'https://dashscope.aliyuncs.com/compatible-mode/v1'
    for (const m of names) {
      expect(deployInfo(custom(dash), m), m).toEqual({ selfHosted: false, reason: 'cloud-host' })
      expect(isSelfHosted(custom(dash), m), m).toBe(false)
    }
  })
  it('the saved choice wins', () => {
    expect(deployInfo(custom('https://api.deepseek.com/v1', { deploy: 'self-hosted' }))).toEqual({ selfHosted: true, reason: 'setting' })
    expect(deployInfo(custom('http://192.168.1.2:8000/v1', { deploy: 'cloud' }))).toEqual({ selfHosted: false, reason: 'setting' })
  })
  it('vendor: self-hosted openai-chat → local, a detected Ollama → ollama, unprobed HTTPS relay → generic', () => {
    expect(vendorOf(custom('https://llm.mycompany.com/v1'))).toBe('generic')
    expect(vendorOf(custom('https://llm.mycompany.com/v1', { deploy: 'self-hosted' }))).toBe('local')
    expect(vendorOf(custom('https://llm.mycompany.com/v1', { serverKind: 'vllm' }))).toBe('local')
    expect(vendorOf(custom('https://llm.mycompany.com/v1', { deploy: 'cloud' }))).toBe('generic')
    expect(vendorOf(custom('https://llm.mycompany.com/v1', { serverKind: 'ollama' }))).toBe('ollama')
    expect(isOllamaConnection(custom('https://llm.mycompany.com/v1', { serverKind: 'ollama' }))).toBe(true)
    expect(isOllamaConnection(custom('http://127.0.0.1:11434/v1', { serverKind: 'vllm' }))).toBe(false)
  })
  it('loopback vs another machine', () => {
    expect(isLoopbackURL('http://localhost:8000/v1')).toBe(true)
    expect(isLoopbackURL('http://127.0.0.1:8000/v1')).toBe(true)
    expect(isLoopbackURL('http://[::1]:8000/v1')).toBe(true)
    expect(isLoopbackURL('http://192.168.1.2:8000/v1')).toBe(false)
    expect(isLoopbackURL('https://llm.mycompany.com/v1')).toBe(false)
  })
})

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } })
/** a fake server: path → JSON body (or a function) */
function fakeServer(routes: Record<string, unknown>) {
  const hits: string[] = []
  const fetch = (async (u: any, init?: any) => {
    const url = new URL(String(u))
    hits.push(`${init?.method ?? 'GET'} ${url.pathname}`)
    const r = routes[url.pathname]
    if (r === undefined) return json({ error: 'not found' }, 404)
    return json(typeof r === 'function' ? (r as any)(init) : r)
  }) as typeof globalThis.fetch
  return { fetch, hits }
}

describe('BL-282b server probe', () => {
  it('parses /v1/models of the common servers', () => {
    expect(kindFromModels({ data: [{ id: 'q', owned_by: 'vllm', max_model_len: 40960 }] })).toBe('vllm')
    expect(kindFromModels({ data: [{ id: 'q', owned_by: 'sglang' }] })).toBe('sglang')
    expect(kindFromModels({ data: [{ id: 'q', owned_by: 'llamacpp' }] })).toBe('llamacpp')
    expect(kindFromModels({ data: [{ id: 'q', owned_by: 'library', object: 'model' }] })).toBe('ollama')
    expect(kindFromModels({ data: [{ id: 'q', owned_by: 'organization_owner' }] })).toBe('lmstudio')
    expect(kindFromModels({ data: [{ id: 'q', owned_by: 'openai' }] })).toBe('unknown')
    expect(kindFromModels('junk')).toBe('unknown')
    expect(contextFromModels({ data: [{ id: 'a', max_model_len: 8192 }, { id: 'q', max_model_len: 40960 }] }, 'q')).toBe(40960)
    expect(contextFromModels({ data: [{ id: 'q', context_length: 32768 }] }, 'q')).toBe(32768)
    expect(contextFromModels({ data: [{ id: 'q' }] }, 'q')).toBeUndefined()
    expect(ollamaShowContext({ parameters: 'temperature 0.6\nnum_ctx                        16384' })).toBe(16384)
    expect(ollamaShowContext({ parameters: 'temperature 0.6' })).toBeUndefined()
    expect(serverRoot('http://h:11434/v1')).toBe('http://h:11434')
  })
  it('vLLM: kind and max_model_len from /v1/models', async () => {
    const { fetch } = fakeServer({ '/v1/models': { data: [{ id: 'Qwen3-32B', owned_by: 'vllm', max_model_len: 40960 }] } })
    expect(await probeServer({ baseURL: 'http://gpu:8000/v1' }, 'Qwen3-32B', { fetch })).toEqual({ kind: 'vllm', contextWindow: 40960, contextSource: 'vllm /v1/models' })
  })
  it('Ollama: the loaded num_ctx from /api/ps, else /api/show', async () => {
    const a = fakeServer({ '/v1/models': { data: [{ id: 'qwen3:32b', owned_by: 'library' }] }, '/api/version': { version: '0.12.0' }, '/api/ps': { models: [{ name: 'qwen3:32b', context_length: 24576 }] } })
    expect(await probeServer({ baseURL: 'http://gpu:11434/v1' }, 'qwen3:32b', { fetch: a.fetch })).toEqual({ kind: 'ollama', contextWindow: 24576, contextSource: 'Ollama /api/ps' })
    const b = fakeServer({ '/v1/models': { data: [{ id: 'qwen3:32b', owned_by: 'library' }] }, '/api/version': { version: '0.12.0' }, '/api/ps': { models: [] }, '/api/show': { parameters: 'num_ctx 16384' } })
    expect(await probeServer({ baseURL: 'http://gpu2:11434/v1' }, 'qwen3:32b', { fetch: b.fetch })).toMatchObject({ kind: 'ollama', contextWindow: 16384, contextSource: 'Ollama /api/show' })
    expect(b.hits).toContain('POST /api/show')
  })
  it('llama.cpp /props and LM Studio /api/v0/models', async () => {
    const a = fakeServer({ '/v1/models': { data: [{ id: 'm.gguf', owned_by: 'llamacpp' }] }, '/props': { default_generation_settings: { n_ctx: 8192 } } })
    expect(await probeServer({ baseURL: 'http://pc:8080/v1' }, 'm.gguf', { fetch: a.fetch })).toEqual({ kind: 'llamacpp', contextWindow: 8192, contextSource: 'llama.cpp /props' })
    const b = fakeServer({ '/v1/models': { data: [{ id: 'qwen3-8b', owned_by: 'organization_owner' }] }, '/api/v0/models': { data: [{ id: 'qwen3-8b', loaded_context_length: 12288, max_context_length: 40960 }] } })
    expect(await probeServer({ baseURL: 'http://pc:1234/v1' }, 'qwen3-8b', { fetch: b.fetch })).toEqual({ kind: 'lmstudio', contextWindow: 12288, contextSource: 'LM Studio /api/v0/models' })
  })
  it('an unreachable server is unknown, cached briefly; the key is sent; fresh re-asks', async () => {
    let n = 0
    const seenAuth: string[] = []
    const fetch = (async (_u: any, init?: any) => {
      n++
      seenAuth.push(init?.headers?.authorization ?? init?.headers?.Authorization ?? '')
      throw new Error('ECONNREFUSED')
    }) as typeof globalThis.fetch
    let t = 1000
    expect(await probeServer({ baseURL: 'http://down:8000/v1', key: 'k-test' }, 'm', { fetch, now: () => t })).toEqual({ kind: 'unknown' })
    const first = n
    await probeServer({ baseURL: 'http://down:8000/v1', key: 'k-test' }, 'm', { fetch, now: () => t })
    expect(n).toBe(first)
    t += 3 * 60_000
    await probeServer({ baseURL: 'http://down:8000/v1', key: 'k-test' }, 'm', { fetch, now: () => t })
    expect(n).toBeGreaterThan(first)
    expect(seenAuth.some((h) => h === 'Bearer k-test')).toBe(true)
  })
})

describe('BL-282b thinking switches', () => {
  const off = { model: 'qwen3-32b', messages: [{ role: 'user', content: 'look' }], chat_template_kwargs: { enable_thinking: false } }
  it('per server kind', () => {
    expect(withKnobsFor('ollama', off)).toMatchObject({ reasoning_effort: 'none', think: false })
    expect(withKnobsFor('ollama', off).chat_template_kwargs).toBeUndefined()
    const v = withKnobsFor('vllm', { ...off, reasoning_effort: 'none' })
    expect(v.chat_template_kwargs).toEqual({ enable_thinking: false })
    expect(v.reasoning_effort).toBeUndefined()
    expect(withKnobsFor(undefined, off)).toMatchObject({ chat_template_kwargs: { enable_thinking: false }, enable_thinking: false, reasoning_effort: 'none' })
    const on = { model: 'q', messages: [] }
    expect(withKnobsFor('unknown', on)).toBe(on)
  })
  it('/no_think and Qwen3 hybrids', () => {
    expect(isQwen3Hybrid('Qwen/Qwen3-32B')).toBe(true)
    expect(isQwen3Hybrid('qwen3:30b-a3b')).toBe(true)
    for (const m of ['Qwen3-30B-A3B-Instruct-2507', 'qwen3-coder-30b', 'Qwen3-235B-A22B-Thinking-2507', 'qwen2.5-72b']) expect(isQwen3Hybrid(m), m).toBe(false)
    expect(withNoThink(off).messages[0].content).toBe('look /no_think')
    expect(withNoThink(withNoThink(off)).messages[0].content).toBe('look /no_think')
    const parts = withNoThink({ messages: [{ role: 'user', content: [{ type: 'text', text: 'a' }] }] })
    expect(parts.messages[0].content.at(-1)).toEqual({ type: 'text', text: '/no_think' })
  })
  it('which knobs an error refuses', () => {
    const b = { chat_template_kwargs: {}, enable_thinking: false, reasoning_effort: 'none' }
    expect(refusedKnobs(b, '{"detail":"reasoning_effort: Input should be low, medium or high"}')).toEqual(['reasoning_effort'])
    expect(refusedKnobs(b, 'Extra inputs are not permitted')).toEqual(['chat_template_kwargs', 'enable_thinking', 'reasoning_effort'])
    expect(refusedKnobs(b, 'model not found')).toEqual([])
  })

  /** a server that refuses some fields with a 400 and records what it got */
  function chatServer(o: { refuse?: string[]; reasoning?: boolean; alwaysFail?: boolean } = {}) {
    const bodies: any[] = []
    const fetch = (async (_u: any, init: any) => {
      const b = JSON.parse(init.body)
      bodies.push(b)
      const bad = (o.refuse ?? []).find((k) => b[k] !== undefined)
      if (bad || o.alwaysFail) return json({ error: { message: bad ? `Unknown parameter: ${bad}` : 'Unknown parameter somewhere' } }, 400)
      const delta = o.reasoning ? { reasoning_content: 'hmm', content: 'ok' } : { content: 'ok' }
      return new Response(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }) as typeof globalThis.fetch
    return { bodies, fetch }
  }
  const post = (f: typeof globalThis.fetch, body: unknown) => f('http://gpu/v1/chat/completions', { method: 'POST', body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, text: await r.text() }))

  it('a 400 naming a switch: retried once without it, remembered for the connection', async () => {
    const s = chatServer({ refuse: ['reasoning_effort'] })
    const f = selfHostedFetch(s.fetch, { key: 'c1', model: 'llama3', kind: () => 'unknown' })
    expect((await post(f, off)).status).toBe(200)
    expect(s.bodies).toHaveLength(2)
    expect(s.bodies[0].reasoning_effort).toBe('none')
    expect(s.bodies[1].reasoning_effort).toBeUndefined()
    expect(s.bodies[1].chat_template_kwargs).toEqual({ enable_thinking: false })
    expect(thinkingKnobMemory('c1').refused).toEqual(['reasoning_effort'])
    await post(f, off)
    expect(s.bodies).toHaveLength(3) // no second 400
    expect(s.bodies[2].reasoning_effort).toBeUndefined()
    expect(thinkingKnobMemory('other').refused).toEqual([])
  })
  it('when the retry fails too, nothing is remembered', async () => {
    const s = chatServer({ alwaysFail: true })
    const f = selfHostedFetch(s.fetch, { key: 'c2', model: 'llama3', kind: () => 'unknown' })
    expect((await post(f, off)).status).toBe(400)
    expect(s.bodies).toHaveLength(2)
    expect(thinkingKnobMemory('c2').refused).toEqual([])
  })
  it('all switches refused on a Qwen3 hybrid → learned over two refusals, then /no_think', async () => {
    const s = chatServer({ refuse: ['chat_template_kwargs', 'enable_thinking', 'reasoning_effort'] })
    const f = selfHostedFetch(s.fetch, { key: 'c3', model: 'qwen3-32b', kind: () => 'unknown' })
    expect((await post(f, off)).status).toBe(400) // one retry only
    expect(s.bodies).toHaveLength(2)
    expect((await post(f, off)).status).toBe(200) // the last switch refused, retried without it
    expect(s.bodies).toHaveLength(4)
    expect(thinkingKnobMemory('c3').refused.sort()).toEqual(['chat_template_kwargs', 'enable_thinking', 'reasoning_effort'])
    const last = s.bodies.at(-1)
    for (const k of ['chat_template_kwargs', 'enable_thinking', 'reasoning_effort']) expect(last[k]).toBeUndefined()
    expect(last.messages[0].content).toBe('look /no_think')
  })
  it('reasoning in the reply marks the switch as ignored; next request adds /no_think', async () => {
    const s = chatServer({ reasoning: true })
    const f = selfHostedFetch(s.fetch, { key: 'c4', model: 'qwen3-32b', kind: () => 'vllm' })
    const r = await post(f, off)
    expect(r.text).toContain('reasoning_content') // passed through unchanged
    expect(s.bodies[0].messages[0].content).toBe('look')
    expect(thinkingKnobMemory('c4').ignored).toBe(true)
    await post(f, off)
    expect(s.bodies[1].messages[0].content).toBe('look /no_think')
    expect(s.bodies[1].chat_template_kwargs).toEqual({ enable_thinking: false })
  })
  it('a thinking-on request and non-chat calls pass through untouched', async () => {
    const s = chatServer()
    const f = selfHostedFetch(s.fetch, { key: 'c5', model: 'qwen3-32b', kind: () => 'unknown' })
    const on = { model: 'qwen3-32b', messages: [{ role: 'user', content: 'hi' }] }
    await post(f, on)
    expect(s.bodies[0]).toEqual(on)
  })
  it('a self-hosted connection model sends the switches its server understands', async () => {
    const bodies: any[] = []
    const fetch = (async (u: any, init?: any) => {
      const url = String(u)
      if (url.endsWith('/models')) return json({ data: [{ id: 'Qwen3-32B', owned_by: 'vllm', max_model_len: 40960 }] })
      if (!init?.body) return json({}, 404)
      bodies.push(JSON.parse(init.body))
      return json({ id: 'x', object: 'chat.completion', created: 0, model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })
    }) as typeof globalThis.fetch
    const resolveConnection = () => ({ id: 'cg', name: 'GPU', preset: 'custom', protocol: 'openai-chat' as const, baseURL: 'https://gpu.example.com/v1', enabled: true, models: ['Qwen3-32B'], keySource: 'none' as const })
    const m = createModel({ provider: 'conn:cg', resolveConnection, fetch })
    expect(isRemoteSelfHosted(m.model)).toBe(false) // unprobed HTTPS domain starts as cloud
    await (m.model as any).serverReady()
    expect(isRemoteSelfHosted(m.model)).toBe(true) // promoted once vLLM is detected
    expect((m.model as any).serverKind).toBe('vllm')
    expect((m.model as any).serverContext).toBe(40960)
    await generateText({ model: m.model, prompt: 'hi', maxRetries: 0, providerOptions: { agent: { thinking: 'off' } } })
    expect(bodies.at(-1).chat_template_kwargs).toEqual({ enable_thinking: false })
    expect(bodies.at(-1).reasoning_effort).toBeUndefined()
    expect(bodies.at(-1).agent).toBeUndefined()
  })
})

describe('BL-282b context length from the server', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'self-hosted-'))
  const sse = (text: string) =>
    new Response(
      [
        { id: 'x', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta: { content: text }, finish_reason: null }] },
        { id: 'x', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 } },
      ]
        .map((c) => `data: ${JSON.stringify(c)}\n\n`)
        .join('') + 'data: [DONE]\n\n',
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    )
  const model = (maxLen: number, baseURL = 'https://gpu.example.com/v1') => {
    const fetch = (async (u: any, init?: any) => (String(u).endsWith('/models') ? json({ data: [{ id: 'Qwen3-32B', owned_by: 'vllm', max_model_len: maxLen }] }) : init?.body ? sse('ok') : json({}, 404))) as typeof globalThis.fetch
    const resolveConnection = () => ({ id: 'cw', name: 'GPU', preset: 'custom', protocol: 'openai-chat' as const, baseURL, enabled: true, models: ['Qwen3-32B'], keySource: 'none' as const })
    return createModel({ provider: 'conn:cw', resolveConnection, fetch }).model
  }
  const turn = async (s: ReturnType<typeof createSession>) => {
    for await (const _ of s.send('hi')) void _
  }
  it('the window follows the server, capped; a saved length wins', async () => {
    const a = createSession({ model: model(40960), cwd: dir, home: dir, skillDirs: [] })
    await turn(a)
    expect(a.contextUsage().window).toBe(40960)
    clearServerProbes()
    const b = createSession({ model: model(1_000_000), cwd: dir, home: dir, skillDirs: [] })
    await turn(b)
    expect(b.contextUsage().window).toBe(SERVER_WINDOW_CAP)
    clearServerProbes()
    const c = createSession({ model: model(40960), cwd: dir, home: dir, skillDirs: [], localModels: { contextWindow: 65_536 } })
    await turn(c)
    expect(c.contextUsage().window).toBe(65_536)
  })
})

describe('BL-282b JPEG for images sent over the network', () => {
  /** a photo-like RGB picture: smooth gradients plus noise (PNG compresses it badly) */
  const photo = (w: number, h: number) => {
    const px = new Uint8Array(w * h * 3)
    let seed = 7
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 24) - 12
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 3
        px[i] = Math.max(0, Math.min(255, ((x * 255) / w + rnd()) | 0))
        px[i + 1] = Math.max(0, Math.min(255, ((y * 255) / h + rnd()) | 0))
        px[i + 2] = Math.max(0, Math.min(255, (128 + 60 * Math.sin(x / 17) + rnd()) | 0))
      }
    return { width: w, height: h, channels: 3 as const, pixels: px }
  }
  it('encodes a baseline JPEG with the right size', () => {
    const j = encodeJpeg(photo(37, 21), 90)
    expect(j.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]))
    expect(j.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]))
    const sof = j.indexOf(Buffer.from([0xff, 0xc0]))
    expect(sof).toBeGreaterThan(0)
    expect(j.readUInt16BE(sof + 5)).toBe(21)
    expect(j.readUInt16BE(sof + 7)).toBe(37)
    // RGBA is composited over white
    const rgba = { width: 8, height: 8, channels: 4 as const, pixels: new Uint8Array(8 * 8 * 4) }
    expect(encodeJpeg(rgba).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]))
  })
  it('compact: a photo-like screenshot goes out as a smaller JPEG; without compact it stays PNG', () => {
    const png = encodePng(photo(1200, 800))
    expect(png.length).toBeGreaterThan(256 * 1024)
    const plain = fitImage(png, 'image/png', 2560 * 1440)
    expect(plain).toMatchObject({ mediaType: 'image/png', resized: false })
    const c = fitImage(png, 'image/png', 2560 * 1440, { compact: true })
    expect(c.mediaType).toBe('image/jpeg')
    expect(c.data.length).toBeLessThan(png.length * 0.7)
    expect([c.width, c.height]).toEqual([1200, 800])
    const small = fitImage(png, 'image/png', 600 * 400, { compact: true })
    expect(small.mediaType).toBe('image/jpeg')
    expect(small.width * small.height).toBeLessThanOrEqual(600 * 400)
  })
  it('compact: a flat chart stays PNG', () => {
    const w = 1600
    const h = 1000
    const px = new Uint8Array(w * h * 3).fill(255)
    for (let x = 0; x < w; x++) {
      const y = (h / 2 + Math.sin(x / 50) * 200) | 0
      for (let d = -1; d <= 1; d++) px.set([220, 30, 30], ((y + d) * w + x) * 3)
    }
    const png = encodePng({ width: w, height: h, channels: 3, pixels: px })
    const r = fitImage(png, 'image/png', 800 * 500, { compact: true })
    expect(r.mediaType).toBe('image/png')
    expect(decodePng(r.data)!.width).toBe(r.width)
  })
})
