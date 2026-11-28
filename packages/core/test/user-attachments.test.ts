import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import type { ModelMessage } from 'ai'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  attachmentDir,
  AttachmentError,
  attachToolImages,
  countToolImages,
  createSession,
  decodeAttachments,
  JsonlSessionStore,
  MAX_ATTACHMENTS,
  saveAttachments,
  ScriptedMockModel,
  sniffImageType,
  userImagesOf,
  type ToolImage,
} from '../src'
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-attach-'))
})

const userMsg = (text: string, images: ToolImage[]): ModelMessage => ({ role: 'user', content: [{ type: 'text', text, providerOptions: { agent: { images } } }] }) as any

describe('user image attachments (BL-054)', () => {
  it('sniffs the type from the bytes', () => {
    expect(sniffImageType(png(2, 2))).toBe('image/png')
    expect(sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe('image/jpeg')
    expect(sniffImageType(Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1'))).toBe('image/gif')
    const webp = Buffer.alloc(16)
    webp.write('RIFF', 0, 'ascii')
    webp.write('WEBP', 8, 'ascii')
    expect(sniffImageType(webp)).toBe('image/webp')
    expect(sniffImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeUndefined()
  })

  it('decodes, checks and labels attachments', () => {
    const b64 = png(3, 2).toString('base64')
    expect(decodeAttachments(undefined)).toEqual([])
    const [a, b] = decodeAttachments([{ name: 'shot.png', mediaType: 'image/png', data: b64 }, { data: `data:image/png;base64,${b64}` }])
    expect(a).toMatchObject({ name: 'shot.png', mediaType: 'image/png' })
    expect(a!.bytes.equals(png(3, 2))).toBe(true)
    expect(b!.name).toBe('image 2')
    expect(() => decodeAttachments('nope')).toThrow(AttachmentError)
    expect(() => decodeAttachments(Array.from({ length: MAX_ATTACHMENTS + 1 }, () => ({ data: b64 })))).toThrow(/at most 6/)
    expect(() => decodeAttachments([{ name: 'x.txt', data: Buffer.from('hello there').toString('base64') }])).toThrow(/x.txt is not a PNG/)
    expect(() => decodeAttachments([{ name: 'a.jpg', mediaType: 'image/jpeg', data: b64 }])).toThrow(/says image\/jpeg but is image\/png/)
    expect(() => decodeAttachments([{ name: 'e.png', data: '' }])).toThrow(/no image data/)
    expect(() => decodeAttachments([{ name: 'big.png', data: 'A'.repeat(6_100_000) }])).toThrow(/larger than 4.5 MB/)
  })

  it('saves attachments privately under the home, one dir per session', () => {
    const home = path.join(dir, 'home')
    const saved = saveAttachments(home, 'sess/1', decodeAttachments([{ name: 'shot.png', data: png(5, 4).toString('base64') }]))
    expect(saved).toHaveLength(1)
    const s = saved[0]!
    expect(path.dirname(s.path)).toBe(attachmentDir(home, 'sess/1'))
    expect(attachmentDir(home, 'sess/1')).toBe(path.join(home, '.ode', 'attachments', 'sess_1'))
    expect(s).toMatchObject({ mediaType: 'image/png', width: 5, height: 4, name: 'shot.png', bytes: png(5, 4).byteLength })
    expect(s.path.endsWith('.png')).toBe(true)
    expect(fs.readFileSync(s.path).equals(png(5, 4))).toBe(true)
    if (process.platform !== 'win32') {
      expect(fs.statSync(s.path).mode & 0o777).toBe(0o600)
      expect(fs.statSync(path.dirname(s.path)).mode & 0o777).toBe(0o700)
    }
    expect(saveAttachments(home, 'x', [])).toEqual([])
  })

  it('vision models get the picture after the text; the bookkeeping is dropped', () => {
    const f = path.join(dir, 'a.png')
    fs.writeFileSync(f, png(4, 3))
    const msgs = [userMsg('what is this?', [{ path: f, mediaType: 'image/png', width: 4, height: 3 }])]
    expect(countToolImages(msgs)).toBe(1)
    expect(userImagesOf(msgs[0] as any)).toHaveLength(1)
    const { messages, report } = attachToolImages(msgs, { vision: true })
    const parts = (messages[0] as any).content
    expect(parts[0]).toEqual({ type: 'text', text: 'what is this?' })
    expect(parts[1]).toMatchObject({ type: 'file', mediaType: 'image/png', filename: 'a.png', data: { type: 'data', data: png(4, 3).toString('base64') } })
    expect(report).toEqual({ attached: 1, omitted: 0, missing: 0, described: 0 })
    // an image-only message has no empty text part
    const only = attachToolImages([userMsg('', [{ path: f, mediaType: 'image/png' }])], { vision: true }).messages
    expect((only[0] as any).content.map((p: any) => p.type)).toEqual(['file'])
  })

  it('text-only models get a note with the path', () => {
    const f = path.join(dir, 'a.png')
    fs.writeFileSync(f, png(4, 3))
    const { messages, report } = attachToolImages([userMsg('look', [{ path: f, mediaType: 'image/png', width: 4, height: 3 }])], { vision: false })
    expect((messages[0] as any).content).toEqual([{ type: 'text', text: `look\n[the user attached image a.png, 4×3, saved at ${f}; this model can't view images]` }])
    expect(report.attached).toBe(0)
  })

  it('BL-105: notes and file parts use the original name the user attached, not the stored file name', () => {
    const f = path.join(dir, 'mvx1-abc.png')
    fs.writeFileSync(f, png(4, 3))
    const img = { path: f, mediaType: 'image/png', width: 4, height: 3, name: 'login [error].png' } as ToolImage
    const text = attachToolImages([userMsg('look', [img])], { vision: false }).messages
    expect((text[0] as any).content[0].text).toBe(`look\n[the user attached image login error .png, 4×3, saved at ${f}; this model can't view images]`)
    const pic = attachToolImages([userMsg('look', [img])], { vision: true }).messages
    expect((pic[0] as any).content[1]).toMatchObject({ type: 'file', filename: 'login error .png' })
  })

  it('shares the image budget with tool images, newest first, and notes missing files', () => {
    const f = path.join(dir, 'a.png')
    fs.writeFileSync(f, png(4, 3))
    const gone = path.join(dir, 'gone.png')
    const msgs = [userMsg('old', [{ path: f, mediaType: 'image/png' }]), userMsg('new', [{ path: f, mediaType: 'image/png' }]), userMsg('missing', [{ path: gone, mediaType: 'image/png' }])]
    const { messages, report } = attachToolImages(msgs, { vision: true, maxImages: 1 })
    expect((messages[1] as any).content.map((p: any) => p.type)).toEqual(['text', 'file'])
    expect((messages[2] as any).content[0].text).toContain(`attached image ${gone} is no longer on disk`)
    expect((messages[0] as any).content[0].text).toContain('earlier attached image a.png left out to save context')
    expect(report).toEqual({ attached: 1, omitted: 1, missing: 1, described: 0 })
  })

  it('a session records sent images on the user message and the model receives them', async () => {
    const f = path.join(dir, 'a.png')
    fs.writeFileSync(f, png(4, 3))
    const model = new ScriptedMockModel({ turns: [[{ text: 'a grey square' }]] } as any)
    const seen: any[] = []
    const orig = (model as any).doStream.bind(model)
    ;(model as any).doStream = (o: any) => (seen.push(o.prompt), orig(o))
    const s = await createSession({ cwd: dir, model, modelId: 'mock/scripted', store: new JsonlSessionStore(path.join(dir, 'sessions')), vision: { enabled: true } } as any)
    for await (const _ of s.send('what is it?', { images: [{ path: f, mediaType: 'image/png', width: 4, height: 3 }] })) void _
    const user = s.messages().find((m) => m.role === 'user')!
    expect(userImagesOf(user as any)).toEqual([{ path: f, mediaType: 'image/png', width: 4, height: 3 }])
    const prompt = seen[0] as any[]
    const last = prompt.filter((m) => m.role === 'user').pop()
    expect(last.content.some((p: any) => p.type === 'file' && p.mediaType === 'image/png')).toBe(true)
  })
})
