// A message sent to steer the running turn ("tell it now") is not lost when Open Ode Agent crashes, is force-quit or the
// computer loses power before the turn gets it: it comes back as a queued message, like after a normal quit
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app'
import { loadQueue, queueFile, } from '../src/queue-store'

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

type Detail = { busy: boolean; queue: Array<{ id: string; text: string; kind: string; images?: Array<{ path: string }> }>; messages: Array<{ role: string; content: unknown }> }
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const tmpHome = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'steer-crash-')))

async function busyChat(home: string, script: unknown[]) {
  const a = boot(home, script)
  const id = ((await (await a.call('POST', '/api/sessions', { cwd: home })).json()) as { meta: { id: string } }).meta.id
  expect((await a.call('POST', `/api/sessions/${id}/messages`, { text: 'long job' })).status).toBe(202)
  await until(async () => ((await (await a.call('GET', `/api/sessions/${id}`)).json()) as Detail).busy)
  const get = async () => (await (await a.call('GET', `/api/sessions/${id}`)).json()) as Detail
  return { a, id, get }
}

describe('steering messages and a crash', () => {
  it('come back first in the queue (with their picture) after a crash mid-turn, wait, and can be sent', async () => {
    const home = tmpHome()
    const { a, id, get } = await busyChat(home, [{ text: 'working', hangMs: 60_000 }])
    const steer = await a.call('POST', `/api/sessions/${id}/messages`, { text: 'also fix the readme', delivery: 'steer', attachments: [{ name: 'shot.png', mediaType: 'image/png', data: PNG }] })
    expect(steer.status).toBe(202)
    expect(((await steer.json()) as { pending: { kind: string } }).pending.kind).toBe('steer')
    expect((await a.call('POST', `/api/sessions/${id}/messages`, { text: 'then run the tests', delivery: 'queue' })).status).toBe(202)
    expect((await get()).queue.map((x) => x.kind)).toEqual(['steer', 'queue'])
    expect(fs.statSync(queueFile(home, id)!).mode & 0o777).toBe(0o600)

    // crash: the first process never ends its turn (no close); a new one starts on the same files
    const b = boot(home, [{ text: 'readme fixed' }, { text: 'tests pass' }])
    const d = (await (await b.call('GET', `/api/sessions/${id}`)).json()) as Detail
    expect(d.busy).toBe(false)
    expect(d.queue.map((x) => [x.text, x.kind])).toEqual([
      ['also fix the readme', 'queue'],
      ['then run the tests', 'queue'],
    ])
    expect(d.queue[0]!.images).toHaveLength(1)
    expect(fs.existsSync(d.queue[0]!.images![0]!.path)).toBe(true)
    await new Promise((r) => setTimeout(r, 200))
    expect(((await (await b.call('GET', `/api/sessions/${id}`)).json()) as Detail).queue).toHaveLength(2) // nothing sent by itself

    expect((await b.call('POST', `/api/sessions/${id}/queue/${d.queue[0]!.id}/send`)).status).toBe(202)
    await until(async () => {
      const x = (await (await b.call('GET', `/api/sessions/${id}`)).json()) as Detail
      return !x.busy && x.queue.length === 0
    })
    const after = JSON.stringify(((await (await b.call('GET', `/api/sessions/${id}`)).json()) as Detail).messages)
    expect(after.indexOf('also fix the readme')).toBeGreaterThan(-1)
    expect(after.indexOf('then run the tests')).toBeGreaterThan(after.indexOf('also fix the readme'))
    expect(fs.existsSync(queueFile(home, id)!)).toBe(false)
  })

  it('a steer the turn already got is not brought back after a crash', async () => {
    const home = tmpHome()
    const { a, id, get } = await busyChat(home, [{ text: 'working', hangMs: 400 }, { text: 'on it', hangMs: 60_000 }])
    expect((await a.call('POST', `/api/sessions/${id}/messages`, { text: 'use the small screen too', delivery: 'steer' })).status).toBe(202)
    expect(fs.existsSync(queueFile(home, id)!)).toBe(true)
    await until(async () => JSON.stringify((await get()).messages).includes('use the small screen too'))
    await until(async () => (await get()).queue.length === 0)
    expect(fs.existsSync(queueFile(home, id)!)).toBe(false)

    const b = boot(home, [{ text: 'ok' }])
    const d = (await (await b.call('GET', `/api/sessions/${id}`)).json()) as Detail
    expect(d.queue).toEqual([])
  })

  it('dropping a steer or turning it into a queued message is saved too', async () => {
    const home = tmpHome()
    const { a, id } = await busyChat(home, [{ text: 'working', hangMs: 60_000 }])
    const one = ((await (await a.call('POST', `/api/sessions/${id}/messages`, { text: 'never mind', delivery: 'steer' })).json()) as { pending: { id: string } }).pending
    const two = ((await (await a.call('POST', `/api/sessions/${id}/messages`, { text: 'after this, push', delivery: 'steer' })).json()) as { pending: { id: string } }).pending
    expect(loadQueue(home, id).map((x) => x.text)).toEqual(['never mind', 'after this, push'])
    expect((await a.call('DELETE', `/api/sessions/${id}/queue/${one.id}`)).status).toBeLessThan(300)
    expect((await a.call('PATCH', `/api/sessions/${id}/queue/${two.id}`, { kind: 'queue', text: 'after this, push to main' })).status).toBeLessThan(300)
    const b = boot(home, [{ text: 'ok' }])
    const d = (await (await b.call('GET', `/api/sessions/${id}`)).json()) as Detail
    expect(d.queue.map((x) => [x.id, x.text, x.kind])).toEqual([[two.id, 'after this, push to main', 'queue']])
  })

  it('a normal quit still puts each steer back once', async () => {
    const home = tmpHome()
    const { a, id } = await busyChat(home, [{ text: 'working', hangMs: 60_000 }])
    await a.call('POST', `/api/sessions/${id}/messages`, { text: 'check the logs first', delivery: 'steer' })
    await a.call('POST', `/api/sessions/${id}/messages`, { text: 'then tidy up', delivery: 'queue' })
    await a.close()
    const b = boot(home, [{ text: 'ok' }])
    const d = (await (await b.call('GET', `/api/sessions/${id}`)).json()) as Detail
    expect(d.queue.map((x) => [x.text, x.kind])).toEqual([
      ['check the logs first', 'queue'],
      ['then tidy up', 'queue'],
    ])

  })
})

it('retains the privacy switch through editing, queue conversion, stop and recovery', async () => {
  const home = tmpHome()
  const { a, id, get } = await busyChat(home, [{ text: 'working', hangMs: 60_000 }])
  const request = (method: string, route: string, body?: unknown) => a.call(method, '/api/sessions/' + id + route, body)
  const res = await request('POST', '/messages', { text: 'private preference', delivery: 'steer', remember: false })
  const { pending } = (await res.json()) as { pending: { id: string } }
  const route = '/queue/' + pending.id
  expect(pending).toMatchObject({ kind: 'steer', remember: false })
  expect(loadQueue(home, id)).toMatchObject([{ kind: 'queue', remember: false }])
  for (const kind of ['queue', 'steer']) {
    const edited = await request('PATCH', route, { kind, text: 'updated private preference' })
    expect(await edited.json()).toMatchObject({ kind, remember: false })
  }
  await request('POST', '/abort')
  await until(async () => !(await get()).busy)
  expect((await get()).queue).toMatchObject([{ kind: 'queue', remember: false, text: 'updated private preference' }])
  await a.close()
  const b = boot(home, [{ text: 'okay' }])
  const url = '/api/sessions/' + id
  expect((await b.call('POST', url + route + '/send')).status).toBe(202)
  const read = async () => (await (await b.call('GET', url)).json()) as Detail
  await until(async () => !(await read()).busy)
  expect(await read()).toMatchObject({ queue: [], meta: { notRemembered: [{ by: 'switch' }] } })
})
