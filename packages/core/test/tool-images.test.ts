import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { streamText, type ModelMessage } from 'ai'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAI } from '@ai-sdk/openai'
import { z } from 'zod'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  attachToolImages,
  connectionModel,
  createModel,
  createSession,
  defineTool,
  imageSize,
  JsonlSessionStore,
  liveConnectionModel,
  loadSettings,
  modelAcceptsImages,
  readTool,
  sanitizeContextMessages,
  saveMcpImages,
  ScriptedMockModel,
  type AgentEvent,
  type MockStep,
  type ResolvedConnection,
  type ToolImage,
} from '../src'
import { isOpenAIChatModel } from '../src/engine/model-call-prep'

/** a real (tiny) PNG, so providers and imageSize see valid data */
function png(w: number, h: number): Buffer {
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
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr.set([8, 2, 0, 0, 0], 8)
  const raw = Buffer.alloc((w * 3 + 1) * h, 0x7f)
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-images-'))
})

const toolMsg = (id: string, text: string, images: ToolImage[]): ModelMessage =>
  ({
    role: 'tool',
    content: [{ type: 'tool-result', toolCallId: id, toolName: 'shot', output: { type: 'text', value: text }, providerOptions: { agent: { images } } }],
  }) as any

describe('which models get images', () => {
  it('knows the common vision and text-only models; settings override', () => {
    expect(modelAcceptsImages('anthropic/claude-sonnet-4-5')).toBe(true)
    expect(modelAcceptsImages('openai/gpt-6.1-sol')).toBe(true)
    expect(modelAcceptsImages('openai/gpt-6-luna')).toBe(true)
    expect(modelAcceptsImages('gpt-6')).toBe(true)
    expect(modelAcceptsImages('openai/gpt-5')).toBe(true)
    expect(modelAcceptsImages('openai/gpt-4o-mini')).toBe(true)
    expect(modelAcceptsImages('openai/o4-mini')).toBe(true)
    expect(modelAcceptsImages('openai/qwen-vl-max')).toBe(true)
    expect(modelAcceptsImages('conn:c_5ab5c0/qwen3.8-flash-next')).toBe(true)
    expect(modelAcceptsImages('qwen3.8-flash-next')).toBe(true)
    expect(modelAcceptsImages('deepseek/deepseek-flash')).toBe(false)
    expect(modelAcceptsImages('deepseek/deepseek-chat')).toBe(false)
    expect(modelAcceptsImages('mock/scripted')).toBe(false)
    expect(modelAcceptsImages('openai/some-unknown-model')).toBe(false)
    expect(modelAcceptsImages('mock/scripted', true)).toBe(true)
    expect(modelAcceptsImages('anthropic/claude-haiku-4-5', false)).toBe(false)
  })


  it('reads vision settings from settings files', () => {
    fs.mkdirSync(path.join(dir, '.ode'))
    fs.writeFileSync(path.join(dir, '.ode', 'settings.json'), JSON.stringify({ vision: { enabled: true, maxImages: 2 } }))
    expect(loadSettings(dir, path.join(dir, 'nohome')).vision).toEqual({ enabled: true, maxImages: 2 })
  })
})

describe('imageSize', () => {
  it('reads PNG, GIF, JPEG and WebP headers', () => {
    expect(imageSize(png(37, 21))).toEqual({ width: 37, height: 21 })
    const gif = Buffer.from('GIF89a\x40\x01\xf0\x00', 'latin1')
    expect(imageSize(gif)).toEqual({ width: 320, height: 240 })
    // SOI, APP0 (len 16), SOF0 (len 17): precision 8, height 480, width 640
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.alloc(14), Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80]), Buffer.alloc(12)])
    expect(imageSize(jpeg)).toEqual({ width: 640, height: 480 })
    const webp = Buffer.alloc(30)
    webp.write('RIFF', 0, 'ascii')
    webp.write('WEBPVP8X', 8, 'ascii')
    webp.writeUIntLE(799, 24, 3)
    webp.writeUIntLE(599, 27, 3)
    expect(imageSize(webp)).toEqual({ width: 800, height: 600 })
    expect(imageSize(Buffer.from('hello world, not an image'))).toBeUndefined()
  })
})

describe('attachToolImages', () => {
  it('passes messages without images through untouched', () => {
    const msgs: ModelMessage[] = [{ role: 'user', content: 'hi' }]
    expect(attachToolImages(msgs, { vision: true }).messages).toBe(msgs)
  })

  it('vision models get the picture as file content; bookkeeping is dropped', () => {
    const f = path.join(dir, 'a.png')
    fs.writeFileSync(f, png(4, 3))
    const { messages, report } = attachToolImages([toolMsg('t1', 'Screenshot saved to a.png', [{ path: f, mediaType: 'image/png', width: 4, height: 3 }])], { vision: true })
    const part = (messages[0] as any).content[0]
    expect(part.providerOptions).toBeUndefined()
    expect(part.output.type).toBe('content')
    expect(part.output.value[0]).toEqual({ type: 'text', text: 'Screenshot saved to a.png' })
    expect(part.output.value[1]).toMatchObject({ type: 'file', mediaType: 'image/png', data: { type: 'data', data: png(4, 3).toString('base64') } })
    expect(report).toEqual({ attached: 1, omitted: 0, missing: 0, described: 0 })
  })

  it('text-only models get the path in a note', () => {
    const f = path.join(dir, 'a.png')
    fs.writeFileSync(f, png(4, 3))
    const { messages } = attachToolImages([toolMsg('t1', 'Screenshot', [{ path: f, mediaType: 'image/png', width: 4, height: 3 }])], { vision: false })
    const part = (messages[0] as any).content[0]
    expect(part.output).toEqual({ type: 'text', value: `Screenshot\n[image a.png, 4×3 saved at ${f}; this model can't view images]` })
    expect(part.providerOptions).toBeUndefined()
  })

  it('only the newest images are sent; missing files are reported', () => {
    const files = [1, 2, 3].map((n) => {
      const f = path.join(dir, `s${n}.png`)
      fs.writeFileSync(f, png(n, n))
      return f
    })
    const msgs = [
      toolMsg('t1', 'one', [{ path: files[0]!, mediaType: 'image/png' }]),
      toolMsg('t2', 'two', [{ path: files[1]!, mediaType: 'image/png' }]),
      toolMsg('t3', 'three', [{ path: files[2]!, mediaType: 'image/png' }, { path: path.join(dir, 'gone.png'), mediaType: 'image/png' }]),
    ]
    const { messages, report } = attachToolImages(msgs, { vision: true, maxImages: 2 })
    const out = messages.map((m: any) => m.content[0].output)
    expect(out[0].type).toBe('text')
    expect(out[0].value).toContain('[earlier image s1.png left out to save context')
    expect(out[1].type).toBe('content')
    expect(out[2].type).toBe('content')
    expect(out[2].value.filter((v: any) => v.type === 'file')).toHaveLength(1)
    expect(out[2].value[0].text).toContain('is no longer on disk')
    expect(report).toEqual({ attached: 2, omitted: 1, missing: 1, described: 0 })
    // the stored messages are not modified
    expect((msgs[0] as any).content[0].providerOptions.agent.images).toHaveLength(1)
  })
})

describe('tools that return images', () => {
  it('Read opens an image file as a picture', async () => {
    fs.writeFileSync(path.join(dir, 'logo.png'), png(16, 9))
    const ctx = { cwd: dir, readFiles: new Set<string>() }
    const r = await readTool.execute({ file_path: 'logo.png' }, ctx)
    expect(r.output).toMatch(/^Image file .*logo\.png \(png, 16×9, 1 KB\)\.$/)
    expect(r.images).toEqual([{ path: path.join(dir, 'logo.png'), mediaType: 'image/png', width: 16, height: 9, bytes: png(16, 9).byteLength }])
    // a .png that isn't one is read as text
    fs.writeFileSync(path.join(dir, 'fake.png'), 'not really\n')
    const t = await readTool.execute({ file_path: 'fake.png' }, ctx)
    expect(t.images).toBeUndefined()
    expect(t.output).toContain('not really')
  })

  it('MCP image content is saved to a private file', () => {
    const r = { content: [{ type: 'text', text: 'chart' }, { type: 'image', mimeType: 'image/png', data: png(5, 6).toString('base64') }, { type: 'image', mimeType: 'image/bmp', data: 'AAAA' }] }
    const imgs = saveMcpImages(r, 'charts/v1', path.join(dir, 'mcp'))
    expect(imgs).toHaveLength(1)
    expect(imgs[0]).toMatchObject({ mediaType: 'image/png', width: 5, height: 6, index: 1 })
    expect(path.basename(imgs[0]!.path)).toMatch(/^charts_v1-/)
    expect(fs.readFileSync(imgs[0]!.path)).toEqual(png(5, 6))
    if (process.platform !== 'win32') expect(fs.statSync(imgs[0]!.path).mode & 0o777).toBe(0o600)
  })
})

describe('agent loop with image tool results', () => {
  const shotTool = (file: string) =>
    defineTool({
      name: 'Shot',
      kind: 'read',
      description: 'take a picture',
      inputSchema: z.object({}),
      subject: () => ({ tool: 'Shot', kind: 'read', paths: [] }),
      execute: async () => ({ output: `Saved to ${file}`, images: [{ path: file, mediaType: 'image/png', width: 8, height: 8 }] }),
    })
  const script: MockStep[] = [{ toolCalls: [{ name: 'Shot', input: {} }] }, { text: 'Looks fine.' }]

  async function run(vision: boolean | undefined, store?: JsonlSessionStore) {
    const file = path.join(dir, 'shot.png')
    fs.writeFileSync(file, png(8, 8))
    const model = new ScriptedMockModel(script)
    const s = createSession({ model, cwd: dir, skillDirs: [], tools: [shotTool(file)], ...(vision === undefined ? {} : { vision: { enabled: vision } }), ...(store ? { store } : {}) })
    const events: AgentEvent[] = []
    for await (const e of s.send('check the page')) events.push(e)
    return { s, model, events, file }
  }

  it('a vision model sees the picture; the session stores only the path', async () => {
    const store = new JsonlSessionStore(path.join(dir, 'sessions'))
    const { s, model, events, file } = await run(true, store)
    expect(s.vision).toBe(true)
    const res = events.find((e) => e.type === 'tool.result') as any
    expect(res.images).toEqual([{ path: file, mediaType: 'image/png', width: 8, height: 8 }])
    expect(res.imagesToModel).toBe(true)
    const prompt = JSON.stringify(model.calls[1]!.prompt)
    expect(prompt).toContain(png(8, 8).toString('base64'))
    expect(prompt).toContain('image/png')
    // stored: text output + bookkeeping, no bytes
    const stored = (s.messages().find((m) => m.role === 'tool') as any).content[0]
    expect(stored.output).toEqual({ type: 'text', value: `Saved to ${file}` })
    expect(stored.providerOptions.agent.images[0].path).toBe(file)
    const onDisk = fs.readdirSync(path.join(dir, 'sessions')).map((f) => fs.readFileSync(path.join(dir, 'sessions', f), 'utf8')).join('')
    expect(onDisk).not.toContain(png(8, 8).toString('base64'))
    // the context estimate (before the provider reports usage) counts the picture for vision models only
    const reopen = (enabled: boolean) => createSession({ model: new ScriptedMockModel([]), cwd: dir, skillDirs: [], tools: [], store, sessionId: s.id, vision: { enabled } })
    expect(reopen(true).contextUsage().tokens - reopen(false).contextUsage().tokens).toBe(1_600)

    // the mock counts a picture like a vision model would (flat), not by its base64 length
    const usage = events.filter((e) => e.type === 'usage') as any[]
    expect(usage).toHaveLength(2)
    const grew = usage[1].inputTokens - usage[0].inputTokens
    expect(grew).toBeGreaterThanOrEqual(1_600)
    expect(grew).toBeLessThan(1_600 + 300)
  })

  it('a text-only model gets the file path and no image', async () => {
    const { s, model, events, file } = await run(undefined)
    expect(s.vision).toBe(false)
    expect((events.find((e) => e.type === 'tool.result') as any).imagesToModel).toBe(false)
    const prompt = JSON.stringify(model.calls[1]!.prompt)
    expect(prompt).not.toContain(png(8, 8).toString('base64'))
    expect(prompt).toContain(`saved at ${file}; this model can't view images`)
  })
})

describe('provider requests carry the image', () => {
  async function bodyFor(make: (fetch: typeof globalThis.fetch) => any): Promise<any> {
    let body: any
    const fetch = (async (_url: any, init: any) => {
      body = JSON.parse(String(init.body))
      return new Response('{"error":{"message":"stop here"}}', { status: 400, headers: { 'content-type': 'application/json' } })
    }) as typeof globalThis.fetch
    const f = path.join(dir, 'p.png')
    fs.writeFileSync(f, png(2, 2))
    const messages: ModelMessage[] = [
      { role: 'user', content: 'look' },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'shot', input: {} }] },
      toolMsg('c1', 'Screenshot', [{ path: f, mediaType: 'image/png' }]),
    ]
    const r = streamText({ model: make(fetch), messages: attachToolImages(messages, { vision: true }).messages, maxRetries: 0, onError: () => {} })
    for await (const _ of r.fullStream) {
    }
    return body
  }

  it('Anthropic: an image block inside tool_result', async () => {
    const body = await bodyFor((fetch) => createAnthropic({ apiKey: 'test-key', fetch })('claude-sonnet-4-5'))
    const result = body.messages.flatMap((m: any) => m.content).find((c: any) => c.type === 'tool_result')
    expect(result.content).toEqual([
      { type: 'text', text: 'Screenshot' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png(2, 2).toString('base64') } },
    ])
  })

  it('OpenAI Responses: an input_image in the function call output', async () => {
    const body = await bodyFor((fetch) => createOpenAI({ apiKey: 'test-key', fetch })('gpt-5'))
    const out = body.input.find((i: any) => i.type === 'function_call_output')
    expect(JSON.stringify(out.output)).toContain('input_image')
    expect(JSON.stringify(out.output)).toContain(png(2, 2).toString('base64'))
  })

  it('openai-chat connections (relay/qwen/ollama/deepseek) keep tool output as plain text and place images in a follow-up user message', async () => {
    const f1 = path.join(dir, 'one.png')
    const f2 = path.join(dir, 'two.png')
    fs.writeFileSync(f1, png(3, 3))
    fs.writeFileSync(f2, png(5, 5))

    // Unit test: parallel tool results (including one without images) flush ONE user message after the contiguous tool run
    const msgs: ModelMessage[] = [
      { role: 'user', content: 'compare both images' },
      {
        role: 'assistant',
        content: [
          { type: 'tool-call', toolCallId: 'c1', toolName: 'Read', input: { file_path: f1 } },
          { type: 'tool-call', toolCallId: 'c2', toolName: 'Bash', input: { command: 'ls' } },
          { type: 'tool-call', toolCallId: 'c3', toolName: 'Read', input: { file_path: f2 } },
        ],
      },
      toolMsg('c1', `Image file ${f1}`, [{ path: f1, mediaType: 'image/png', width: 3, height: 3 }]),
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c2', toolName: 'Bash', output: { type: 'text', value: 'ok' } }] },
      toolMsg('c3', `Image file ${f2}`, [{ path: f2, mediaType: 'image/png', width: 5, height: 5 }]),
    ]
    const attached = attachToolImages(msgs, { vision: true, toolImagePlacement: 'user' })
    expect(attached.report.attached).toBe(2)
    expect(attached.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'tool', 'user'])
    const t1 = (attached.messages[2] as any).content[0].output
    const t3 = (attached.messages[4] as any).content[0].output
    expect(t1.type).toBe('text')
    expect(t1.value).toContain('attached in the following user message')
    expect(t3.type).toBe('text')
    expect(t3.value).toContain('attached in the following user message')
    const userFiles = (attached.messages[5] as any).content.filter((p: any) => p.type === 'file')
    expect(userFiles).toHaveLength(2)
    // Chronological order preserved (f1 then f2)
    expect(userFiles[0].data.data).toBe(png(3, 3).toString('base64'))
    expect(userFiles[1].data.data).toBe(png(5, 5).toString('base64'))

    // If a real user turn follows the tool run, sanitizeContextMessages merges them into one user turn (no consecutive users)
    const withTrailingUser = attachToolImages([...msgs, { role: 'user', content: 'which is larger?' }], { vision: true, toolImagePlacement: 'user' }).messages
    const sanitized = sanitizeContextMessages(withTrailingUser, { vendor: 'qwen' })
    expect(sanitized.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'tool', 'user'])
    expect(JSON.stringify(sanitized[5])).toContain(png(3, 3).toString('base64'))
    expect(JSON.stringify(sanitized[5])).toContain('which is larger?')

    // Protocol detection across model factories
    const baseConn: ResolvedConnection = {
      id: 'c_5ab5c0',
      name: 'Open Ode Agent 订阅',
      preset: 'custom',
      protocol: 'openai-chat',
      baseURL: 'https://relay.example.test/v1',
      enabled: true,
      models: ['qwen3.8-flash-next'],
      keySource: 'stored',
      key: 'ha1.test.token',
    }
    expect(isOpenAIChatModel(connectionModel(baseConn, 'qwen3.8-flash-next'))).toBe(true)
    expect(isOpenAIChatModel(liveConnectionModel(() => baseConn, 'qwen3.8-flash-next'))).toBe(true)
    expect(isOpenAIChatModel(createModel({ provider: 'deepseek', model: 'deepseek-flash', env: { DEEPSEEK_API_KEY: 'sk-ds' } }).model)).toBe(true)
    expect(isOpenAIChatModel(createModel({ provider: 'anthropic', model: 'claude-sonnet-5-5', env: { ANTHROPIC_API_KEY: 'sk-ant' } }).model)).toBe(false)
    expect(isOpenAIChatModel(createModel({ provider: 'openai', model: 'gpt-5', env: { OPENAI_API_KEY: 'sk-oai' } }).model)).toBe(false)

    // Full wire body via session + Read on openai-chat sends image_url inside role:'user' and plain text inside role:'tool'
    const capturedBodies: any[] = []
    let callN = 0
    const wireFetch = (async (_u: any, init: any) => {
      capturedBodies.push(JSON.parse(String(init.body)))
      callN++
      const chunks =
        callN === 1
          ? [
              { id: '1', object: 'chat.completion.chunk', created: 0, model: 'qwen3.8-flash-next', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'call_read_1', type: 'function', function: { name: 'Read', arguments: JSON.stringify({ file_path: f1 }) } }] } }] },
              { id: '1', object: 'chat.completion.chunk', created: 0, model: 'qwen3.8-flash-next', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
            ]
          : [
              { id: '2', object: 'chat.completion.chunk', created: 0, model: 'qwen3.8-flash-next', choices: [{ index: 0, delta: { role: 'assistant', content: 'Saw 3x3 PNG.' } }] },
              { id: '2', object: 'chat.completion.chunk', created: 0, model: 'qwen3.8-flash-next', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
            ]
      return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }) as typeof globalThis.fetch

    const hiModel = connectionModel({ ...baseConn, id: 'c_relay' }, 'qwen3.8-flash-next', { fetch: wireFetch })
    const s = createSession({ model: hiModel, modelId: 'conn:c_5ab5c0/qwen3.8-flash-next', cwd: dir, skillDirs: [] })
    const evs: AgentEvent[] = []
    for await (const e of s.send('inspect one.png')) evs.push(e)
    expect(evs.find((e) => e.type === 'error')).toBeUndefined()
    expect(capturedBodies).toHaveLength(2)
    const step2Msgs = capturedBodies[1].messages
    const toolWire = step2Msgs.find((m: any) => m.role === 'tool')
    const trailingUser = step2Msgs[step2Msgs.length - 1]
    expect(typeof toolWire.content).toBe('string')
    expect(toolWire.content).not.toContain(png(3, 3).toString('base64'))
    expect(trailingUser.role).toBe('user')
    expect(JSON.stringify(trailingUser.content)).toContain(`data:image/png;base64,${png(3, 3).toString('base64')}`)

    // Rejects non-image mediaType & invalid file bytes, guards NaN maxImages, and sanitizes bracket/newline basenames
    const badFile = path.join(dir, 'evil[1]\nname.png')
    fs.writeFileSync(badFile, 'not actually a png')
    const validFile = path.join(dir, 'ok[shot]\n1.png')
    fs.writeFileSync(validFile, png(2, 2))
    const hardened = attachToolImages(
      [
        toolMsg('bad1', 'text mime', [{ path: validFile, mediaType: 'text/plain' }]),
        toolMsg('bad2', 'fake bytes', [{ path: badFile, mediaType: 'image/png' }]),
        toolMsg('ok1', 'valid img', [{ path: validFile, mediaType: 'image/png', width: 2, height: 2 }]),
      ],
      { vision: true, toolImagePlacement: 'user', maxImages: Number.NaN },
    )
    // NaN maxImages falls back to 0 (none attached), and bad1/bad2 never attach files
    expect(hardened.report.attached).toBe(0)
    expect(hardened.messages.some((m) => m.role === 'user')).toBe(false)

    const sanitizedShot = attachToolImages([toolMsg('ok2', 'valid', [{ path: validFile, mediaType: 'image/png' }, { path: badFile, mediaType: 'image/png' }])], { vision: true, toolImagePlacement: 'user' })
    expect(sanitizedShot.report.attached).toBe(1)
    expect(sanitizedShot.report.omitted).toBe(1)
    const okToolText = (sanitizedShot.messages[0] as any).content[0].output.value as string
    expect(okToolText).toContain('ok shot 1.png attached in the following user message')
    expect(okToolText).toContain('is not a supported image file')
    expect(okToolText).not.toContain('\n1.png')
  })
})
