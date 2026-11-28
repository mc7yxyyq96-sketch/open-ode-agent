import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ModelMessage } from 'ai'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  attachToolImages,
  cleanRelayModel,
  contextImages,
  createSession,
  JsonlSessionStore,
  loadSettings,
  readVisionRelay,
  relayImages,
  ScriptedMockModel,
  setVisionRelay,
  visionCacheDir,
  VisionRelayCache,
  type AgentEvent,
  type ToolImage,
} from '../src'

// any bytes work for the relay (the mock model reports the size); a PNG signature keeps it realistic
const img = (n: number) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(n, n % 251)])

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-relay-'))
})

const userMsg = (text: string, images: ToolImage[]): ModelMessage => ({ role: 'user', content: [{ type: 'text', text, providerOptions: { agent: { images } } }] }) as any

/** a relay model that counts its calls */
function relayModel(text?: string) {
  const m = new ScriptedMockModel(text ? ({ turns: [], imageDescription: text } as any) : undefined, { modelId: 'vision' })
  let calls = 0
  const orig = (m as any).doGenerate.bind(m)
  ;(m as any).doGenerate = (o: any) => (calls++, orig(o))
  return { m, calls: () => calls }
}

describe('vision relay (BL-054b)', () => {
  it('describes context images newest first, caches by content + model and on disk', async () => {
    const a = path.join(dir, 'a.png')
    const b = path.join(dir, 'b.png')
    fs.writeFileSync(a, img(10))
    fs.writeFileSync(b, img(20))
    const msgs = [userMsg('first', [{ path: a, mediaType: 'image/png' }]), userMsg('second', [{ path: b, mediaType: 'image/png' }, { path: a, mediaType: 'image/png' }])]
    expect(contextImages(msgs).map((i) => path.basename(i.path))).toEqual(['a.png', 'b.png'])
    const r = relayModel()
    const cache = new VisionRelayCache(path.join(dir, 'cache'))
    const one = await relayImages(msgs, { model: r.m, id: 'mock/vision', cache, maxNew: 1 })
    expect(one.fresh.map((x) => x.name)).toEqual(['b.png'])
    expect(one.descriptions.get(b)!.text).toBe('(mock) image/png b.png, 28 bytes: a small test picture.')
    expect(one.usage!.inputTokens).toBeGreaterThan(0)
    const two = await relayImages(msgs, { model: r.m, id: 'mock/vision', cache })
    expect(two.fresh.map((x) => x.name)).toEqual(['a.png'])
    expect(two.cached).toBe(1)
    expect(r.calls()).toBe(2)
    // a new cache object reads the files written before; same bytes at another path hit too
    const c = path.join(dir, 'copy.png')
    fs.copyFileSync(a, c)
    const three = await relayImages([userMsg('x', [{ path: c, mediaType: 'image/png' }])], { model: r.m, id: 'mock/vision', cache: new VisionRelayCache(path.join(dir, 'cache')) })
    expect(three.cached).toBe(1)
    expect(r.calls()).toBe(2)
    for (const f of fs.readdirSync(path.join(dir, 'cache'))) expect(fs.statSync(path.join(dir, 'cache', f)).mode & 0o777).toBe(0o600)
    // another relay model does not reuse them
    const other = await relayImages([userMsg('x', [{ path: c, mediaType: 'image/png' }])], { model: r.m, id: 'mock/other', cache })
    expect(other.fresh).toHaveLength(1)
  })

  it('a failing relay leaves the image to its path note', async () => {
    const a = path.join(dir, 'a.png')
    fs.writeFileSync(a, img(5))
    const m = new ScriptedMockModel(undefined)
    ;(m as any).doGenerate = async () => {
      throw new Error('quota exceeded')
    }
    const r = await relayImages([userMsg('x', [{ path: a, mediaType: 'image/png' }]), userMsg('y', [{ path: path.join(dir, 'gone.png'), mediaType: 'image/png' }])], { model: m, id: 'x/y', cache: new VisionRelayCache() })
    expect(r.failed).toEqual([{ path: a, name: 'a.png', error: expect.stringContaining('quota exceeded') }])
    expect(r.descriptions.size).toBe(0)
  })

  it('text-only models get the description in place of the bare path note', () => {
    const a = path.join(dir, 'a.png')
    const msgs = [
      userMsg('look', [{ path: a, mediaType: 'image/png', width: 4, height: 3 }]),
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 't1', toolName: 'browser_screenshot', output: { type: 'text', value: 'ok' }, providerOptions: { agent: { images: [{ path: path.join(dir, 's.png'), mediaType: 'image/png' }] } } }] } as any,
    ]
    const descriptions = new Map([[a, { text: 'A red error banner saying "Build failed".', model: 'mock/vision' }]])
    const { messages, report } = attachToolImages(msgs, { vision: false, descriptions })
    const text = (messages[0] as any).content[0].text as string
    expect(text).toContain('the user attached image a.png, 4×3, saved at')
    expect(text).toContain('mock/vision described it:\nA red error banner saying "Build failed".')
    expect((messages[1] as any).content[0].output.value).toContain("this model can't view images")
    expect(report.described).toBe(1)
    // vision models ignore descriptions
    expect(attachToolImages(msgs, { vision: true, descriptions, read: () => img(3) }).report.described).toBe(0)
  })

  it('a text-only session describes attached images with the relay model and reports usage', async () => {
    const home = path.join(dir, 'home')
    const a = path.join(dir, 'shot.png')
    fs.writeFileSync(a, img(40))
    const main = new ScriptedMockModel({ turns: [[{ text: 'I see the banner.' }], [{ text: 'still there' }]] } as any)
    const prompts: any[] = []
    const orig = (main as any).doStream.bind(main)
    ;(main as any).doStream = (o: any) => (prompts.push(o.prompt), orig(o))
    const relay = relayModel('Screenshot of a terminal: "error TS2304".')
    const resolved: string[] = []
    const s = await createSession({
      cwd: dir,
      home,
      model: main,
      modelId: 'mock/scripted',
      store: new JsonlSessionStore(path.join(dir, 'sessions')),
      vision: { relay: 'mock/vision' },
      resolveModel: (id: string) => (resolved.push(id), { model: relay.m, id }),
      agents: false,
    } as any)
    expect(s.vision).toBe(false)
    expect(s.visionRelay).toBe('mock/vision')
    const events: AgentEvent[] = []
    for await (const e of s.send('what is wrong?', { images: [{ path: a, mediaType: 'image/png' }] })) events.push(e)
    const ev = events.find((e) => e.type === 'vision.relay') as Extract<AgentEvent, { type: 'vision.relay' }>
    expect(ev).toMatchObject({ model: 'mock/vision', described: [{ path: a, name: 'shot.png' }], failed: [], cached: 0 })
    const usage = events.filter((e) => e.type === 'usage') as any[]
    expect(usage.find((u) => u.model === 'mock/vision')).toBeTruthy()
    const userText = JSON.stringify(prompts[0].filter((m: any) => m.role === 'user').pop())
    expect(userText).toContain('Screenshot of a terminal')
    expect(userText).not.toContain('"type":"file"')
    expect(fs.readdirSync(visionCacheDir(home))).toHaveLength(1)
    // next turn: cached, no new relay call and no new event
    const later: AgentEvent[] = []
    for await (const e of s.send('and now?')) later.push(e)
    expect(later.some((e) => e.type === 'vision.relay')).toBe(false)
    expect(relay.calls()).toBe(1)
    expect(resolved).toEqual(['mock/vision'])
    expect(JSON.stringify(prompts[1])).toContain('Screenshot of a terminal')
  })

  it('an unavailable relay is reported once and the turn goes on with paths', async () => {
    const a = path.join(dir, 'shot.png')
    fs.writeFileSync(a, img(4))
    const s = await createSession({
      cwd: dir,
      home: path.join(dir, 'home'),
      model: new ScriptedMockModel([{ text: 'ok' }]),
      modelId: 'mock/scripted',
      store: new JsonlSessionStore(path.join(dir, 'sessions')),
      vision: { relay: 'conn:gone/model' },
      resolveModel: () => {
        throw new Error('No saved connection "gone".')
      },
      agents: false,
    } as any)
    const events: AgentEvent[] = []
    for await (const e of s.send('look', { images: [{ path: a, mediaType: 'image/png' }] })) events.push(e)
    const ev = events.find((e) => e.type === 'vision.relay') as any
    expect(ev.failed[0].error).toContain('No saved connection "gone"')
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
  })

  it('vision models never use the relay; settings read, write and merge vision.relay', async () => {
    const s = await createSession({ cwd: dir, model: new ScriptedMockModel([]), modelId: 'anthropic/claude-sonnet-4-5', vision: { relay: 'mock/vision' }, agents: false } as any)
    expect(s.visionRelay).toBeUndefined()
    expect(cleanRelayModel(' conn:abc/gpt-4o ')).toBe('conn:abc/gpt-4o')
    expect(cleanRelayModel('bad model')).toBeUndefined()
    const file = path.join(dir, 'home', '.ode', 'settings.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ model: 'x', vision: { maxImages: 2 } }))
    expect(setVisionRelay(file, 'openai/gpt-4o')).toBe('openai/gpt-4o')
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ model: 'x', vision: { maxImages: 2, relay: 'openai/gpt-4o' } })
    expect(readVisionRelay(file)).toBe('openai/gpt-4o')
    expect(loadSettings(dir, path.join(dir, 'home')).vision).toMatchObject({ relay: 'openai/gpt-4o', maxImages: 2 })
    setVisionRelay(file, null)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ model: 'x', vision: { maxImages: 2 } })
    expect(() => setVisionRelay(file, 'has space')).toThrow(/relay must be/)
  })
})
