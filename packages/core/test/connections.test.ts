import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  addConnection,
  applyRefresh,
  builtinKeyEnv,
  ConnectionError,
  connectionKey,
  connectionsPath,
  isValidModelId,
  keyHint,
  listConnections,
  mergeModels,
  migrateModelList,
  modelsRequest,
  normalizeBaseURL,
  parseModelList,
  presetById,
  probeConnection,
  PROVIDER_PRESETS,
  removeConnection,
  rewriteModelId,
  updateConnection,
} from '../src'

const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'conn-home-'))
const FAKE = 'sk-test-0000000000abcd'

describe('BL-050a provider presets', () => {
  it('covers the required vendors with valid base URLs', () => {
    for (const id of ['openai', 'anthropic', 'gemini', 'deepseek', 'qwen', 'glm', 'kimi', 'minimax', 'openrouter', 'ollama', 'lmstudio']) expect(presetById(id), id).toBeTruthy()
    expect(presetById('minimax')!.models).toEqual(['MiniMax-M3.1-Flash', 'MiniMax-M3'])
    for (const p of PROVIDER_PRESETS) if (p.id !== 'custom') expect(normalizeBaseURL(p.baseURL), p.id).toBe(p.baseURL)
    expect(presetById('ollama')!.local).toBe(true)
  })
  it('normalizes base URLs and rejects credentials / non-http', () => {
    expect(normalizeBaseURL(' https://x.dev/v1/ ')).toBe('https://x.dev/v1')
    expect(normalizeBaseURL('ftp://x.dev')).toBeUndefined()
    expect(normalizeBaseURL('https://u:p@x.dev')).toBeUndefined()
    expect(normalizeBaseURL('nope')).toBeUndefined()
  })
  it('builds model requests per protocol and parses each list shape', () => {
    expect(modelsRequest('openai-chat', 'https://a/v1/', 'k')).toEqual({ url: 'https://a/v1/models', headers: { authorization: 'Bearer k' } })
    expect(modelsRequest('anthropic', 'https://a/v1', 'k').headers['x-api-key']).toBe('k')
    expect(modelsRequest('gemini', 'https://g', 'k').headers['x-goog-api-key']).toBe('k')
    expect(modelsRequest('openai-chat', 'http://localhost:11434/v1').headers).toEqual({})
    expect(parseModelList('openai-chat', { data: [{ id: 'b' }, { id: 'a' }, { id: 'a' }] })).toEqual(['a', 'b'])
    expect(parseModelList('gemini', { models: [{ name: 'models/gemini-x', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }] })).toEqual(['gemini-x'])
    expect(parseModelList('openai-chat', { models: [{ model: 'llama3:8b' }] })).toEqual(['llama3:8b'])
    expect(parseModelList('openai-chat', 'junk')).toEqual([])
  })
  it('key hints show at most the last 4 characters', () => {
    expect(keyHint(FAKE)).toBe('••••abcd')
    expect(keyHint('short')).toBe('••••')
  })
})

describe('BL-050a connection store', () => {
  it('adds, renames, toggles models, refreshes and removes; the file never holds keys', () => {
    const home = tmpHome()
    const a = addConnection(home, { preset: 'kimi' })
    expect(a).toMatchObject({ name: 'Kimi (Moonshot)', protocol: 'openai-chat', keyEnv: 'MOONSHOT_API_KEY', enabled: true })
    expect(a.models.every((m) => m.enabled)).toBe(true)
    const b = addConnection(home, { preset: 'kimi' })
    expect(b.name).toBe('Kimi (Moonshot) 2')
    expect(() => updateConnection(home, b.id, { name: 'kimi (moonshot)' })).toThrow(/already exists/)
    expect(() => updateConnection(home, b.id, { baseURL: 'file:///etc' })).toThrow(/base URL/)
    expect(() => updateConnection(home, b.id, { keyEnv: 'lower' })).toThrow(/key variable/)
    expect(() => addConnection(home, { preset: 'nope' })).toThrow(/unknown preset/)
    const u = updateConnection(home, a.id, { name: 'Moonshot', models: [{ id: 'kimi-k3', enabled: false }] })
    expect(u.models).toEqual([{ id: 'kimi-k3', enabled: false }])
    // retired ids the endpoint still lists (kimi-latest, kimi-k2-*) never show up
    const r = applyRefresh(home, a.id, ['kimi-k3', 'kimi-k3.1-pro', 'kimi-latest', 'kimi-k2-0905-preview'])
    expect(r.added).toEqual(['kimi-k3.1-pro'])
    expect(r.connection.models).toEqual([
      { id: 'kimi-k3', enabled: false },
      { id: 'kimi-k3.1-pro', enabled: false },
    ])
    expect(r.connection.refreshedAt).toBeTruthy()
    removeConnection(home, b.id)
    expect(listConnections(home).map((c) => c.name)).toEqual(['Moonshot'])
    expect(() => removeConnection(home, b.id)).toThrow(/no connection/)
    expect(fs.readFileSync(connectionsPath(home), 'utf8')).not.toMatch(/sk-/)
    if (process.platform !== 'win32') expect(fs.statSync(connectionsPath(home)).mode & 0o777).toBe(0o600)
  })
  it('merges refreshed models: first refresh enables all, later ones add new models disabled', () => {
    expect(mergeModels([], ['a', 'b'])).toEqual([
      { id: 'a', enabled: true },
      { id: 'b', enabled: true },
    ])
    expect(mergeModels([{ id: 'mine', enabled: true }], ['a'])).toEqual([
      { id: 'a', enabled: false },
      { id: 'mine', enabled: true },
    ])
  })
  it('resolves the key source and feeds stored keys to built-in providers only', () => {
    const home = tmpHome()
    const ds = addConnection(home, { preset: 'deepseek' })
    const qw = addConnection(home, { preset: 'qwen' })
    const ol = addConnection(home, { preset: 'ollama' })
    const keys = new Map([[ds.id, FAKE], [qw.id, FAKE]])
    expect(connectionKey(ds, keys, {}).source).toBe('stored')
    expect(connectionKey(qw, undefined, { DASHSCOPE_API_KEY: 'x' }).source).toBe('env')
    expect(connectionKey(qw, undefined, {}).source).toBe('missing')
    expect(connectionKey(ol, undefined, {}).source).toBe('none')
    expect(builtinKeyEnv(home, keys)).toEqual({ DEEPSEEK_API_KEY: FAKE })
    updateConnection(home, ds.id, { enabled: false })
    expect(builtinKeyEnv(home, keys)).toEqual({})
  })
  it('probes the model list with a fake fetch; errors carry hints, never the key', async () => {
    let seen: any
    const ok = (async (url: any, init: any) => ((seen = { url, init }), new Response(JSON.stringify({ data: [{ id: 'm1' }] }), { status: 200 }))) as typeof fetch
    const r = await probeConnection({ protocol: 'openai-chat', baseURL: 'https://api.example.test/v1' }, FAKE, { fetch: ok })
    expect(r).toMatchObject({ ok: true, models: ['m1'], status: 200 })
    expect(seen.url).toBe('https://api.example.test/v1/models')
    expect(seen.init.headers.authorization).toBe(`Bearer ${FAKE}`)
    const denied = (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch
    const d = await probeConnection({ protocol: 'openai-chat', baseURL: 'https://api.example.test/v1' }, FAKE, { fetch: denied })
    expect(d).toMatchObject({ ok: false, status: 401, error: 'the key was rejected' })
    const down = (async () => {
      throw Object.assign(new Error(`boom ${FAKE}`), { cause: { code: 'ECONNREFUSED' } })
    }) as unknown as typeof fetch
    const e = await probeConnection({ protocol: 'openai-chat', baseURL: 'http://localhost:9/v1' }, FAKE, { fetch: down })
    expect(e.error).toBe('could not reach localhost:9 (ECONNREFUSED)')
    expect(JSON.stringify([d, e])).not.toContain(FAKE)
    expect([d.kind, e.kind]).toEqual(['auth', 'unreachable'])
  })
  it('BL-273c: a web page, non-JSON answer, 404, timeout and empty list are told apart', async () => {
    const c = { protocol: 'openai-chat' as const, baseURL: 'https://api.example.test' }
    const page = (async () => new Response('<!doctype html><title>console</title>', { status: 200, headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch
    expect(await probeConnection(c, FAKE, { fetch: page })).toMatchObject({ ok: false, kind: 'html', status: 200 })
    const sneaky = (async () => new Response('<html><body>login</body></html>', { status: 200 })) as unknown as typeof fetch
    expect(await probeConnection(c, FAKE, { fetch: sneaky })).toMatchObject({ ok: false, kind: 'html' })
    const text = (async () => new Response('OK', { status: 200 })) as unknown as typeof fetch
    expect(await probeConnection(c, FAKE, { fetch: text })).toMatchObject({ ok: false, kind: 'not-json' })
    const nf = (async () => new Response('', { status: 404 })) as unknown as typeof fetch
    expect(await probeConnection(c, FAKE, { fetch: nf })).toMatchObject({ ok: false, kind: 'not-found' })
    const s500 = (async () => new Response('', { status: 502 })) as unknown as typeof fetch
    expect(await probeConnection(c, FAKE, { fetch: s500 })).toMatchObject({ ok: false, kind: 'http', error: 'HTTP 502' })
    const empty = (async () => new Response(JSON.stringify({ data: [] }), { status: 200 })) as unknown as typeof fetch
    expect(await probeConnection(c, FAKE, { fetch: empty })).toMatchObject({ ok: true, models: [], kind: 'empty' })
    const slow = ((_u: any, init: any) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' }))))) as unknown as typeof fetch
    expect(await probeConnection(c, FAKE, { fetch: slow, timeoutMs: 20 })).toMatchObject({ ok: false, kind: 'timeout' })
  })
})

describe('BL-MINIMAX-M3 retired MiniMax models', () => {
  it('rewrites MiniMax-M2 family ids to MiniMax-M3.1-Flash', () => {
    expect(rewriteModelId('MiniMax-M2')).toBe('MiniMax-M3.1-Flash')
    expect(rewriteModelId('MiniMax-M2.7-highspeed')).toBe('MiniMax-M3.1-Flash')
    expect(rewriteModelId('MiniMax-M3')).toBe('MiniMax-M3')
  })
  it('migrates a saved MiniMax-M2 list onto current preset models', () => {
    const r = migrateModelList([{ id: 'MiniMax-M2', enabled: true }], 'minimax')
    expect(r.changed).toBe(true)
    expect(r.models).toEqual([
      { id: 'MiniMax-M3.1-Flash', enabled: true },
      { id: 'MiniMax-M3', enabled: true },
    ])
    expect(migrateModelList([{ id: 'MiniMax-M3.1-Flash', enabled: true }], 'minimax').changed).toBe(false)
  })
  it('rewrites MiniMax-M2 on disk the next time connections are listed', () => {
    const home = tmpHome()
    const c = addConnection(home, { preset: 'minimax', models: [{ id: 'MiniMax-M2', enabled: true }] })
    // bypass addConnection's clean path: write the retired id as an older client would have
    const file = connectionsPath(home)
    const j = JSON.parse(fs.readFileSync(file, 'utf8'))
    j.connections[0].models = [{ id: 'MiniMax-M2', enabled: true }]
    fs.writeFileSync(file, JSON.stringify(j, null, 2) + '\n')
    const listed = listConnections(home)
    expect(listed[0]!.models.map((m) => m.id)).toEqual(['MiniMax-M3.1-Flash', 'MiniMax-M3'])
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).connections[0].models.map((m: any) => m.id)).toEqual([
      'MiniMax-M3.1-Flash',
      'MiniMax-M3',
    ])
    expect(c.preset).toBe('minimax')
  })
  it('drops a retired MiniMax id after refresh when the replacement is listed', () => {
    expect(mergeModels([{ id: 'MiniMax-M2', enabled: true }], ['MiniMax-M3.1-Flash', 'MiniMax-M3'])).toEqual([
      { id: 'MiniMax-M3.1-Flash', enabled: true },
      { id: 'MiniMax-M3', enabled: false },
    ])
  })
  it('new MiniMax connections default to the current models', () => {
    const home = tmpHome()
    const c = addConnection(home, { preset: 'minimax' })
    expect(c.models.map((m) => m.id)).toEqual(['MiniMax-M3.1-Flash', 'MiniMax-M3'])
  })
})

describe('third-party relay model id validation & discovery resilience', () => {
  it('isValidModelId accepts standard vendor/relay/local ids and rejects wildcards, whitespace, control chars and overly long ids', () => {
    for (const ok of [
      'claude-sonnet-4-5-20250929',
      'gpt-4o-mini',
      'gemini-2.5-flash-thinking',
      'anthropic/claude-sonnet-5.5:beta',
      'llama3.2:latest',
      'claude-3-5-sonnet-v2@20241022',
      'Qwen/Qwen2.5-72B-Instruct+awq',
      'MiniMax_M3.1-Flash',
      'a'.repeat(160),
    ]) {
      expect(isValidModelId(ok), ok).toBe(true)
    }
    for (const bad of [
      '',
      ' ',
      ' claude-sonnet-4-5',
      'claude-sonnet-4-5 ',
      '*',
      'gemini-2.5-flash-thinking-*',
      'claude-*',
      'bad id',
      'bad id!',
      'a\nb',
      'a\rb',
      'a\0b',
      'a\tb',
      '"gpt-4o"',
      '<script>',
      'x'.repeat(161),
      null,
      undefined,
      123,
    ]) {
      expect(isValidModelId(bad), String(bad)).toBe(false)
    }
  })

  it('parseModelList filters wildcard/invalid entries while keeping valid models (including trimmed ids)', () => {
    expect(
      parseModelList('anthropic', {
        data: [
          { id: 'claude-sonnet-4-5-20250929' },
          { id: '  claude-opus-4-5  ' },
          { id: 'gemini-2.5-flash-thinking-*' },
          { id: 'claude-*' },
          { id: '' },
          { id: '   ' },
          { id: 'bad model' },
          { id: 'line\nbreak' },
          { id: 'x'.repeat(161) },
          { id: 'anthropic/claude-haiku-4-5:free' },
          { id: 'claude-opus-4-5' },
        ],
      }),
    ).toEqual(['anthropic/claude-haiku-4-5:free', 'claude-opus-4-5', 'claude-sonnet-4-5-20250929'])

    expect(
      parseModelList('gemini', {
        models: [
          { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-2.5-flash-thinking-*', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/  gemini-3.8-flash  ', supportedGenerationMethods: ['generateContent'] },
        ],
      }),
    ).toEqual(['gemini-2.5-flash', 'gemini-3.8-flash'])

    expect(
      parseModelList('openai-chat', {
        models: [{ model: 'llama3:8b' }, { model: 'bad * wildcard' }, { name: ' qwen3:30b ' }],
      }),
    ).toEqual(['llama3:8b', 'qwen3:30b'])

    expect(parseModelList('openai-chat', [{ id: 'gpt-4o' }, { id: 'gpt-*' }, { id: '  o3-mini  ' }])).toEqual(['gpt-4o', 'o3-mini'])
    expect(parseModelList('anthropic', { data: [{ id: 'gemini-2.5-flash-thinking-*' }, { id: ' ' }] })).toEqual([])
  })

  it('probeConnection filters wildcard/invalid entries, handles all-invalid lists as empty, supports Anthropic pagination and non-official Bearer fallback', async () => {
    // Mixed valid + wildcard
    const mixedFetch = (async () =>
      new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-4-5' }, { id: 'gemini-2.5-flash-thinking-*' }, { id: '  gpt-4o  ' }] }), {
        status: 200,
      })) as unknown as typeof fetch
    const mixed = await probeConnection({ protocol: 'anthropic', baseURL: 'https://api.modelsell.cc/v1' }, FAKE, { fetch: mixedFetch })
    expect(mixed).toMatchObject({ ok: true, models: ['claude-sonnet-4-5', 'gpt-4o'], status: 200 })
    expect(mixed.kind).toBeUndefined()

    // Only invalid entries -> clean empty result
    const onlyBadFetch = (async () =>
      new Response(JSON.stringify({ data: [{ id: 'gemini-2.5-flash-thinking-*' }, { id: 'claude-*' }, { id: 'bad id' }] }), {
        status: 200,
      })) as unknown as typeof fetch
    const onlyBad = await probeConnection({ protocol: 'anthropic', baseURL: 'https://api.modelsell.cc/v1' }, FAKE, { fetch: onlyBadFetch })
    expect(onlyBad).toMatchObject({ ok: true, models: [], kind: 'empty', status: 200 })

    // Anthropic pagination (`has_more` + `last_id`)
    const seenUrls: string[] = []
    const pagedFetch = (async (input: any) => {
      const u = String(input)
      seenUrls.push(u)
      if (!u.includes('after_id=')) {
        return new Response(
          JSON.stringify({ data: [{ id: 'claude-a' }, { id: 'gemini-2.5-flash-thinking-*' }], has_more: true, last_id: 'cursor-1' }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ data: [{ id: 'claude-b' }], has_more: false, last_id: 'cursor-2' }), { status: 200 })
    }) as unknown as typeof fetch
    const paged = await probeConnection({ protocol: 'anthropic', baseURL: 'https://api.modelsell.cc/v1' }, FAKE, { fetch: pagedFetch })
    expect(paged).toMatchObject({ ok: true, models: ['claude-a', 'claude-b'] })
    expect(seenUrls).toEqual([
      'https://api.modelsell.cc/v1/models?limit=100',
      'https://api.modelsell.cc/v1/models?limit=100&after_id=cursor-1',
    ])

    // Non-official Anthropic relay requiring Authorization: Bearer on GET /models
    const relayHeaders: Array<Record<string, string>> = []
    const bearerOnlyRelay = (async (_u: any, init: any) => {
      const h = Object.fromEntries(Object.entries(init?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]))
      relayHeaders.push(h)
      if (h.authorization === `Bearer ${FAKE}`) {
        return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-4-5' }, { id: 'gemini-2.5-flash-thinking-*' }] }), { status: 200 })
      }
      return new Response('{}', { status: 401 })
    }) as unknown as typeof fetch
    const bearerRes = await probeConnection({ protocol: 'anthropic', baseURL: 'https://relay.example.test/v1' }, FAKE, { fetch: bearerOnlyRelay })
    expect(bearerRes).toMatchObject({ ok: true, models: ['claude-sonnet-4-5'] })
    expect(relayHeaders).toHaveLength(2)
    expect(relayHeaders[0]!['x-api-key']).toBe(FAKE)
    expect(relayHeaders[1]!.authorization).toBe(`Bearer ${FAKE}`)

    // Official api.anthropic.com NEVER retries with Bearer on 401
    let officialCalls = 0
    const officialDenied = (async () => {
      officialCalls++
      return new Response('{}', { status: 401 })
    }) as unknown as typeof fetch
    const offRes = await probeConnection({ protocol: 'anthropic', baseURL: 'https://api.anthropic.com/v1' }, FAKE, { fetch: officialDenied })
    expect(offRes).toMatchObject({ ok: false, kind: 'auth', status: 401 })
    expect(officialCalls).toBe(1)
  })

  it('mergeModels and applyRefresh defensively skip invalid/wildcard ids, while manual addConnection/updateConnection still reject them with 400', () => {
    const home = tmpHome()
    const c = addConnection(home, {
      preset: 'anthropic',
      name: 'Anthropic 2',
      protocol: 'anthropic',
      baseURL: 'https://api.modelsell.cc/v1',
    })

    // Direct mergeModels call with raw unsanitized relay list
    expect(
      mergeModels(
        [{ id: 'claude-sonnet-5-5', enabled: true }],
        ['claude-sonnet-4-5', '  gpt-4o  ', 'gemini-2.5-flash-thinking-*', '', 'bad id!', 'x'.repeat(161)],
        c.preset,
        c.baseURL,
      ),
    ).toEqual([
      { id: 'claude-sonnet-4-5', enabled: false },
      { id: 'gpt-4o', enabled: false },
      { id: 'claude-sonnet-5-5', enabled: true },
    ])

    // Direct applyRefresh call with raw unsanitized relay list
    const refreshed = applyRefresh(home, c.id, [
      'claude-sonnet-4-5',
      '  gemini-2.5-pro  ',
      'gemini-2.5-flash-thinking-*',
      'claude-*',
      '   ',
      'bad\nid',
    ])
    expect(refreshed.added).toEqual(['claude-sonnet-4-5', 'gemini-2.5-pro'])
    expect(refreshed.connection.models.map((m) => m.id)).toEqual(
      expect.arrayContaining(['claude-sonnet-4-5', 'gemini-2.5-pro', 'claude-sonnet-5-5']),
    )
    expect(refreshed.connection.models.map((m) => m.id)).not.toContain('gemini-2.5-flash-thinking-*')

    // Manual addConnection / updateConnection still reject invalid hand-supplied ids with 400 ConnectionError
    for (const badId of ['gemini-2.5-flash-thinking-*', 'bad id!', 'x'.repeat(161)]) {
      let err: unknown
      try {
        addConnection(home, { preset: 'custom', name: `Bad-${badId.slice(0, 6)}`, baseURL: 'https://x.test/v1', models: [{ id: badId, enabled: true }] })
      } catch (e) {
        err = e
      }
      expect(err).toBeInstanceOf(ConnectionError)
      expect((err as ConnectionError).status).toBe(400)
      expect((err as ConnectionError).message).toMatch(/invalid model id/)

      let upErr: unknown
      try {
        updateConnection(home, c.id, { models: [{ id: badId, enabled: true }] })
      } catch (e) {
        upErr = e
      }
      expect(upErr).toBeInstanceOf(ConnectionError)
      expect((upErr as ConnectionError).status).toBe(400)
    }
  })
})
