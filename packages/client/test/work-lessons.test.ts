import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemorySessionStore, type WorkLesson } from '@ode/core'
import { createApp } from '@ode/server'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { AgentClient } from '../src'

let server: ReturnType<typeof createApp>
let client: AgentClient
let store: MemorySessionStore
let home: string, id: string
const source = 'source'
const key = ({ id, revision }: WorkLesson) => ({ id, revision })
const edit = { action: 'save' as const, title: '采购报价比较', text: '计入有效的包装运费。' }

beforeEach(async () => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-client-lessons-')))
  store = new MemorySessionStore()
  server = createApp({ home, store, token: 'local', skillDirs: [], usageLog: false, rulesWatchMs: 0,
    env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: [] } })
  client = new AgentClient('http://127.0.0.1', 'local', async (url, init) => server.app.request(String(url), init))
  const cwd = path.join(home, 'project')
  fs.mkdirSync(cwd)
  id = (await client.createSession({ cwd, provider: 'mock', model: 'main' })).meta.id
  addCandidate(cwd, source)
})

function addCandidate(cwd: string, source: string) {
  store.create({ id: source, cwd, model: 'mock/main', createdAt: new Date().toISOString() })
  const toolCallId = 'call_42', toolName = 'WorkTeam'
  const value = JSON.stringify({
    version: 1, status: 'done', workId: toolCallId, sessionId: source,
    title: '成交总价核算', summary: 'hidden summary', sources: [{ ref: 'hidden.csv' }],
    tasks: [
      { id: '0', status: 'done', workKind: 'table', superseded: true },
      { id: '1', status: 'done', workKind: 'review', superseded: true, reviewNote: '缺少包装运费' },
      { id: '2', status: 'done', workKind: 'table', repair: true, from: ['0'] },
      { id: '3', status: 'done', workKind: 'review', from: ['2'] },
    ],
  })
  store.append(source, { role: 'user', content: 'not shared' }, { role: 'assistant', content: [{ type: 'tool-call', toolName, toolCallId, input: {} }] },
    { role: 'tool', content: [{ type: 'tool-result', toolName, toolCallId, output: { type: 'text', value } }] })
}

afterEach(async () => {
  await server.close()
  fs.rmSync(home, { recursive: true, force: true })
})

it('requires the authenticated session and current revision, and never includes raw evidence in the candidate', async () => {
  expect((await client.config()).workLessons).toBe(true)
  const before = server.live.get(id)?.session
  const route = '/api/sessions/' + id + '/work-lessons'
  expect((await server.app.request(route)).status).toBe(401)
  const response = await server.app.request(route, { headers: { Authorization: 'Bearer local' } })
  expect(response.headers.get('cache-control')).toBe('no-store')
  const [candidate] = (await client.workLessons(id)).items
  expect(candidate).toMatchObject({ text: '缺少包装运费', status: 'candidate' })
  expect(JSON.stringify(candidate)).not.toMatch(/hidden|not shared/)
  const change = { ...key(candidate), ...edit }
  const [active] = (await client.saveWorkLesson(id, change)).items
  expect(active).toMatchObject({ status: 'active', text: edit.text, sourceTitle: '成交总价核算' })
  await expect(client.saveWorkLesson(id, change)).rejects.toMatchObject({ status: 409 })
  const [retired] = (await client.saveWorkLesson(id, { ...key(active), action: 'retire' })).items
  expect(retired.status).toBe('retired')
  const [reset] = (await client.saveWorkLesson(id, { ...key(retired), action: 'delete' })).items
  expect(reset.status).toBe('candidate')
  expect(reset.text).toBe(candidate.text)
  expect(server.live.get(id)?.session).toBe(before)
})

it('returns only the visible overlap and verifies both revisions before replacing an existing policy', async () => {
  const project = store.get(id)!.meta.cwd
  addCandidate(project, 'updated')
  const page = await client.workLessons(id)
  expect(page.lifetime).toBe(true)
  const [a, b] = page.items
  await expect(client.saveWorkLesson(id, { ...key(a), ...edit, days: 4 as 7 })).rejects.toMatchObject({ status: 400 })
  const prior = (await client.saveWorkLesson(id, { ...key(a), ...edit, days: 7 })).items.find(r => r.id === a.id)!
  expect(Date.parse(prior.expiresAt!) - Date.parse(prior.updatedAt)).toBe(7 * 86_400_000)
  const change = { ...key(b), ...edit, text: '排除包装运费。' }
  const err = await client.saveWorkLesson(id, change).then(() => undefined, e => e)
  expect(err).toMatchObject({ status: 409, code: 'lesson_overlap' })
  expect(err.lessonConflicts).toEqual([{ ...key(prior), title: prior.title, text: prior.text }])
  const approved = { ...change, replace: [key(prior)] }
  store.updateMeta(a.sessionId, { keepOutOfPastChats: 'private' })
  await expect(client.saveWorkLesson(id, approved)).rejects.toMatchObject({ status: 409, code: 'lesson_conflict' })
  store.updateMeta(a.sessionId, { keepOutOfPastChats: undefined })
  const after = await client.saveWorkLesson(id, approved)
  expect(after.items.find(r => r.id === a.id)).toMatchObject({ status: 'retired', expiresAt: prior.expiresAt })
  expect(after.items.find(r => r.id === b.id)).toMatchObject({ status: 'active', text: change.text })
})

it('rejects sensitive text, oversized edits, arbitrary sources and changes after privacy revocation', async () => {
  const [candidate] = (await client.workLessons(id)).items
  const change = { ...key(candidate), ...edit }
  for (const text of ['', 'x'.repeat(401), 'value\u200f', 'API_KEY=sample-secret-not-real', '密码：本地演示'])
    await expect(client.saveWorkLesson(id, { ...change, text })).rejects.toMatchObject({ status: 400 })
  await expect(client.saveWorkLesson(id, { ...change, id: 'pin:forged:' + 'c'.repeat(64) })).rejects.toMatchObject({ status: 409 })
  store.updateMeta(source, { keepOutOfPastChats: 'hidden' })
  expect((await client.workLessons(id)).items).toEqual([])
  await expect(client.saveWorkLesson(id, change)).rejects.toMatchObject({ status: 409 })
  store.updateMeta(source, { keepOutOfPastChats: undefined })
  await client.updateSession(id, { experience: false })
  expect(await client.workLessons(id)).toEqual({ enabled: false, items: [] })
  await expect(client.saveWorkLesson(id, change)).rejects.toMatchObject({ status: 403 })
  expect(store.lessonSessions()).toEqual([])
})

it.each([{ experience: { enabled: false } }, { memory: { enabled: false } }, { memory: { pastChats: false } },
  { permissions: { deny: ['PastChats'] } }])('honors updated settings %j', async settings => {
  const [candidate] = (await client.workLessons(id)).items
  fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
  fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify(settings))
  expect(await client.workLessons(id)).toEqual({ enabled: false, items: [] })
  await expect(client.saveWorkLesson(id, { ...key(candidate), ...edit })).rejects.toMatchObject({ status: 403 })
})
