import fs from 'node:fs'
import zlib from 'node:zlib'
import os from 'node:os'
import path from 'node:path'
import { AgentClient, applyEvent, emptyState, historyToItems, type ChatState } from '../src'
import type { MockStep } from '@ode/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'

let dir: string
let home: string
const servers: RunningServer[] = []

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-srv-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-srv-home-'))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

async function boot(mockScript: unknown, extra: Record<string, unknown> = {}) {
  const s = await startServer({
    home,
    sessionsDir: path.join(home, 'sessions'),
    skillDirs: [],
    env: { ODE_MOCK_SCRIPT: 'inline' },
    modelOptions: { mockScript: mockScript as any },
    heartbeatMs: 50,
    ...extra,
  })
  servers.push(s)
  return { s, c: new AgentClient(s.url, s.token) }
}

/** Collect events until `until` returns true; respond to them via `on`. */
function collect(c: AgentClient, id: string, until: (e: WireEvent) => boolean, on?: (e: WireEvent) => void | Promise<void>) {
  const events: WireEvent[] = []
  let sub!: ReturnType<AgentClient['subscribe']>
  const finished = new Promise<WireEvent[]>((resolve, reject) => {
    sub = c.subscribe(id, async (e) => {
      events.push(e)
      try {
        await on?.(e)
      } catch (err) {
        reject(err)
      }
      if (until(e)) {
        sub.close()
        resolve(events)
      }
    })
    sub.done.catch(reject)
  })
  const ready = new Promise<void>((r) => {
    const t = setInterval(() => {
      if (events.some((e) => e.type === 'hello')) {
        clearInterval(t)
        r()
      }
    }, 5)
  })
  return { finished, ready }
}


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
const att = (name: string, w = 3, h = 2) => ({ name, mediaType: 'image/png', data: png(w, h).toString('base64') })

const questions = [{ question: 'Which format?', options: [{ label: 'CSV' }, { label: 'JSON' }] }]
// the AskUserQuestion holds the turn open, so the test can steer and queue deterministically
const script: MockStep[] = [{ text: 'One thing first.', toolCalls: [{ name: 'AskUserQuestion', input: { questions } }] }, { text: 'Done.' }]

describe('images on queued and steering messages (BL-054c)', () => {
  it('queued images run with their turn, steering images join the running turn, thumbnails are served while pending', async () => {
    const { c } = await boot(script)
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    let state: ChatState = emptyState()
    let dones = 0
    const { finished, ready } = collect(
      c,
      id,
      (e) => e.type === 'done' && ++dones === 2,
      async (e) => {
        state = applyEvent(state, e)
        if (e.type !== 'question.request') return
        await expect(c.send(id, 'no delivery', undefined, [att('x.png')])).rejects.toThrow(/already running/)
        const q = await c.send(id, '', 'queue', [att('later.png', 5, 4)])
        expect(q.pending).toMatchObject({ kind: 'queue', text: '', images: [{ name: 'later.png', mediaType: 'image/png', width: 5, height: 4 }] })
        const s = await c.send(id, 'like this', 'steer', [att('now.png'), att('extra.png')])
        expect(s.pending!.images!.map((i) => i.name)).toEqual(['now.png', 'extra.png'])
        // a pending image is served for the queue thumbnail before it is in the history
        expect((await c.toolImage(id, q.pending!.images![0]!.path)).type).toBe('image/png')
        // take one image off the steer; an item can't end up with neither text nor images
        const extra = s.pending!.images![1]!.path
        expect((await c.updateQueued(id, s.pending!.id, { removeImages: [extra] })).images!.map((i) => i.name)).toEqual(['now.png'])
        await expect(c.updateQueued(id, q.pending!.id, { removeImages: [q.pending!.images![0]!.path] })).rejects.toThrow(/non-empty/)
        // steer → queue → steer keeps the images
        expect((await c.updateQueued(id, s.pending!.id, { kind: 'queue' })).images).toHaveLength(1)
        expect((await c.updateQueued(id, s.pending!.id, { kind: 'steer' })).images).toHaveLength(1)
        const d = await c.getSession(id)
        expect(d.queue.map((x) => [x.kind, x.text, x.images?.map((i) => i.name)])).toEqual([
          ['steer', 'like this', ['now.png']],
          ['queue', '', ['later.png']],
        ])
        expect(state.queue[0]!.images).toHaveLength(1)
        await c.answerQuestion(id, e.requestId, { answers: [{ selected: ['CSV'] }] })
      },
    )
    await ready
    await c.send(id, 'export')
    const events = await finished
    const applied = events.find((e) => e.type === 'steer.applied') as any
    expect(applied.images.map((i: any) => i.name)).toEqual(['now.png'])
    const starts = events.filter((e) => e.type === 'turn.start') as any[]
    expect(starts).toHaveLength(2)
    expect(starts[1].images.map((i: any) => i.name)).toEqual(['later.png'])
    const users = state.items.filter((i) => i.kind === 'user') as any[]
    expect(users.map((u) => [u.text, !!u.steered, (u.images ?? []).map((i: any) => i.name)])).toEqual([
      ['export', false, []],
      ['like this', true, ['now.png']],
      ['', false, ['later.png']],
    ])
    // reopened history keeps both
    const d = await c.getSession(id)
    expect(d.meta.title).toBe('export')
    const h = historyToItems(d.messages).items.filter((i) => i.kind === 'user') as any[]
    expect(h.map((u) => (u.images ?? []).map((i: any) => i.name))).toEqual([[], ['now.png'], ['later.png']])
  })

  it('after a stop the undelivered steer keeps its images in the queue and send-now delivers them', async () => {
    const { c } = await boot(script)
    const { id } = (await c.createSession({ cwd: dir, provider: 'mock' })).meta
    const { finished, ready } = collect(
      c,
      id,
      (e) => e.type === 'done',
      async (e) => {
        if (e.type !== 'question.request') return
        await c.send(id, 'see attached', 'steer', [att('shot.png')])
        await c.abort(id)
      },
    )
    await ready
    await c.send(id, 'export')
    await finished
    await new Promise((r) => setTimeout(r, 150))
    const d = await c.getSession(id)
    expect(d.queue.map((x) => [x.kind, x.text, x.images?.map((i) => i.name)])).toEqual([['queue', 'see attached', ['shot.png']]])
    const second = collect(c, id, (e) => e.type === 'done', async (e) => {
      if (e.type === 'question.request') await c.answerQuestion(id, e.requestId, { skipped: true })
    })
    await second.ready
    await c.sendQueued(id, d.queue[0]!.id)
    const ev = await second.finished
    const start = ev.find((e) => e.type === 'turn.start') as any
    expect(start.text).toBe('see attached')
    expect(start.images.map((i: any) => i.name)).toEqual(['shot.png'])
  })
})
