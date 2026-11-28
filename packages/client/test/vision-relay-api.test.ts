import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient, ApiError, applyEvent, emptyState, type ChatItem } from '../src'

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

describe('vision relay over the API (BL-054b)', () => {
  it('PUT /api/vision/relay saves the relay; a text-only session gets descriptions, a relay row with tokens, and detail.visionRelay', async () => {
    const c = await boot({ turns: [[{ text: 'I read the description' }]], imageDescription: 'A grey square with no text.' })
    expect((await c.roles(dir)).userVisionRelay).toBeUndefined()
    expect((await err(c.setVisionRelay('nope/x')))?.status).toBe(400)
    expect((await err(c.setVisionRelay('bad model!')))?.status).toBe(400)
    await c.setVisionRelay('mock/vision')
    const file = path.join(home, '.ode', 'settings.json')
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).vision).toEqual({ relay: 'mock/vision' })
    expect(await c.roles(dir)).toMatchObject({ userVisionRelay: 'mock/vision', visionRelay: 'mock/vision' })

    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    const done = until(c, id, 'done')
    await c.send(id, 'what is this?', undefined, [{ name: 'shot.png', mediaType: 'image/png', data: b64(4, 4) }])
    const events = await done
    const relay = events.find((e) => e.type === 'vision.relay') as Extract<WireEvent, { type: 'vision.relay' }>
    expect(relay).toMatchObject({ model: 'mock/vision', cached: 0, failed: [] })
    expect(relay.described.map((d) => d.name)).toEqual(['shot.png'])

    let st = emptyState()
    for (const e of events) st = applyEvent(st, e)
    const row = st.items.find((i) => i.kind === 'relay') as Extract<ChatItem, { kind: 'relay' }>
    expect(row).toMatchObject({ model: 'mock/vision', described: ['shot.png'] })
    expect(row.tokens).toBeGreaterThan(0)
    const user = st.items.find((i) => i.kind === 'user') as UserItem
    expect(user.images?.[0]?.describedBy).toBe('mock/vision')

    const d = await c.getSession(id)
    expect(d.visionRelay).toBe('mock/vision')
    // the description is in the prompt the model saw, not in the saved history
    expect(JSON.stringify(d.messages)).not.toMatch(/A grey square/)

    await c.setVisionRelay(null)
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).vision).toBeUndefined()
    expect((await c.roles(dir)).userVisionRelay).toBeUndefined()
  }, 20_000)
})
