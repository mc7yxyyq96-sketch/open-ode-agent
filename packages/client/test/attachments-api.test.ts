import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient, ApiError, applyEvent, emptyState, historyToItems, type ChatItem } from '../src'

type UserItem = Extract<ChatItem, { kind: 'user' }>

/** a real (tiny) PNG so the header parser reports its size */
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
  const raw = Buffer.alloc((w * 3 + 1) * h, 0x40)
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'att-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'att-home-'))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

async function boot(script: unknown, extra: Record<string, unknown> = {}) {
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any, ...extra }, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}
function until(c: AgentClient, id: string, type: string) {
  const events: WireEvent[] = []
  return new Promise<WireEvent[]>((resolve) => {
    const sub = c.subscribe(id, (e) => {
      events.push(e)
      if (e.type === type) {
        sub.close()
        resolve(events)
      }
    })
  })
}
const err = (p: Promise<unknown>) => p.then(() => undefined, (e) => e as ApiError)
const b64 = (w: number, h: number) => png(w, h).toString('base64')

describe('image attachments over the API (BL-054)', () => {
  it('saves attachments, announces them on turn.start, keeps them in history and serves them', async () => {
    const c = await boot({ turns: [[{ text: 'a grey picture' }]] })
    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    const done = until(c, id, 'done')
    await c.send(id, 'what is this?', undefined, [{ name: 'shot.png', mediaType: 'image/png', data: b64(6, 4) }])
    const events = await done

    const start = events.find((e) => e.type === 'turn.start') as Extract<WireEvent, { type: 'turn.start' }>
    expect(start.images).toHaveLength(1)
    const img = start.images![0]!
    expect(img).toMatchObject({ mediaType: 'image/png', name: 'shot.png', width: 6, height: 4 })
    expect(img.path.startsWith(path.join(home, '.ode', 'attachments'))).toBe(true)
    expect(fs.readFileSync(img.path).equals(png(6, 4))).toBe(true)

    // live state
    let st = emptyState()
    for (const e of events) st = applyEvent(st, e)
    const live = st.items.find((i) => i.kind === 'user') as UserItem
    expect(live.text).toBe('what is this?')
    expect(live.images?.[0]).toMatchObject({ path: img.path, name: 'shot.png' })

    // reopened: the user message keeps the paths, not the bytes
    const d = await c.getSession(id)
    expect(JSON.stringify(d.messages)).not.toMatch(/iVBORw0KGgo/)
    const hist = historyToItems(d.messages as any).items.find((i) => i.kind === 'user') as UserItem
    expect(hist.text).toBe('what is this?')
    expect(hist.images?.[0]).toMatchObject({ path: img.path, mediaType: 'image/png' })

    // served through the image route like tool images
    const blob = await c.toolImage(id, img.path)
    expect(blob.type).toBe('image/png')
    expect((await err(c.toolImage(id, path.join(home, '.ode', 'attachments', 'other.png'))))?.status).toBe(404)
  })

  it('an image alone starts a turn and names the session', async () => {
    const c = await boot({ turns: [[{ text: 'nice' }]] })
    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    const done = until(c, id, 'done')
    await c.send(id, '', undefined, [{ name: 'diagram.png', data: b64(3, 3) }])
    await done
    const d = await c.getSession(id)
    expect(d.meta.title).toBe('Image: diagram.png')
    const hist = historyToItems(d.messages as any).items.filter((i) => i.kind === 'user') as UserItem[]
    expect(hist).toHaveLength(1)
    expect(hist[0]!.images).toHaveLength(1)
  })

  it('refuses bad attachments, empty messages, and images on a running turn without a delivery', async () => {
    const c = await boot({ turns: [[{ text: 'a fairly long answer that streams slowly word by word so the turn stays busy' }]] }, { mockChunkDelayMs: 40 })
    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    const bad = await err(c.send(id, 'x', undefined, [{ name: 'notes.txt', data: Buffer.from('plain text here').toString('base64') }]))
    expect(bad?.status).toBe(400)
    expect(bad?.message).toMatch(/notes.txt is not a PNG/)
    expect((await err(c.send(id, '   ')))?.status).toBe(400)
    expect(fs.existsSync(path.join(home, '.ode', 'attachments'))).toBe(false)

    const done = until(c, id, 'done')
    await c.send(id, 'hi')
    // BL-054c: without a delivery a busy session still refuses; with one the images ride along (queue-images-api)
    const busy = await err(c.send(id, 'and this', undefined, [{ data: b64(2, 2) }]))
    expect(busy?.status).toBe(409)
    await done
  }, 20_000)
})
