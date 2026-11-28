// settings.json gets a JSON mistake after chats exist: the chats still open (history readable); sending says why
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app'

const closers: Array<() => unknown> = []
afterEach(async () => {
  for (const c of closers.splice(0)) await c()
})

function boot(home: string) {
  const a = createApp({ home, token: 't', sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, scheduleRunner: 'none', heartbeatMs: 50, modelOptions: { mockScript: [{ text: 'hello there' }] } } as any)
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

describe('settings.json broken after the chat was made', () => {
  it('after a restart the chat opens with its history, and sending says which file is broken (409, not a raw 400)', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sinv-open-')))
    const first = boot(home)
    const id = ((await (await first.call('POST', '/api/sessions', { cwd: home })).json()) as { meta: { id: string } }).meta.id
    expect((await first.call('POST', `/api/sessions/${id}/messages`, { text: 'hi' })).status).toBe(202)
    await until(async () => !((await (await first.call('GET', `/api/sessions/${id}`)).json()) as { busy: boolean }).busy)
    await first.close()

    const file = path.join(home, '.ode', 'settings.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const broken = '{\n  "memory": { "enabled": false },\n}\n'
    fs.writeFileSync(file, broken)
    const again = boot(home)
    const open = await again.call('GET', `/api/sessions/${id}`)
    expect(open.status).toBe(200)
    const d = (await open.json()) as { messages: Array<{ role: string }>; busy: boolean; learningSettings: { memory: boolean } }
    expect(d.messages.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(d.busy).toBe(false)
    expect(d.learningSettings).toEqual({ memory: true, experience: true })

    const send = await again.call('POST', `/api/sessions/${id}/messages`, { text: 'more' })
    expect(send.status).toBe(409)
    const j = (await send.json()) as { error: string; code: string }
    expect(j.code).toBe('settings_invalid')
    expect(j.error).toContain(`Open Ode Agent can't read ${file}: it is not valid JSON (line 3 column 1).`)
    // not left claimed: once the file is fixed the same chat takes the message
    expect(((await (await again.call('GET', `/api/sessions/${id}`)).json()) as { busy: boolean }).busy).toBe(false)
    fs.writeFileSync(file, '{\n  "memory": { "enabled": false }\n}\n')
    expect((await again.call('POST', `/api/sessions/${id}/messages`, { text: 'more' })).status).toBe(202)
    expect(fs.readFileSync(file, 'utf8')).not.toBe(broken)
  })
})
