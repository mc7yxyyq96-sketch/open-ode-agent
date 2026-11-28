import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { beforeEach, describe, expect, it } from 'vitest'
import { createSession, JsonlSessionStore, ScriptedMockModel, userImagesOf, type AgentEvent } from '../src'

/** a real (tiny) PNG */
function png(w: number, h: number): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (b: Buffer) => {
    let c = 0xffffffff
    for (const x of b) c = table[(c ^ x) & 0xff]! ^ (c >>> 8)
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-steer-img-'))
  fs.writeFileSync(path.join(dir, 'a.txt'), 'alpha\n')
})

function spy(model: ScriptedMockModel) {
  const seen: any[][] = []
  const orig = (model as any).doStream.bind(model)
  ;(model as any).doStream = (o: any) => (seen.push(o.prompt), orig(o))
  return seen
}

describe('steering messages with images (BL-054c)', () => {
  it('a steer with images reaches a vision model as pictures and is recorded on the user message', async () => {
    const f = path.join(dir, 'mock-up.png')
    fs.writeFileSync(f, png(4, 3))
    const model = new ScriptedMockModel({ turns: [[{ text: 'Reading.', toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }] }], [{ text: 'Matched the mock-up.' }]] })
    const seen = spy(model)
    const s = createSession({ cwd: dir, model, modelId: 'mock/scripted', skillDirs: [], mode: 'auto', store: new JsonlSessionStore(path.join(dir, 'sessions')), vision: { enabled: true } } as any)
    const img = { path: f, mediaType: 'image/png', name: 'mock-up.png', width: 4, height: 3 }
    const events: AgentEvent[] = []
    for await (const e of s.send('fix the header')) {
      events.push(e)
      if (e.type === 'tool.call') {
        s.steer('like this one', undefined, [img])
        expect(s.pendingSteers()[0]!.images).toEqual([img])
      }
    }
    const applied = events.find((e) => e.type === 'steer.applied') as Extract<AgentEvent, { type: 'steer.applied' }>
    expect(applied.text).toBe('like this one')
    expect(applied.images).toEqual([img])
    const users = s.messages().filter((m) => m.role === 'user')
    expect(userImagesOf(users[1] as any)).toEqual([img])
    const last = seen[1]!.filter((m) => m.role === 'user').pop()
    expect(last.content.some((p: any) => p.type === 'file' && p.mediaType === 'image/png')).toBe(true)
  })

  it('image-only steers are accepted, merge with text steers, and come back with their images when undelivered', async () => {
    const f = path.join(dir, 'b.png')
    fs.writeFileSync(f, png(2, 2))
    const img = { path: f, mediaType: 'image/png', name: 'b.png' }
    const model = new ScriptedMockModel({ turns: [[{ text: 'Reading.', toolCalls: [{ name: 'Read', input: { file_path: 'a.txt' } }] }], [{ text: 'ok' }]] })
    const seen = spy(model)
    const s = createSession({ cwd: dir, model, modelId: 'mock/scripted', skillDirs: [], mode: 'auto', store: new JsonlSessionStore(path.join(dir, 'sessions')) } as any)
    expect(() => s.steer('  ', undefined, [])).toThrow(/no turn is running|empty/)
    const events: AgentEvent[] = []
    for await (const e of s.send('look')) {
      events.push(e)
      if (e.type === 'tool.call') {
        s.steer('', undefined, [img])
        s.steer('and this note')
        expect(() => s.steer('   ')).toThrow(/empty/)
      }
    }
    const applied = events.find((e) => e.type === 'steer.applied') as any
    expect(applied.text).toBe('and this note')
    expect(applied.images).toEqual([img])
    // text-only model: the path is in the note, not a picture
    const last = seen[1]!.filter((m) => m.role === 'user').pop()
    expect(last.content.some((p: any) => p.type === 'file')).toBe(false)
    expect(JSON.stringify(last.content)).toContain('b.png')

    // stopped before delivery: the steer comes back with its images
    const ctrl = new AbortController()
    const back: AgentEvent[] = []
    for await (const e of s.send('again', { signal: ctrl.signal })) {
      back.push(e)
      if (e.type === 'step.start' && !s.pendingSteers().length && !back.some((x) => x.type === 'steer.unapplied')) {
        s.steer('', 'k1', [img])
        ctrl.abort()
      }
    }
    const un = back.find((e) => e.type === 'steer.unapplied') as any
    expect(un.items).toMatchObject([{ id: 'k1', text: '', images: [img] }])
  })
})
