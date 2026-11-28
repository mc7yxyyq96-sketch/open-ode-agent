import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { generateText } from 'ai'
import { describe, expect, it } from 'vitest'
import {
  addConnection,
  builtinConnectionEnv,
  connectionResolver,
  createModel,
  defaultModelFor,
  isConnectionProvider,
  isProviderId,
  MissingApiKeyError,
  modelResolver,
  updateConnection,
  type ConnectionProtocol,
} from '../src'

const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'conn-model-'))
const FAKE = 'sk-test-2222222222efgh'
const ENV_KEY = 'sk-env-should-not-leak-0000'

/** records the first model request, then fails it (no network) */
function recorder() {
  const seen: { url: string; headers: Record<string, string>; body: any }[] = []
  const fetch = (async (url: any, init: any) => {
    const h: Record<string, string> = {}
    new Headers(init?.headers).forEach((v, k) => (h[k] = v))
    seen.push({ url: String(url), headers: h, body: init?.body ? JSON.parse(init.body) : undefined })
    return new Response(JSON.stringify({ error: { message: 'stop here' } }), { status: 400, headers: { 'content-type': 'application/json' } })
  }) as typeof globalThis.fetch
  return { seen, fetch }
}

describe('BL-050b conn:<id> models', () => {
  it('provider ids', () => {
    expect(isConnectionProvider('conn:c_ab12')).toBe(true)
    expect(isConnectionProvider('conn:')).toBe(false)
    expect(isConnectionProvider('conn:../x')).toBe(false)
    expect(isProviderId('deepseek')).toBe(true)
    expect(isProviderId('nope')).toBe(false)
  })

  const cases: [string, ConnectionProtocol, string, string, (h: Record<string, string>) => void][] = [
    ['kimi', 'openai-chat', 'kimi-k2', '/v1/chat/completions', (h) => expect(h.authorization).toBe(`Bearer ${FAKE}`)],
    ['custom', 'openai-responses', 'gpt-x', '/v1/responses', (h) => expect(h.authorization).toBe(`Bearer ${FAKE}`)],
    ['custom', 'anthropic', 'claude-x', '/v1/messages', (h) => expect(h['x-api-key']).toBe(FAKE)],
    ['gemini', 'gemini', 'gemini-3.8-flash', '/v1beta/models/gemini-3.8-flash:generateContent', (h) => expect(h['x-goog-api-key']).toBe(FAKE)],
  ]
  for (const [preset, protocol, model, pathEnd, checkAuth] of cases) {
    it(`${protocol}: calls the connection's base URL with its key (and never a vendor env key)`, async () => {
      const home = tmpHome()
      const base = protocol === 'gemini' ? 'http://proxy.example.test/v1beta' : 'http://proxy.example.test/v1'
      const c = addConnection(home, { preset, protocol, baseURL: base, name: `T ${protocol}`, models: [{ id: model, enabled: true }] })
      const env = { OPENAI_API_KEY: ENV_KEY, ANTHROPIC_API_KEY: ENV_KEY, GOOGLE_GENERATIVE_AI_API_KEY: ENV_KEY }
      const resolve = connectionResolver(home, new Map([[c.id, FAKE]]), env)
      const { seen, fetch } = recorder()
      const m = createModel({ provider: `conn:${c.id}`, env, resolveConnection: resolve, fetch })
      expect(m.id).toBe(`conn:${c.id}/${model}`)
      await expect(generateText({ model: m.model, prompt: 'hi', maxRetries: 0 })).rejects.toThrow()
      expect(seen).toHaveLength(1)
      expect(seen[0]!.url.startsWith('http://proxy.example.test/')).toBe(true)
      expect(new URL(seen[0]!.url).pathname).toBe(pathEnd)
      checkAuth(seen[0]!.headers)
      expect(JSON.stringify(seen[0]!.headers)).not.toContain(ENV_KEY)
    })
  }

  it('explains missing keys, turned-off connections, no models and removed connections', () => {
    const home = tmpHome()
    const c = addConnection(home, { preset: 'kimi' })
    const env = {}
    const resolve = connectionResolver(home, new Map(), env)
    expect(() => createModel({ provider: `conn:${c.id}`, env, resolveConnection: resolve })).toThrow(MissingApiKeyError)
    expect(() => createModel({ provider: `conn:${c.id}`, env, resolveConnection: resolve })).toThrow(/MOONSHOT_API_KEY/)
    // the key from the connection's env var works
    const withEnv = connectionResolver(home, undefined, { MOONSHOT_API_KEY: FAKE })
    expect(createModel({ provider: `conn:${c.id}`, resolveConnection: withEnv }).id).toBe(`conn:${c.id}/kimi-k3.1-pro`)
    expect(defaultModelFor(`conn:${c.id}`, withEnv)).toBe('kimi-k3.1-pro')
    updateConnection(home, c.id, { models: [{ id: 'kimi-k3.1-pro', enabled: false }] })
    expect(() => createModel({ provider: `conn:${c.id}`, resolveConnection: withEnv })).toThrow(/no enabled models/)
    updateConnection(home, c.id, { enabled: false })
    expect(() => createModel({ provider: `conn:${c.id}`, resolveConnection: withEnv })).toThrow(/turned off/)
    expect(() => createModel({ provider: 'conn:c_gone', resolveConnection: withEnv })).toThrow(/No saved connection/)
    // a local server needs no key
    const o = addConnection(home, { preset: 'ollama', models: [{ id: 'qwen3:8b', enabled: true }] })
    expect(createModel({ provider: `conn:${o.id}`, resolveConnection: resolve }).id).toBe(`conn:${o.id}/qwen3:8b`)
  })

  it('sub-agent model ids can name a connection', () => {
    const home = tmpHome()
    const o = addConnection(home, { preset: 'ollama', models: [{ id: 'llama3', enabled: true }] })
    const resolve = connectionResolver(home, undefined, {})
    const made: string[] = []
    const r = modelResolver({ provider: 'mock', resolveConnection: resolve }, (opt) => (made.push(`${opt.provider}/${opt.model}`), createModel(opt)))
    expect(r(`conn:${o.id}/llama3`).id).toBe(`conn:${o.id}/llama3`)
    expect(made).toEqual([`conn:${o.id}/llama3`])
  })

  it('a built-in connection with another base URL sets *_BASE_URL (env wins), plus its stored key', () => {
    const home = tmpHome()
    const ds = addConnection(home, { preset: 'deepseek', baseURL: 'https://ds-proxy.example.test/v1/' })
    addConnection(home, { preset: 'openai' }) // default URL: nothing to add
    const keys = new Map([[ds.id, FAKE]])
    expect(builtinConnectionEnv(home, keys, {})).toEqual({ DEEPSEEK_API_KEY: FAKE, DEEPSEEK_BASE_URL: 'https://ds-proxy.example.test/v1' })
    expect(builtinConnectionEnv(home, keys, { DEEPSEEK_BASE_URL: 'https://mine', DEEPSEEK_API_KEY: 'x' })).toEqual({})
    updateConnection(home, ds.id, { enabled: false })
    expect(builtinConnectionEnv(home, keys, {})).toEqual({})
  })

  it('a built-in connection whose key is in its own variable (agent connections key … --env) lends it to the vendor variable', () => {
    const home = tmpHome()
    const ds = addConnection(home, { preset: 'deepseek', keyEnv: 'MY_DS_KEY' })
    expect(builtinConnectionEnv(home, undefined, { MY_DS_KEY: FAKE })).toEqual({ DEEPSEEK_API_KEY: FAKE })
    expect(builtinConnectionEnv(home, undefined, { MY_DS_KEY: FAKE, DEEPSEEK_API_KEY: 'x' })).toEqual({}) // env wins
    expect(builtinConnectionEnv(home, new Map([[ds.id, 'sk-stored']]), { MY_DS_KEY: FAKE })).toEqual({ DEEPSEEK_API_KEY: 'sk-stored' }) // a stored key first
    expect(builtinConnectionEnv(home, undefined, {})).toEqual({})
    updateConnection(home, ds.id, { enabled: false })
    expect(builtinConnectionEnv(home, undefined, { MY_DS_KEY: FAKE })).toEqual({})
  })

  it('the built-in DeepSeek provider uses that base URL', async () => {
    const { seen, fetch } = recorder()
    const m = createModel({ provider: 'deepseek', env: { DEEPSEEK_API_KEY: FAKE, DEEPSEEK_BASE_URL: 'https://ds-proxy.example.test/v1' }, fetch })
    await expect(generateText({ model: m.model, prompt: 'hi', maxRetries: 0 })).rejects.toThrow()
    expect(seen[0]!.url).toBe('https://ds-proxy.example.test/v1/chat/completions')
  })

  it('respects non-default protocol on built-in presets and does not cross-wire multiple connections', async () => {
    const home = tmpHome()
    // Connection 1 has no key; Connection 2 has a stored key, custom baseURL, and openai-chat protocol on the anthropic preset
    addConnection(home, { preset: 'anthropic', name: 'Anthropic Unconfigured' })
    const relay = addConnection(home, {
      preset: 'anthropic',
      name: 'Anthropic Relay',
      protocol: 'openai-chat',
      baseURL: 'https://newapi.example.test/v1',
    })
    const keys = new Map([[relay.id, FAKE]])
    const env = builtinConnectionEnv(home, keys, {})
    expect(env).toEqual({
      ANTHROPIC_API_KEY: FAKE,
      ANTHROPIC_BASE_URL: 'https://newapi.example.test/v1',
      ANTHROPIC_PROTOCOL: 'openai-chat',
    })
    const { seen, fetch } = recorder()
    const m = createModel({ provider: 'anthropic', model: 'claude-sonnet-5-5', env, fetch })
    expect(m.id).toBe('anthropic/claude-sonnet-5-5')
    await expect(generateText({ model: m.model, prompt: 'hi', maxRetries: 0 })).rejects.toThrow()
    expect(seen[0]!.url).toBe('https://newapi.example.test/v1/chat/completions')
    expect(seen[0]!.headers.authorization).toBe(`Bearer ${FAKE}`)
    expect(seen[0]!.headers['x-api-key']).toBeUndefined()
  })

  it('appends /v1 for bare-origin Anthropic baseURLs while preserving explicit non-empty paths', async () => {
    const { seen, fetch } = recorder()
    const bare = createModel({ provider: 'anthropic', model: 'claude-sonnet-5-5', baseURL: 'https://relay.example.com', env: { ANTHROPIC_API_KEY: FAKE }, fetch })
    await expect(generateText({ model: bare.model, prompt: 'hi', maxRetries: 0 })).rejects.toThrow()
    expect(seen[0]!.url).toBe('https://relay.example.com/v1/messages')

    const home = tmpHome()
    const connBare = addConnection(home, { preset: 'custom', protocol: 'anthropic', name: 'CustomRelay', baseURL: 'https://relay.example.com/', models: [{ id: 'claude-sonnet-5-5', enabled: true }] })
    const connSub = addConnection(home, { preset: 'custom', protocol: 'anthropic', name: 'SubPath', baseURL: 'https://relay.example.com/api', models: [{ id: 'claude-sonnet-5-5', enabled: true }] })
    const resolve = connectionResolver(home, new Map([[connBare.id, FAKE], [connSub.id, FAKE]]), {})
    await expect(generateText({ model: createModel({ provider: `conn:${connBare.id}`, resolveConnection: resolve, fetch }).model, prompt: 'hi', maxRetries: 0 })).rejects.toThrow()
    expect(seen[1]!.url).toBe('https://relay.example.com/v1/messages')
    await expect(generateText({ model: createModel({ provider: `conn:${connSub.id}`, resolveConnection: resolve, fetch }).model, prompt: 'hi', maxRetries: 0 })).rejects.toThrow()
    expect(seen[2]!.url).toBe('https://relay.example.com/api/messages')
  })
})
