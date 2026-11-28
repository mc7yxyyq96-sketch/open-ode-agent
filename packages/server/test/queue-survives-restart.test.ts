// Messages queued behind a running turn survive Open Ode Agent being quit or crashing before the turn ends
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app'
import { loadQueue, queueFile, saveQueue } from '../src/queue-store'

const closers: Array<() => unknown> = []
afterEach(async () => {
  for (const c of closers.splice(0)) await c()
})

function boot(home: string, mockScript: unknown[]) {
  const a = createApp({ home, token: 't', sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, scheduleRunner: 'none', heartbeatMs: 50, modelOptions: { mockScript } } as any)
  let closed: unknown
  const close = () => (closed ??= a.close?.())
  closers.push(close)
  const call = (method: string, url: string, body?: unknown) =>
    a.app.request(url, { method, headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  return { call, close }
}

async function until(fn: () => Promise<boolean>, ms = 8000) {
  const end = Date.now() + ms
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 30))
  }
}

type Detail = { busy: boolean; queue: Array<{ id: string; text: string; kind: string; remember?: false }>; messages: Array<{ role: string; content: unknown }> }

describe('queued messages and a restart', () => {
  it('come back in order after a quit mid-turn, wait (nothing is sent by itself), and can be sent', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-restart-')))
    const a = boot(home, [{ text: 'working', hangMs: 60_000 }])
    const id = ((await (await a.call('POST', '/api/sessions', { cwd: home })).json()) as { meta: { id: string } }).meta.id
    expect((await a.call('POST', `/api/sessions/${id}/messages`, { text: 'long job' })).status).toBe(202)
    await until(async () => ((await (await a.call('GET', `/api/sessions/${id}`)).json()) as Detail).busy)
    expect((await a.call('POST', `/api/sessions/${id}/messages`, { text: 'then check the tests', delivery: 'queue' })).status).toBe(202)
    expect((await a.call('POST', `/api/sessions/${id}/messages`, { text: 'and do not save this one', delivery: 'queue', remember: false })).status).toBe(202)
    expect(fs.existsSync(queueFile(home, id)!)).toBe(true)
    expect(fs.statSync(queueFile(home, id)!).mode & 0o777).toBe(0o600)
    await a.close() // quit while the turn is still running

    const b = boot(home, [{ text: 'tests are fine' }, { text: 'done' }])
    const d = (await (await b.call('GET', `/api/sessions/${id}`)).json()) as Detail
    expect(d.busy).toBe(false)
    expect(d.queue.map((x) => [x.text, x.kind, x.remember])).toEqual([
      ['then check the tests', 'queue', undefined],
      ['and do not save this one', 'queue', false],
    ])
    await new Promise((r) => setTimeout(r, 200))
    expect(((await (await b.call('GET', `/api/sessions/${id}`)).json()) as Detail).queue).toHaveLength(2)

    expect((await b.call('POST', `/api/sessions/${id}/queue/${d.queue[0]!.id}/send`)).status).toBe(202)
    await until(async () => !((await (await b.call('GET', `/api/sessions/${id}`)).json()) as Detail).busy)
    await until(async () => {
      const x = (await (await b.call('GET', `/api/sessions/${id}`)).json()) as Detail
      return !x.busy && x.queue.length === 0
    })
    const after = JSON.stringify(((await (await b.call('GET', `/api/sessions/${id}`)).json()) as Detail).messages)
    // once a turn runs again the rest of the queue follows as usual
    expect(after.indexOf('then check the tests')).toBeGreaterThan(-1)
    expect(after.indexOf('and do not save this one')).toBeGreaterThan(after.indexOf('then check the tests'))
    expect(fs.existsSync(queueFile(home, id)!)).toBe(false)
  })

  it('dropping the last queued message removes the file; deleting the chat removes it too', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-restart-')))
    const a = boot(home, [{ text: 'working', hangMs: 60_000 }])
    const id = ((await (await a.call('POST', '/api/sessions', { cwd: home })).json()) as { meta: { id: string } }).meta.id
    await a.call('POST', `/api/sessions/${id}/messages`, { text: 'long job' })
    await until(async () => ((await (await a.call('GET', `/api/sessions/${id}`)).json()) as Detail).busy)
    const item = (await (await a.call('POST', `/api/sessions/${id}/messages`, { text: 'later', delivery: 'queue' })).json()) as { pending: { id: string } }
    expect(fs.existsSync(queueFile(home, id)!)).toBe(true)
    expect((await a.call('DELETE', `/api/sessions/${id}/queue/${item.pending.id}`)).status).toBeLessThan(300)
    expect(fs.existsSync(queueFile(home, id)!)).toBe(false)
    await a.close()

    saveQueue(home, id, [{ id: 'q1', text: 'left over', kind: 'queue', at: new Date().toISOString() }])
    const b = boot(home, [{ text: 'ok' }])
    expect((await b.call('DELETE', `/api/sessions/${id}`)).status).toBeLessThan(300)
    expect(fs.existsSync(queueFile(home, id)!)).toBe(false)
  })

  it('a damaged or hand-edited queue file is read safely', () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-restart-')))
    const f = queueFile(home, 's1')!
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, '{"version":1,"items":[{"id":"a","te')
    expect(loadQueue(home, 's1')).toEqual([])
    fs.writeFileSync(f, JSON.stringify({ version: 1, items: [null, { id: 'a', text: 'ok', kind: 'steer', at: 'x', images: [{ path: '/etc/passwd', mediaType: 'image/png' }] }, { id: 'b', text: '   ', at: 'x' }, { id: 5, text: 'bad', at: 'x' }] }))
    expect(loadQueue(home, 's1')).toEqual([{ id: 'a', text: 'ok', kind: 'queue', at: 'x' }])
    expect(queueFile(home, '../x')).toBeUndefined()
  })
})
