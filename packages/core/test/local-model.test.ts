import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { generateText, type ModelMessage } from 'ai'
import type { LanguageModelV4CallOptions } from '@ai-sdk/provider'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  attachToolImages,
  buildSystemPrompt,
  cleanLocalModelSettings,
  COMPACTION_MAX_OUTPUT_TOKENS,
  createModel,
  createSession,
  DEFAULT_MAX_IMAGE_PIXELS,
  dropOldReasoning,
  fitImage,
  freshImages,
  IMAGE_READING_HINT,
  imageSize,
  isLocalConnection,
  isLocalModel,
  isOllamaConnection,
  LEAN_HIDDEN_TOOLS,
  localModelSettings,
  LOCAL_COMPACTION_MAX_OUTPUT,
  readLocalModelSettings,
  readVisionMaxPixels,
  renderTranscript,
  ScriptedMockModel,
  setLocalModelSettings,
  setVisionMaxPixels,
  thinkingBodyFields,
  vendorOf,
  vendorThinkingLevels,
  withImageHint,
} from '../src'
import { decodePng, fitSize } from '../src/context/image-resize'

/** an RGB PNG with a gradient, so the resized pixels can be checked */
function png(w: number, h: number, colorType: 2 | 6 = 2): Buffer {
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
  const ch = colorType === 6 ? 4 : 3
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr.set([8, colorType, 0, 0, 0], 8)
  const raw = Buffer.alloc((w * ch + 1) * h)
  for (let y = 0; y < h; y++) {
    const row = y * (w * ch + 1)
    raw[row] = 0
    for (let x = 0; x < w; x++) {
      const p = row + 1 + x * ch
      raw[p] = Math.floor((x / w) * 255)
      raw[p + 1] = Math.floor((y / h) * 255)
      raw[p + 2] = 128
      if (ch === 4) raw[p + 3] = 255
    }
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-model-'))
})

describe('BL-282 image downscale', () => {
  it('fits a size into a pixel budget, keeping the aspect ratio', () => {
    expect(fitSize(3840, 2160, DEFAULT_MAX_IMAGE_PIXELS)).toEqual({ width: 2560, height: 1440 })
    expect(fitSize(1920, 1080, DEFAULT_MAX_IMAGE_PIXELS)).toEqual({ width: 1920, height: 1080 })
    const r = fitSize(2880, 1800, DEFAULT_MAX_IMAGE_PIXELS)
    expect(r.width * r.height).toBeLessThanOrEqual(DEFAULT_MAX_IMAGE_PIXELS)
    expect(Math.abs(r.width / r.height - 1.6)).toBeLessThan(0.01)
  })

  it('shrinks a large PNG to a valid smaller PNG; leaves small ones and other types alone', () => {
    const big = png(800, 600)
    const out = fitImage(big, 'image/png', 200 * 150)
    expect(out.resized).toBe(true)
    expect(out.mediaType).toBe('image/png')
    expect(imageSize(out.data)).toEqual({ width: 200, height: 150 })
    const d = decodePng(out.data)!
    // the gradient survives: left is dark red, right is bright red
    expect(d.pixels[0]!).toBeLessThan(20)
    expect(d.pixels[199 * d.channels]!).toBeGreaterThan(230)

    const small = png(100, 80)
    const same = fitImage(small, 'image/png', 200 * 150)
    expect(same.resized).toBe(false)
    expect(same.data).toBe(small)
    expect(fitImage(big, 'image/png', 0).resized).toBe(false)
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
    expect(fitImage(jpeg, 'image/jpeg', 10).data).toBe(jpeg)
    expect(fitImage(Buffer.from('not a png'), 'image/png', 10).resized).toBe(false)
  })

  it('handles RGBA', () => {
    const out = fitImage(png(400, 400, 6), 'image/png', 100 * 100)
    expect(imageSize(out.data)).toEqual({ width: 100, height: 100 })
  })

  it('tool images are downscaled before they are sent', () => {
    const file = path.join(dir, 'shot.png')
    fs.writeFileSync(file, png(800, 600))
    const msgs: ModelMessage[] = [
      { role: 'user', content: 'look' },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 't1', toolName: 'Shot', input: {} }] },
      {
        role: 'tool',
        content: [{ type: 'tool-result', toolCallId: 't1', toolName: 'Shot', output: { type: 'text', value: 'ok' }, providerOptions: { agent: { images: [{ path: file, mediaType: 'image/png' }] } } } as any],
      },
    ]
    const { messages, report } = attachToolImages(msgs, { vision: true, maxPixels: 200 * 150 })
    expect(report).toMatchObject({ attached: 1, resized: 1 })
    const b64 = JSON.stringify(messages).match(/"(iVBOR[A-Za-z0-9+/=]+)"/)?.[1]
    expect(imageSize(Buffer.from(b64!, 'base64'))).toEqual({ width: 200, height: 150 })
    expect(attachToolImages(msgs, { vision: true }).report.resized).toBeUndefined()
  })
})

describe('BL-282 local connections', () => {
  it('detects local servers', () => {
    expect(isLocalConnection({ preset: 'ollama', baseURL: 'https://gpu.example.com/v1' })).toBe(true)
    expect(isLocalConnection({ preset: 'lmstudio' })).toBe(true)
    for (const u of ['http://localhost:11434/v1', 'http://127.0.0.1:8080/v1', 'http://192.168.1.20:1234/v1', 'http://10.0.0.5/v1', 'http://172.20.1.1/v1', 'http://box.local:8000/v1', 'http://[::1]:9000/v1', 'http://host.docker.internal:11434/v1', 'https://my-gpu.example.com:11434/v1'])
      expect(isLocalConnection({ preset: 'custom', baseURL: u }), u).toBe(true)
    for (const u of ['https://api.deepseek.com/v1', 'https://172.32.0.1/v1', 'https://openrouter.ai/api/v1', 'not a url'])
      expect(isLocalConnection({ preset: 'custom', baseURL: u }), u).toBe(false)
    expect(isOllamaConnection({ preset: 'custom', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:11434/v1' })).toBe(true)
    expect(isOllamaConnection({ preset: 'custom', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1234/v1' })).toBe(false)
  })

  it('vendors: ollama uses reasoning_effort ("none" = off), other local servers the template switch', () => {
    expect(vendorOf({ preset: 'ollama', protocol: 'openai-chat', baseURL: 'http://localhost:11434/v1' })).toBe('ollama')
    expect(vendorOf({ preset: 'lmstudio', protocol: 'openai-chat', baseURL: 'http://localhost:1234/v1' })).toBe('local')
    expect(vendorOf({ preset: 'custom', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:8080/v1' })).toBe('local')
    // BL-282b: LAN / explicit deploy: 'self-hosted' / probed serverKind are 'local'; public HTTPS domains default to 'generic'
    expect(vendorOf({ preset: 'custom', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:8000/v1' })).toBe('local')
    expect(vendorOf({ preset: 'custom', protocol: 'openai-chat', baseURL: 'https://api.example.com/v1' })).toBe('generic')
    expect(vendorOf({ preset: 'custom', protocol: 'openai-chat', baseURL: 'https://api.example.com/v1', deploy: 'self-hosted' })).toBe('local')
    expect(vendorOf({ preset: 'custom', protocol: 'openai-chat', baseURL: 'https://api.example.com/v1', serverKind: 'vllm' })).toBe('local')
    expect(vendorOf({ preset: 'custom', protocol: 'openai-chat', baseURL: 'https://api.example.com/v1', deploy: 'cloud' })).toBe('generic')
    expect(vendorOf({ preset: 'custom', protocol: 'openai-chat', baseURL: 'https://api.example.com/v1' }, 'gpt-4o')).toBe('generic')
    expect(vendorOf({ preset: 'custom', protocol: 'openai-chat', baseURL: 'https://openrouter.ai/api/v1' })).toBe('generic')
    expect(vendorOf({ preset: 'deepseek', protocol: 'openai-chat', baseURL: 'http://localhost:11434/v1' })).toBe('deepseek')
    expect(thinkingBodyFields('ollama', 'off')).toEqual({ reasoning_effort: 'none' })
    expect(thinkingBodyFields('ollama', 'low')).toEqual({ reasoning_effort: 'low' })
    expect(thinkingBodyFields('ollama', 'max')).toEqual({ reasoning_effort: 'high' })
    expect(thinkingBodyFields('ollama', undefined)).toBeUndefined()
    expect(thinkingBodyFields('local', 'off')).toEqual({ chat_template_kwargs: { enable_thinking: false } })
    expect(thinkingBodyFields('local', 'high')).toBeUndefined()
    expect(vendorThinkingLevels('ollama')).toContain('off')
    expect(vendorThinkingLevels('local')).toEqual(['off', 'high'])
  })

  /** records requests, answers each with a short completion */
  function server() {
    const seen: any[] = []
    const fetch = (async (_url: any, init: any) => {
      seen.push(JSON.parse(init.body))
      return new Response(
        JSON.stringify({ id: 'x', object: 'chat.completion', created: 0, model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }) as typeof globalThis.fetch
    return { seen, fetch }
  }
  const conn = (preset: string, baseURL: string, deploy?: 'self-hosted' | 'cloud') => () => ({ id: 'c1', name: 'L', preset, protocol: 'openai-chat' as const, baseURL, enabled: true, models: ['qwen3-vl:8b'], keySource: 'none' as const, deploy })

  it('a call can turn thinking off for itself; the agent option never reaches the server', async () => {
    const { seen, fetch } = server()
    const m = createModel({ provider: 'conn:c1', resolveConnection: conn('ollama', 'http://127.0.0.1:11434/v1'), fetch, thinking: 'high' })
    expect(isLocalModel(m.model)).toBe(true)
    await generateText({ model: m.model, prompt: 'hi', maxRetries: 0 })
    await generateText({ model: m.model, prompt: 'hi', maxRetries: 0, providerOptions: { agent: { thinking: 'off' } } })
    await generateText({ model: m.model, prompt: 'hi', maxRetries: 0 })
    expect(seen.map((b) => b.reasoning_effort)).toEqual(['high', 'none', 'high'])
    for (const b of seen) expect(JSON.stringify(b)).not.toContain('"agent"')
  })

  it('cloud connections and third-party HTTPS relays are not forced into localModel (32K / leanTools)', () => {
    const { fetch } = server()
    const m = createModel({ provider: 'conn:c1', resolveConnection: conn('custom', 'https://openrouter.ai/api/v1'), fetch })
    expect(isLocalModel(m.model)).toBe(false)
    // Public HTTPS relay URLs are NOT classified as local unless deploy: 'self-hosted' or server probe detects vLLM/Ollama/etc.
    const relay = createModel({ provider: 'conn:c1', resolveConnection: () => ({ id: 'c1', name: 'Relay', preset: 'custom', protocol: 'openai-chat' as const, baseURL: 'https://api.example.com/v1', enabled: true, models: ['claude-sonnet-5-5'], keySource: 'stored' as const, key: 'sk-test' }), fetch })
    expect(isLocalModel(relay.model)).toBe(false)
    const relaySession = createSession({ model: relay.model, modelId: relay.id, cwd: dir, home: dir, skillDirs: [] })
    expect(relaySession.contextUsage().window).toBe(200_000)
    expect(relaySession.tools.list().some((t) => t.name === 'RepoMap')).toBe(true)
    expect(isLocalModel(createModel({ provider: 'conn:c1', resolveConnection: conn('custom', 'https://api.example.com/v1', 'self-hosted'), fetch }).model)).toBe(true)
    expect(isLocalModel(createModel({ provider: 'conn:c1', resolveConnection: conn('custom', 'https://api.example.com/v1', 'cloud'), fetch }).model)).toBe(false)
    expect(isLocalModel(new ScriptedMockModel([]))).toBe(false)
  })
})

describe('BL-282 message helpers', () => {
  const img = { type: 'image', image: 'AAAA', mediaType: 'image/png' } as const
  it('freshImages: images after the last answer, attached or from a tool', () => {
    expect(freshImages([{ role: 'user', content: [{ type: 'text', text: 'see' }, img] }])).toBe('user')
    expect(freshImages([{ role: 'user', content: [{ type: 'text', text: 'see' }, img] }, { role: 'assistant', content: 'a line chart' }, { role: 'user', content: 'and?' }])).toBeUndefined()
    expect(freshImages([{ role: 'user', content: 'hi' }])).toBeUndefined()
    const tool: ModelMessage[] = [
      { role: 'user', content: 'shoot' },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 't', toolName: 'Shot', input: {} }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 't', toolName: 'Shot', output: { type: 'text', value: 'ok' }, providerOptions: { agent: { images: [{ path: '/x.png', mediaType: 'image/png' }] } } } as any] },
    ]
    expect(freshImages(tool)).toBe('tool')
  })

  it('withImageHint adds the reading hint to the newest user message only, without changing the input', () => {
    const msgs: ModelMessage[] = [{ role: 'user', content: [{ type: 'text', text: 'read the chart' }, img] }]
    const out = withImageHint(msgs)
    expect(JSON.stringify(out)).toContain(IMAGE_READING_HINT)
    expect(JSON.stringify(msgs)).not.toContain(IMAGE_READING_HINT)
  })

  it('dropOldReasoning drops thinking of earlier turns, keeps the current turn', () => {
    const msgs: ModelMessage[] = [
      { role: 'user', content: 'q1' },
      { role: 'assistant', content: [{ type: 'reasoning', text: 'long thoughts' }, { type: 'text', text: 'a1' }] },
      { role: 'assistant', content: [{ type: 'reasoning', text: 'only thoughts' }] },
      { role: 'user', content: 'q2' },
      { role: 'assistant', content: [{ type: 'reasoning', text: 'current' }, { type: 'tool-call', toolCallId: 't', toolName: 'Read', input: {} }] },
    ]
    const out = JSON.stringify(dropOldReasoning(msgs))
    expect(out).not.toContain('long thoughts')
    expect(out).toContain('a1')
    expect(out).toContain('only thoughts') // would be empty without it
    expect(out).toContain('current')
  })

  it('renderTranscript: clip sizes and a token budget', () => {
    const long = '中文内容很长'.repeat(2000)
    const msgs: ModelMessage[] = []
    for (let i = 0; i < 30; i++) msgs.push({ role: 'user', content: `${i} ${long}` }, { role: 'assistant', content: 'ok' })
    const full = renderTranscript(msgs, 240_000)
    const capped = renderTranscript(msgs, 240_000, { maxTokens: 8_000 })
    expect(capped.length).toBeLessThan(full.length)
    expect(capped.length).toBeLessThanOrEqual(9_000)
    const t: ModelMessage[] = [
      { role: 'user', content: 'go' },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 't', toolName: 'Bash', input: { command: 'x'.repeat(3000) } }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 't', toolName: 'Bash', output: { type: 'text', value: 'y'.repeat(5000) } }] },
    ]
    const clipped = renderTranscript(t, 240_000, { clip: { call: 400, result: 800 } })
    expect(clipped.length).toBeLessThan(renderTranscript(t, 240_000).length - 2000)
    expect(clipped.length).toBeLessThan(1_600)
  })
})

describe('BL-282 settings', () => {
  it('cleans, fills defaults, saves and resets', () => {
    expect(cleanLocalModelSettings({ fastVision: false, contextWindow: 100, junk: 1 })).toEqual({ fastVision: false })
    expect(localModelSettings()).toEqual({ fastVision: true, fastCompaction: true, leanTools: true, contextWindow: 32_768 })
    const file = path.join(dir, 'settings.json')
    fs.writeFileSync(file, JSON.stringify({ model: 'x' }))
    expect(setLocalModelSettings(file, { fastVision: false, contextWindow: 65_536 })).toEqual({ fastVision: false, contextWindow: 65_536 })
    expect(readLocalModelSettings(file)).toEqual({ fastVision: false, contextWindow: 65_536 })
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).model).toBe('x')
    expect(setLocalModelSettings(file, { fastVision: null })).toEqual({ contextWindow: 65_536 })
    expect(() => setLocalModelSettings(file, { bogus: true })).toThrow()
    expect(setVisionMaxPixels(file, 1920 * 1080)).toBe(1920 * 1080)
    expect(readVisionMaxPixels(file)).toBe(1920 * 1080)
    expect(setVisionMaxPixels(file, 0)).toBe(0)
    expect(setVisionMaxPixels(file, null)).toBeUndefined()
    expect(() => setVisionMaxPixels(file, 5)).toThrow()
  })
})

describe('BL-282 the loop on a local model', () => {
  const run = async (opts: Record<string, unknown>, size = [3000, 2000]) => {
    const record: LanguageModelV4CallOptions[] = []
    const model = new ScriptedMockModel({ turns: [[{ text: 'red peaks in March' }], [{ text: 'B bottoms in July' }]], record })
    const file = path.join(dir, 'chart.png')
    const buf = png(size[0]!, size[1]!)
    fs.writeFileSync(file, buf)
    const s = createSession({ model, cwd: dir, home: dir, skillDirs: [], vision: { enabled: true }, ...opts })
    for await (const _ of s.send('read the chart', { images: [{ path: file, mediaType: 'image/png', width: size[0]!, height: size[1]!, bytes: buf.length }] })) void _
    for await (const _ of s.send('and B?')) void _
    for await (const _ of s.compact()) void _
    return { record, s }
  }
  const imgOf = (o: LanguageModelV4CallOptions) => {
    for (const m of o.prompt) if (m.role === 'user') for (const p of m.content) if (p.type === 'file') return p
    return undefined
  }
  const textOf = (o: LanguageModelV4CallOptions) => JSON.stringify(o.prompt)
  const toolNames = (o: LanguageModelV4CallOptions) => (o.tools ?? []).map((t: any) => t.name)

  it('image step: thinking off + reading hint; next turn thinks; compaction capped; lean tools; image downscaled', async () => {
    const { record } = await run({ localModel: true })
    const [look, follow] = record.filter((o) => !textOf(o).includes('You are compacting'))
    const compact = record.find((o) => textOf(o).includes('You are compacting'))!
    expect((look!.providerOptions as any)?.agent?.thinking).toBe('off')
    expect(textOf(look!)).toContain(IMAGE_READING_HINT)
    expect((follow!.providerOptions as any)?.agent?.thinking).toBeUndefined()
    expect(textOf(follow!)).not.toContain(IMAGE_READING_HINT)
    expect((compact.providerOptions as any)?.agent?.thinking).toBe('off')
    expect(compact.maxOutputTokens).toBe(LOCAL_COMPACTION_MAX_OUTPUT)
    for (const n of toolNames(look!)) expect(LEAN_HIDDEN_TOOLS.has(n), n).toBe(false)
    expect(toolNames(look!)).toContain('Grep')
    const p = imgOf(look!) as any
    const raw = p.data?.data ?? p.data
    const data = typeof raw === 'string' ? Buffer.from(raw, 'base64') : Buffer.from(raw)
    const sz = imageSize(data)!
    expect(sz.width * sz.height).toBeLessThanOrEqual(DEFAULT_MAX_IMAGE_PIXELS)
  })

  it('switches off: the request is as before', async () => {
    const { record } = await run({ localModel: true, localModels: { fastVision: false, fastCompaction: false, leanTools: false } })
    const [look] = record
    const compact = record.find((o) => textOf(o).includes('You are compacting'))!
    expect((look!.providerOptions as any)?.agent).toBeUndefined()
    expect(textOf(look!)).not.toContain(IMAGE_READING_HINT)
    expect(compact.maxOutputTokens).toBe(COMPACTION_MAX_OUTPUT_TOKENS)
    expect(toolNames(look!)).toContain('RepoMap')
  })

  it('cloud models are untouched (but big images are still downscaled)', async () => {
    const { record } = await run({})
    const [look] = record
    expect((look!.providerOptions as any)?.agent).toBeUndefined()
    expect(textOf(look!)).not.toContain(IMAGE_READING_HINT)
    // BL-309b: cloud coding defers RepoMap behind LoadCodeTools (local leanTools is separate)
    expect(toolNames(look!)).toContain('LoadCodeTools')
    expect(toolNames(look!)).not.toContain('RepoMap')
    expect(toolNames(look!)).toContain('Grep')
    const p = imgOf(look!) as any
    const raw = p.data?.data ?? p.data
    const data = typeof raw === 'string' ? Buffer.from(raw, 'base64') : Buffer.from(raw)
    expect(imageSize(data)!.width).toBeLessThan(3000)
  })

  it('maxPixels 0 sends the original', async () => {
    const { record } = await run({ vision: { enabled: true, maxPixels: 0 } })
    const p = imgOf(record[0]!) as any
    const raw = p.data?.data ?? p.data
    const data = typeof raw === 'string' ? Buffer.from(raw, 'base64') : Buffer.from(raw)
    expect(imageSize(data)!.width).toBe(3000)
  })

  it('lean system prompt skips the long code-navigation guidance', () => {
    const tools = ['Read', 'Grep', 'Glob', 'MoveFile'].map((name) => ({ name, description: name })) as any
    const full = buildSystemPrompt({ cwd: dir, home: dir, skillDirs: [], mode: 'default' as any, tools }).text
    const lean = buildSystemPrompt({ cwd: dir, home: dir, skillDirs: [], mode: 'default' as any, tools, leanTools: true }).text
    expect(lean).toContain('MoveFile moves')
    expect(lean).not.toContain('RepoMap')
    expect(lean).toContain('Find code with Grep and Glob')
    expect(lean.length).toBeLessThan(full.length)
  })
})
