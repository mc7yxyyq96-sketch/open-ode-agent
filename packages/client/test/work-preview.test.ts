import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemorySessionStore, previewWorkFile } from '@ode/core'
import { createApp } from '@ode/server'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { AgentClient } from '../src'
import { encodePng } from '../../core/src/context/image-resize'
import { pdfExtractor } from '../../core/src/tools/work-document'
import { reportDocx, reportXlsx } from '../../core/src/tools/work-office-report'
import { reportPptx } from '../../core/src/tools/work-slides-report'
import { pdf } from '../../core/test/work-pdf-fixture'

let server: ReturnType<typeof createApp>
let client: AgentClient
let store: MemorySessionStore
let home: string, cwd: string, id: string
const payload = {
  title: '采购报价', summary: '门板 23 件', sections: [{ heading: '本月采购', body: '按件数统计' }],
  tables: [{ path: '采购.csv', columns: ['部件', '件数'], values: [['门板', 23], ['顶板', null]], summary: '合计 23 件' }],
  sources: [{ ref: '采购.csv', label: '采购', digest: 'a'.repeat(64) }],
}
const reference = 'call_data'
beforeEach(async () => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-client-preview-')))
  store = new MemorySessionStore()
  server = createApp({ home, store, token: 'local', skillDirs: [], usageLog: false, rulesWatchMs: 0,
    env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: [] } })
  client = new AgentClient('http://127.0.0.1', 'local', async (url, init) => server.app.request(String(url), init))
  cwd = path.join(home, 'project')
  fs.mkdirSync(cwd)
  id = (await client.createSession({ cwd, provider: 'mock', model: 'main' })).meta.id
})

afterEach(async () => {
  await server.close()
  fs.rmSync(home, { recursive: true, force: true })
})

function deliver(format: string, bytes: Buffer, extra: Record<string, unknown> = {}) {
  const file = { path: '报价.' + format, format, digest: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length }
  fs.writeFileSync(path.join(cwd, file.path), bytes)
  const toolName = 'WorkTeam', toolCallId = reference
  const value = JSON.stringify({
    version: 1, status: 'done', workId: toolCallId, sessionId: id, files: [file],
    title: payload.title, summary: payload.summary, sources: [], tasks: [], ...extra,
  })
  store.append(id, { role: 'user', content: 'private request' }, { role: 'assistant', content: [{ type: 'tool-call', toolName, toolCallId, input: {} }] },
    { role: 'tool', content: [{ type: 'tool-result', toolName, toolCallId, output: { type: 'text', value } }] })
  const preview = (opts: { sheet?: string; page?: number } = {}) => client.previewWorkFile(id, reference, file.path, file.digest, opts)
  return { file, preview, request: { reference, path: file.path, digest: file.digest } }
}

it('offers authenticated no-store previews of council exports without starting an agent or adding memory', async () => {
  expect((await client.config()).workPreview).toBe(true)
  const { request, preview } = deliver('xlsx', reportXlsx(payload), { mode: 'council' })
  const before = server.live.get(id)?.session
  const route = '/api/sessions/' + id + '/work-library/preview'
  const post = (body: unknown, token = 'local') => server.app.request(route, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  expect((await post(request, 'wrong')).status).toBe(401)
  for (const extra of [{ page: 0 }, { sheet: '' }, { data: 'fake' }, { digest: 'fake' }]) {
    expect((await post({ ...request, ...extra })).status).toBe(400)
  }
  const summary = await post(request)
  expect(summary.headers.get('cache-control')).toBe('no-store')
  expect(await summary.json()).toMatchObject({ state: 'same', content: { kind: 'table', sheet: '简报', names: ['简报', '数据表 1'] } })
  expect(await preview({ sheet: '数据表 1' })).toMatchObject({ state: 'same', content: {
    offset: 0, rows: [['部件', '件数'], ['门板', '23'], ['顶板', '']], total: 3, sheet: '数据表 1',
  } })
  expect(await preview({ sheet: 'unknown' })).toEqual({ state: 'unsupported' })
  expect(server.live.get(id)?.session).toBe(before)
  expect(store.get(id)?.messages).toHaveLength(3)
})

it('bounds each response and checks even the last cell before sharing page one', async () => {
  const values = Array.from({ length: 110 }, (_, i) => ['部件 ' + i, i])
  const table = { ...payload.tables[0], values }
  const workbook = () => reportXlsx({ ...payload, tables: [table] })
  const sheet = '数据表 1'
  const { preview } = deliver('xlsx', workbook())
  expect(await preview({ sheet, page: 3 })).toMatchObject({ content: { offset: 96, columns: ['部件', '件数'], total: 111, pages: 3, page: 3 } })
  expect(await preview({ sheet, page: 4 })).toEqual({ state: 'unsupported' })
  values.push(['密码：secret', 9])
  const bytes = workbook()
  const { renderPreview } = await import('../../core/src/engine/work-preview')
  await expect(renderPreview(bytes, { reference, digest: 'a'.repeat(64), path: '报价.xlsx', sheet })).rejects.toThrow(/Sensitive/)
})

it('extracts text without returning the document package', async () => {
  const { preview } = deliver('docx', reportDocx(payload))
  const doc = await preview()
  expect(doc).toMatchObject({ state: 'same', content: { kind: 'text', page: 1, pages: 1, text: expect.stringContaining('门板') } })
  expect(await preview({ page: 2 })).toEqual({ state: 'unsupported' })
  expect(await preview({ sheet: 'foo' })).toEqual({ state: 'unsupported' })
})

it('selects individual slide bodies', async () => {
  const { preview } = deliver('pptx', reportPptx(payload))
  expect(await preview({ page: 2 })).toMatchObject({ state: 'same', content: { kind: 'text', page: 2, text: expect.stringContaining('本月采购') } })
})

it.skipIf(!pdfExtractor())('extracts one PDF page without leaking the other pages', async () => {
  const { preview } = deliver('pdf', pdf())
  const result = await preview({ page: 2 })
  expect(result).toMatchObject({ state: 'same', content: { kind: 'text', page: 2, pages: 2, text: expect.stringContaining('Freight 157') } })
  expect(JSON.stringify(result)).not.toContain('Budget 1234')
})

it('re-encodes pixels so appended payloads cannot reach the renderer', async () => {
  const image = encodePng({ width: 2, height: 1, channels: 3, pixels: new Uint8Array([56, 80, 105, 39, 210, 96]) })
  const { preview } = deliver('png', Buffer.concat([image, Buffer.from('<svg/>')]))
  expect(await preview()).toMatchObject({ state: 'same', content: { kind: 'image', width: 2, height: 1, data: image.toString('base64') } })
})

it('refuses forged formats even when the bytes match the receipt', async () => {
  const { preview } = deliver('png', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))
  expect(await preview()).toEqual({ state: 'unsupported' })
})

it('requires an exact call, file, digest, and live permission. A project pin stops working when hidden', async () => {
  const { file, request, preview } = deliver('xlsx', reportXlsx(payload))
  const second = (await client.createSession({ cwd, provider: 'mock', model: 'main' })).meta.id
  const pin = (await client.workLibrary(second)).items[0].id
  const pinned = () => client.previewWorkFile(second, pin, file.path, file.digest)
  expect((await pinned()).state).toBe('same')
  const denied = { state: 'unavailable' }
  expect(await client.previewWorkFile(second, reference, file.path, file.digest)).toEqual(denied)
  expect(await client.previewWorkFile(id, reference, '../' + file.path, file.digest)).toEqual(denied)
  expect(await client.previewWorkFile(id, reference, file.path, 'a'.repeat(64))).toEqual(denied)
  expect(await previewWorkFile(store, id, request, () => false)).toEqual(denied)
  expect(await previewWorkFile(store, id, request, () => true, AbortSignal.abort())).toEqual(denied)
  store.updateMeta(id, { notRemembered: [{ index: 0, by: 'switch' }] })
  expect(await preview()).toEqual(denied)
  expect(await pinned()).toEqual(denied)
  store.updateMeta(id, { notRemembered: undefined, keepOutOfPastChats: 'yes' })
  expect(await pinned()).toEqual(denied)
  expect(await preview()).toEqual(denied)
})

it.each([{ privateWork: true }, { status: 'blocked' }, { mode: 'quick' }])('never previews restricted or partial receipts %j', async extra => {
  const { preview } = deliver('xlsx', reportXlsx(payload), extra)
  expect(await preview()).toEqual({ state: 'unavailable' })
})

it('discards modified and linked files even when the original preview succeeded', async () => {
  const bytes = reportXlsx(payload)
  const { preview, file } = deliver('xlsx', bytes)
  expect((await preview()).state).toBe('same')
  const filename = path.join(cwd, file.path)
  const changed = Buffer.from(bytes)
  changed[30] ^= 1
  fs.writeFileSync(filename, changed)
  expect(await preview({ sheet: '数据表 1' })).toEqual({ state: 'changed' })
  fs.writeFileSync(filename, bytes)
  fs.linkSync(filename, path.join(cwd, 'other.xlsx'))
  expect(await preview()).toEqual({ state: 'unavailable' })
})
