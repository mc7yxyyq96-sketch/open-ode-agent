import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemorySessionStore } from '@ode/core'
import { createApp, type WorkBaseline } from '@ode/server'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { AgentClient } from '../src'

let server: ReturnType<typeof createApp>
let client: AgentClient
let store: MemorySessionStore
let home: string, cwd: string, id: string
const key = ({ id, revision }: WorkBaseline) => ({ id, revision })
const graphic = { path: '统计图.png', format: 'png', digest: createHash('sha256').update('abc').digest('hex'), bytes: 3 }

beforeEach(async () => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-client-baselines-')))
  store = new MemorySessionStore()
  server = createApp({ home, store, token: 'local', skillDirs: [], usageLog: false, rulesWatchMs: 0,
    env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: [] } })
  client = new AgentClient('http://127.0.0.1', 'local', async (url, init) => server.app.request(String(url), init))
  cwd = path.join(home, 'project')
  fs.mkdirSync(cwd)
  id = (await client.createSession({ cwd, provider: 'mock', model: 'main' })).meta.id
  addCandidate('source')
})

function addCandidate(source: string) {
  store.create({ id: source, cwd, model: 'mock/main', createdAt: new Date().toISOString() })
  const toolCallId = 'call_42', toolName = 'WorkTeam'
  const sample = { path: 'parts.csv', digest: 'a'.repeat(64), operation: 'sum', value: 'Qty', groupBy: 'Item', values: [['private group', 317]] }
  const value = JSON.stringify({
    version: 1, status: 'done', workId: toolCallId, sessionId: source, files: [graphic], samples: [sample],
    title: 'Counts', summary: 'private summary', sources: [{ ref: sample.path, digest: sample.digest }],
    tasks: [
      { id: 'a', status: 'done', workKind: 'table', sourceRefs: [sample.path] },
      { id: 'b', status: 'done', workKind: 'review', from: ['a'] },
    ],
  })
  store.append(source, { role: 'user', content: 'private request' }, { role: 'assistant', content: [{ type: 'tool-call', toolName, toolCallId, input: {} }] },
    { role: 'tool', content: [{ type: 'tool-result', toolName, toolCallId, output: { type: 'text', value } }] })
}

afterEach(async () => {
  await server.close()
  fs.rmSync(home, { recursive: true, force: true })
})

it('requires authenticated access, never returns sample rows, and refuses stale or forged changes', async () => {
  expect((await client.config()).workBaselines).toBe(true)
  const before = server.live.get(id)?.session
  const route = '/api/sessions/' + id + '/work-baselines'
  expect((await server.app.request(route)).status).toBe(401)
  const response = await server.app.request(route, { headers: { Authorization: 'Bearer local' } })
  expect(response.headers.get('cache-control')).toBe('no-store')
  const [candidate] = (await client.workBaselines(id)).items
  expect(candidate).toMatchObject({ status: 'candidate', sampleIndex: 0, groups: 1, value: 'Qty' })
  expect(JSON.stringify(candidate)).not.toMatch(/private|values/)
  const change = { ...key(candidate), action: 'save' as const }
  await expect(client.saveWorkBaseline(id, Object.assign({}, change, { values: [['x', 1]] }))).rejects.toMatchObject({ status: 400 })
  const [active] = (await client.saveWorkBaseline(id, change)).items
  expect(active.status).toBe('active')
  await expect(client.saveWorkBaseline(id, change)).rejects.toMatchObject({ status: 409 })
  addCandidate('second')
  const second = (await client.workBaselines(id)).items.find(item => item.sessionId === 'second')!
  await expect(client.saveWorkBaseline(id, { action: 'save', ...key(second) })).rejects.toMatchObject({ status: 409 })
  const after = await client.saveWorkBaseline(id, { action: 'save', ...key(second), replace: key(active) })
  const replacement = after.items.find(r => r.status === 'active')!
  expect(replacement.sessionId).toBe('second')
  const reset = await client.saveWorkBaseline(id, { action: 'delete', ...key(replacement) })
  expect(reset.items.every(r => r.status === 'candidate')).toBe(true)
  expect(server.live.get(id)?.session).toBe(before)
})

it('honors privacy and read revocations while the UI is open', async () => {
  const [candidate] = (await client.workBaselines(id)).items
  const change = { ...key(candidate), action: 'save' as const }
  store.updateMeta('source', { keepOutOfPastChats: 'yes' })
  expect((await client.workBaselines(id)).items).toEqual([])
  await expect(client.saveWorkBaseline(id, change)).rejects.toMatchObject({ status: 409 })
  store.updateMeta('source', { keepOutOfPastChats: undefined })
  fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
  const settings = path.join(home, '.ode', 'settings.json')
  fs.writeFileSync(settings, JSON.stringify({ permissions: { deny: ['Read'] } }))
  expect((await client.workBaselines(id)).items).toEqual([])
  await expect(client.saveWorkBaseline(id, change)).rejects.toMatchObject({ status: 409 })
  fs.writeFileSync(settings, JSON.stringify({ memory: { pastChats: false } }))
  expect(await client.workBaselines(id)).toEqual({ enabled: false, items: [] })
  await expect(client.saveWorkBaseline(id, change)).rejects.toMatchObject({ status: 403 })
  fs.writeFileSync(settings, '{}')
  await client.updateSession(id, { experience: false })
  expect(await client.workBaselines(id)).toEqual({ enabled: false, items: [] })
  await expect(client.saveWorkBaseline(id, change)).rejects.toMatchObject({ status: 403 })
  expect(store.lessonSessions()).toEqual([])
})

it('checks exported graphics by pinned file digest under the same access rules as other deliverables', async () => {
  const [work] = (await client.workLibrary(id)).items
  expect(work.files).toEqual([graphic])
  const check = () => client.checkWorkFile(id, work.id, graphic.path)
  const file = path.join(cwd, graphic.path)
  fs.writeFileSync(file, 'abc')
  expect(await check()).toEqual({ state: 'same' })
  fs.writeFileSync(file, 'abd')
  expect(await check()).toEqual({ state: 'changed' })
  store.delete('source')
  expect(await check()).toEqual({ state: 'unavailable' })
})
