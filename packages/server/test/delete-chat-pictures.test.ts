// Deleting a chat in the app frees the pictures you attached to it (they used to stay on disk for good),
// but a fork of the chat keeps showing them
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { attachmentDir } from '@ode/core'
import { createApp } from '../src/app'

const closers: Array<() => unknown> = []
afterEach(async () => {
  for (const c of closers.splice(0)) await c()
})

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
type Detail = { busy: boolean; meta: { id: string }; messages: Array<{ role: string; content: unknown }> }

function boot(mockScript: unknown[]) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'delete-pictures-')))
  const a = createApp({ home, token: 't', sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, scheduleRunner: 'none', heartbeatMs: 50, modelOptions: { mockScript } } as any)
  closers.push(() => a.close?.())
  const call = async (method: string, url: string, body?: unknown) => {
    const r = await a.app.request(url, { method, headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any }
  }
  return { home, call }
}

async function chatWithPicture(a: ReturnType<typeof boot>) {
  const id = (await a.call('POST', '/api/sessions', { cwd: a.home })).body.meta.id as string
  expect((await a.call('POST', `/api/sessions/${id}/messages`, { text: 'what is this', attachments: [{ name: 'shot.png', mediaType: 'image/png', data: PNG }] })).status).toBe(202)
  const end = Date.now() + 8000
  while (((await a.call('GET', `/api/sessions/${id}`)).body as Detail).busy) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 30))
  }
  const files = fs.readdirSync(attachmentDir(a.home, id))
  expect(files).toHaveLength(1)
  return { id, file: path.join(attachmentDir(a.home, id), files[0]!) }
}

describe('deleting a chat and its pictures', () => {
  it('the pictures and their folder go with the chat', async () => {
    const a = boot([{ text: 'a dot' }])
    const { id, file } = await chatWithPicture(a)
    expect((await a.call('DELETE', `/api/sessions/${id}`)).status).toBe(200)
    expect(fs.existsSync(file)).toBe(false)
    expect(fs.existsSync(attachmentDir(a.home, id))).toBe(false)
  })

  it('a fork keeps showing the picture after the original is deleted; deleting the fork too then frees it', async () => {
    const a = boot([{ text: 'a dot' }, { text: 'still a dot' }])
    const { id, file } = await chatWithPicture(a)
    const fork = (await a.call('POST', `/api/sessions/${id}/fork`, {})).body.session.meta.id as string
    expect((await a.call('DELETE', `/api/sessions/${id}`)).status).toBe(200)
    expect(fs.existsSync(file)).toBe(true)
    const img = await a.call('GET', `/api/sessions/${fork}/image?path=${encodeURIComponent(file)}`)
    expect(img.status).toBe(200)
    expect((await a.call('DELETE', `/api/sessions/${fork}`)).status).toBe(200)
    expect(fs.existsSync(file)).toBe(false) // the last chat using the original's picture is gone
    expect(fs.existsSync(attachmentDir(a.home, id))).toBe(false)
  })

  it('a chat that is still running is not deleted and keeps its pictures', async () => {
    const a = boot([{ text: 'a dot' }, { text: 'thinking', hangMs: 60_000 }])
    const { id, file } = await chatWithPicture(a)
    expect((await a.call('POST', `/api/sessions/${id}/messages`, { text: 'more' })).status).toBe(202)
    const end = Date.now() + 8000
    while (!((await a.call('GET', `/api/sessions/${id}`)).body as Detail).busy) {
      if (Date.now() > end) throw new Error('timed out')
      await new Promise((r) => setTimeout(r, 30))
    }
    expect((await a.call('DELETE', `/api/sessions/${id}`)).status).toBe(409)
    expect(fs.existsSync(file)).toBe(true)
  })
})
