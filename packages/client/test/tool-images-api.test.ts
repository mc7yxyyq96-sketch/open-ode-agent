import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient, ApiError, applyEvent, emptyState, historyToItems, type ToolItem } from '../src'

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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'timg-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'timg-home-'))
  fs.writeFileSync(path.join(dir, 'shot.png'), png(6, 4))
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'not for you\n')
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

const script = { turns: [[{ toolCalls: [{ name: 'Read', input: { file_path: 'shot.png' } }] }, { text: 'looked at it' }]] }

async function boot() {
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}
async function turn(c: AgentClient, id: string, text: string) {
  const events: WireEvent[] = []
  const done = new Promise<void>((resolve) => {
    const sub = c.subscribe(id, (e) => {
      events.push(e)
      if (e.type === 'done') {
        sub.close()
        resolve()
      }
    })
  })
  await c.send(id, text)
  await done
  return events
}
const statusOf = async (p: Promise<unknown>) => {
  try {
    await p
    return 200
  } catch (e) {
    return e instanceof ApiError ? e.status : -1
  }
}

describe('tool images over the API (BL-061b)', () => {
  it('streams images on tool.result, keeps them in history, and serves only recorded files', async () => {
    const c = await boot()
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    const events = await turn(c, id, 'look at shot.png')
    const file = path.join(dir, 'shot.png')

    const res = events.find((e) => e.type === 'tool.result') as Extract<WireEvent, { type: 'tool.result' }>
    expect(res.images).toEqual([{ path: file, mediaType: 'image/png', width: 6, height: 4, bytes: fs.statSync(file).size }])
    expect(res.imagesToModel).toBe(false) // the mock model is text-only

    // live state
    let st = emptyState()
    for (const e of events) st = applyEvent(st, e)
    const live = st.items.find((i) => i.kind === 'tool') as ToolItem
    expect(live.images?.[0]?.path).toBe(file)
    expect(live.imagesToModel).toBe(false)

    // reopened history
    const d = await c.getSession(id)
    expect(d.vision).toBe(false)
    const hist = historyToItems(d.messages as any).items.find((i) => i.kind === 'tool') as ToolItem
    expect(hist.images).toEqual(res.images)
    expect(JSON.stringify(d.messages)).not.toMatch(/iVBORw0KGgo/) // no base64 stored

    // the image route
    const blob = await c.toolImage(id, file)
    expect(blob.type).toBe('image/png')
    expect(Buffer.from(await blob.arrayBuffer()).equals(fs.readFileSync(file))).toBe(true)
    expect(await statusOf(c.toolImage(id, path.join(dir, 'secret.txt')))).toBe(404)
    expect(await statusOf(c.toolImage(id, '/etc/passwd'))).toBe(404)
    expect(await statusOf(c.toolImage('nope', file))).toBe(404)
    fs.rmSync(file)
    expect(await statusOf(c.toolImage(id, file))).toBe(410)
  })

  it('reports vision from settings before the session is built', async () => {
    fs.mkdirSync(path.join(dir, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.ode', 'settings.json'), JSON.stringify({ vision: { enabled: true } }))
    const c = await boot()
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    expect((await c.getSession(id)).vision).toBe(true)
    const events = await turn(c, id, 'look at shot.png')
    const res = events.find((e) => e.type === 'tool.result') as Extract<WireEvent, { type: 'tool.result' }>
    expect(res.imagesToModel).toBe(true)
  })

  it('needs the bearer token', async () => {
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
    servers.push(s)
    const r = await fetch(`${s.url}/api/sessions/x/image?path=${encodeURIComponent(path.join(dir, 'shot.png'))}`)
    expect(r.status).toBe(401)
  })
})
