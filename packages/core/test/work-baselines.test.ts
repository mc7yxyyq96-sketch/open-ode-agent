import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { MemorySessionStore, SqliteSessionStore, saveWorkBaseline, workBaselines, workLessons,
  type BaselineSample, type SessionStore, type WorkBaseline } from '../src'
import { applicableBaselines, baselineSample } from '../src/engine/work-baselines'
import { FieldCipher } from '../src/enterprise/at-rest'

let cwd: string
beforeEach(() => { cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-baselines-'))) })
afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }))

const meta = (id: string) => ({ id, cwd, model: 'mock', createdAt: new Date().toISOString() })
const sample: BaselineSample = { path: '表/4 月.csv', digest: 'a'.repeat(64), groupBy: '零件', value: '成本',
  operation: 'sum', values: [['钢板', 103], ['甲方', '5000000000000000.001']] }
const key = ({ id, revision }: WorkBaseline) => ({ id, revision })
const save = (store: SessionStore, item: WorkBaseline, replace?: WorkBaseline) =>
  saveWorkBaseline(store, 'to', true, { ...key(item), action: 'save', replace: replace && key(replace) })
const list = (store: SessionStore) => workBaselines(store, 'to', true).items
const match = (store: SessionStore, request = '核算「表/4 月.csv」的成本。') => applicableBaselines(store, 'to', true, request)

function fixture(store: SessionStore, sessionId = 'from', row = sample, extra: object = {}) {
  const toolName = 'WorkTeam', toolCallId = 'call_' + sessionId
  if (!store.get('to')) store.create(meta('to'))
  store.create(meta(sessionId))
  const value = JSON.stringify({
    version: 1, status: 'done', workId: toolCallId, sessionId, title: '核算', summary: 'private result',
    sources: [{ ref: row.path, digest: row.digest }], samples: [row],
    tasks: [
      { id: 'table', status: 'done', workKind: 'table', sourceRefs: [row.path] },
      { id: 'review', status: 'done', workKind: 'review', from: ['table'] },
    ],
    ...extra,
  })
  store.append(sessionId, { role: 'user', content: 'private request' },
    { role: 'assistant', content: [{ type: 'tool-call', toolName, toolCallId, input: {} }] },
    { role: 'tool', content: [{ type: 'tool-result', toolName, toolCallId, output: { type: 'text', value } }] })
}

it('requires an opted-in sample, exact source identity and complete token in the request', () => {
  const store = new MemorySessionStore()
  fixture(store)
  const [candidate] = list(store)
  expect(candidate).toMatchObject({ sessionId: 'from', workId: 'call_from', sampleIndex: 0, status: 'candidate', groups: 2 })
  expect(JSON.stringify(candidate)).not.toMatch(/private|钢板|甲方/)
  expect(match(store)).toEqual([])
  expect(save(store, candidate)).toBe(true)
  expect(save(store, candidate)).toBe(false)
  expect(JSON.stringify(store.loadLessons('from'))).not.toMatch(/钢板|甲方|500000000|\.csv|成本/)
  expect(workLessons(store, 'to', true).items).toEqual([])
  expect(match(store)).toEqual([sample])
  for (const good of ['Check 表/4 月.csv.', '核算 《表/4 月.csv》', '表/4 月.csv，输出明细', 'Read "表/4 月.csv".', '资料：表/4 月.csv'])
    expect(match(store, good)).toEqual([sample])
  for (const bad of ['核算 4 月.csv', '核算 表/4 月.csv.xls', '新表/4 月.csv', 'https://test/表/4 月.csv',
    'https://test/?name=表/4 月.csv', '<attached_file>表/4 月.csv</attached_file>', '../表/4 月.csv', '表/4 月.csv-old'])
    expect(match(store, bad)).toEqual([])
  expect(applicableBaselines(store, 'to', false, sample.path)).toEqual([])
  expect(workBaselines(store, 'to', true, () => false)).toEqual({ enabled: true, items: [] })
  const [active] = list(store)
  expect(saveWorkBaseline(store, 'to', true, { action: 'delete', ...key(active) })).toBe(true)
  expect(match(store)).toEqual([])
  expect(save(store, candidate)).toBe(false)
  expect(save(store, list(store)[0])).toBe(true)
})

it('rejects private, damaged and unverified candidates and revokes immediately on changed permissions', () => {
  const store = new MemorySessionStore()
  for (const [i, extra] of [{ privateWork: true }, { lessonsOff: true }, { status: 'blocked' }, { tasks: [] },
    { sources: [{ ref: sample.path, digest: 'b'.repeat(64) }] }, { samples: [] }].entries())
    fixture(store, 'private' + i, sample, extra)
  expect(list(store)).toEqual([])
  fixture(store)
  expect(save(store, list(store)[0])).toBe(true)
  for (const patch of [{ memory: false }, { experience: false }, { archivedAt: 'yes' }, { keepOutOfPastChats: 'yes' },
    { cwd: path.join(cwd, 'other') }, { parentId: 'x' }, { notRemembered: [{ index: 0, by: 'switch' as const }] }]) {
    const before = { ...store.get('from')!.meta }
    store.updateMeta('from', patch)
    expect(match(store)).toEqual([])
    expect(list(store)).toEqual([])
    store.get('from')!.meta = before
  }
  expect(match(store)).toEqual([sample])
  store.updateMeta('to', { experience: false })
  expect(match(store)).toEqual([])
  expect(workBaselines(store, 'to', true)).toEqual({ enabled: false, items: [] })
})

it('will not interpret invalid or unsuitable samples as previous totals', () => {
  for (const patch of [{ path: 'https://example.net/a.csv' }, { path: '../a.csv' }, { path: 'a.xlsx' }, { path: '.git/a.csv' },
    { value: 'password' }, { filter: { op: 'ne' } }, { groupBy: 'x\nx' }, { values: [] }, { values: [['A', null]] },
    { values: [['A', 1], ['A', 2]] }, { values: [['A', 1e-13]] }, { values: [['A', 1e21]] },
    { values: [['A', '1E3']] }, { values: Array.from({ length: 21 }, (_, i) => ['A' + i, i]) }])
    expect(baselineSample.safeParse({ ...sample, ...patch }).success).toBe(false)
  expect(baselineSample.safeParse({ ...sample, path: 'a.xlsx', sheet: '总表', values: [['A', 1e-12]] }).success).toBe(true)
})

it('caps automatic retrieval in mention order and suppresses duplicate pins after a hidden chat resurfaces', () => {
  const store = new MemorySessionStore()
  const row = (id: string) => list(store).find(r => r.sessionId === id)!
  for (const id of ['A', 'B', 'C', 'D']) {
    fixture(store, id, { ...sample, path: id + '.csv' })
    expect(save(store, row(id))).toBe(true)
  }
  expect(match(store, 'D.csv B.csv A.csv C.csv').map(r => r.path)).toEqual(['D.csv', 'B.csv', 'A.csv'])
  expect(match(store, 'https://test.local/path/(A.csv)?query=B.csv,D.csv')).toEqual([])
  store.updateMeta('A', { archivedAt: 'yes' })
  fixture(store, 'another', { ...sample, path: 'A.csv' })
  expect(save(store, row('another'))).toBe(true)
  store.updateMeta('A', { archivedAt: undefined })
  expect(match(store, 'A.csv')).toEqual([])
  expect(saveWorkBaseline(store, 'to', true, { action: 'delete', ...key(row('A')) })).toBe(true)
  expect(match(store, 'A.csv')).toHaveLength(1)
})

it('uses the exact sample index and atomically compares both revisions across SQLite connections and restart', () => {
  const file = path.join(cwd, 'sessions.db')
  const open = () => new SqliteSessionStore(file, { cipher: new FieldCipher(Buffer.alloc(32, 7)) })
  const db = open()
  const better: BaselineSample = { ...sample, operation: 'max' }
  const row = (s: SessionStore, source: string, i = 0) => list(s).find(r => r.sessionId === source && r.sampleIndex === i)!
  try {
    fixture(db, 'from', sample, { samples: [sample, better] })
    fixture(db, 'other', { ...sample, digest: 'b'.repeat(64) })
    expect(save(db, row(db, 'from', 1))).toBe(true)
    expect(match(db)).toEqual([better])
  } finally { db.close() }
  expect(fs.readFileSync(file).includes('钢板')).toBe(false)
  const a = open(), b = open()
  try {
    expect(match(a)).toEqual([better])
    const initial = row(a, 'from', 1), other = row(a, 'other')
    expect(save(b, other)).toBe(false)
    expect(save(b, row(b, 'from'), initial)).toBe(true)
    expect(save(a, other, initial)).toBe(false)
    expect(match(a)).toEqual([sample])
    expect(save(a, other, row(a, 'from'))).toBe(true)
    expect(match(b)[0].digest).toBe('b'.repeat(64))
    b.truncate('other', 2)
    expect(match(a)).toEqual([])
    expect(a.loadLessons('other')).toEqual([])
    expect(save(a, row(a, 'from'))).toBe(true)
    b.delete('from')
    expect(a.lessonSessions()).toEqual([])
  } finally { a.close(); b.close() }
})
