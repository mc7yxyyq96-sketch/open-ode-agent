import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createSession, MemorySessionStore, ScriptedMockModel, SqliteSessionStore, type MockStep, type SessionStore, type WorkLesson } from '../src'
import { applicableLessons, saveWorkLesson, workLessons } from '../src/engine/work-learning'
import { FieldCipher } from '../src/enterprise/at-rest'

let cwd: string
const query = '核对机柜到厂成本，输出预算。'
const title = '机柜到厂成本'
const text = '按有效报价加上运输费用。Freight charges should be included.'
const key = ({ id, revision }: WorkLesson) => ({ id, revision })
const save = (store: SessionStore, item: WorkLesson) => saveWorkLesson(store, 'to', true, { ...key(item), action: 'save', title, text })
const current = (store: SessionStore) => workLessons(store, 'to', true).items
const match = (store: SessionStore, request = query) => applicableLessons(store, 'to', true, request)
const meta = (id: string) => ({ id, cwd, model: 'mock', createdAt: new Date().toISOString() })

beforeEach(() => { cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-work-learn-'))) })
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(cwd, { recursive: true, force: true }) })

function fixture(store: SessionStore, sessionId = 'from', extra: object = {}) {
  const toolName = 'WorkTeam'
  const workId = 'call_' + sessionId
  if (!store.get('to')) store.create(meta('to'))
  store.create(meta(sessionId))
  const task = (id: string, kind: string, custom: object) => ({ id, workKind: kind, status: 'done', ...custom })
  const value = JSON.stringify({
    version: 1, status: 'done', workId, sessionId, title: '成本核算', summary: 'private result', sources: [{ ref: 'private.csv' }],
    tasks: [task('1', 'table', { superseded: true }), task('2', 'review', { superseded: true, reviewNote: '原核算遗漏运费。' }),
      task('3', 'table', { repair: true, from: ['1'] }), task('4', 'review', { from: ['3'] })],
    ...extra,
  })
  store.append(sessionId, { role: 'user', content: 'private request' },
    { role: 'assistant', content: [{ type: 'tool-call', toolName, toolCallId: workId, input: {} }] },
    { role: 'tool', content: [{ type: 'tool-result', toolName, toolCallId: workId, output: { type: 'text', value } }] })
}

it('does not treat an unrelated or failed retry as a resolved column error', () => {
  const store = new MemorySessionStore()
  const task = (id: string, workKind = 'table') => ({ id, workKind, status: 'done' })
  for (const [i, change] of [{ recoveredFrom: 'other' }, { status: 'failed' }, { workKind: 'file' }].entries())
    fixture(store, 'fake' + i, { tasks: [
      { ...task('bad'), status: 'failed', superseded: true },
      { ...task('retry'), recoveredFrom: 'bad', ...change },
      { ...task('1'), superseded: true },
      { ...task('2', 'review'), superseded: true, reviewNote: '检查口径' },
      { ...task('3'), repair: true, from: ['1'] },
      { ...task('4', 'review'), from: ['3'] },
    ] })
  expect(current(store)).toEqual([])
})

it('requires explicit edited consent, matches the request without attachments, rejects outdated or retired versions', () => {
  const store = new MemorySessionStore()
  fixture(store)
  const [candidate] = current(store)
  expect(candidate).toMatchObject({ status: 'candidate', title: '成本核算', text: '原核算遗漏运费。' })
  expect(JSON.stringify(candidate)).not.toContain('private')
  expect(match(store, '原核算遗漏运费')).toEqual([])
  expect(save(store, candidate)).toBe(true)
  expect(save(store, candidate)).toBe(false)
  expect(match(store)).toEqual([{ id: candidate.id, title, text }])
  expect(match(store, 'Include freight in the report')).toHaveLength(1)
  expect(match(store, '其他事项\n<attached_file>机柜到厂成本</attached_file>')).toEqual([])
  expect(match(store, 'Review the report.')).toEqual([])
  expect(match(store, '原核算遗漏运费')).toEqual([])
  expect(applicableLessons(store, 'to', false, query)).toEqual([])
  expect(saveWorkLesson(store, 'to', true, { ...key(current(store)[0]), action: 'retire' })).toBe(true)
  expect(match(store)).toEqual([])
  expect(current(store)[0]).toMatchObject({ title, text, status: 'retired' })
  expect(save(store, current(store)[0])).toBe(true)
  expect(match(store)).toHaveLength(1)
  expect(saveWorkLesson(store, 'to', true, { ...key(current(store)[0]), action: 'delete' })).toBe(true)
  expect(match(store)).toEqual([])
  expect(current(store)[0].status).toBe('candidate')
  expect(save(store, candidate)).toBe(false)
  expect(JSON.stringify(store.loadLessons('from'))).not.toContain('Freight')
})

it('filters partial and private runs, caps retrieval at three and rechecks source access on every lookup', () => {
  const store = new MemorySessionStore()
  for (const [i, extra] of [{ privateWork: true }, { lessonsOff: true }, { status: 'blocked' }, { tasks: [] }].entries())
    fixture(store, 'private' + i, extra)
  expect(current(store)).toEqual([])
  fixture(store)
  const initial = current(store)[0]
  expect(save(store, initial)).toBe(true)
  for (const patch of [
    { memory: false }, { experience: false }, { archivedAt: 'yes' }, { keepOutOfPastChats: 'yes' },
    { cwd: path.join(cwd, 'sibling') }, { parentId: 'x' }, { notRemembered: [{ index: 0, by: 'switch' as const }] },
  ]) {
    const before = { ...store.get('from')!.meta }
    store.updateMeta('from', patch)
    expect(match(store)).toEqual([])
    expect(current(store)).toEqual([])
    store.get('from')!.meta = before
  }
  for (let n = 0; n < 5; n++) {
    const id = 'extra' + n
    fixture(store, id)
    expect(save(store, current(store).find(t => t.sessionId === id)!)).toBe(true)
  }
  expect(match(store)).toHaveLength(3)
  store.truncate('from', 2)
  expect(store.loadLessons('from')).toEqual([])
  expect(current(store)).toHaveLength(5)
  store.updateMeta('to', { experience: false })
  expect(match(store)).toEqual([])
  expect(workLessons(store, 'to', true).enabled).toBe(false)
})

it('keeps approved edits encrypted and outside public metadata, ties their lifetime to the original tool receipt', () => {
  const file = path.join(cwd, 'session.db')
  const open = () => new SqliteSessionStore(file, { cipher: new FieldCipher(Buffer.alloc(32, 9)) })
  const db = open()
  try {
    fixture(db)
    expect(save(db, current(db)[0])).toBe(true)
    expect(JSON.stringify(db.list())).not.toContain('Freight')
    expect(JSON.stringify(db.get('from'))).not.toContain('Freight')
    expect(JSON.stringify(db.db.prepare('SELECT * FROM work_lessons').all())).not.toContain('Freight')
  } finally { db.close() }
  expect(fs.readFileSync(file).includes('Freight')).toBe(false)
  const resumed = open(), second = open()
  try {
    expect(match(resumed)).toHaveLength(1)
    const [prior] = current(resumed)
    expect(saveWorkLesson(second, 'to', true, { ...key(prior), action: 'retire' })).toBe(true)
    expect(save(resumed, prior)).toBe(false)
    expect(match(resumed)).toHaveLength(0)
    expect(save(resumed, current(resumed)[0])).toBe(true)
    second.truncate('from', 2)
    expect(match(resumed)).toEqual([])
    expect(resumed.loadLessons('from')).toEqual([])
    fixture(resumed, 'another')
    expect(save(resumed, current(resumed)[0])).toBe(true)
    second.delete('another')
    expect(resumed.lessonSessions()).toEqual([])
  } finally { resumed.close(); second.close() }
})

const policy = (item: WorkLesson, advice: string) => ({ action: 'save' as const, title, text: advice, ...key(item) })
const days = 86_400_000

it.each(['memory', 'sqlite'])('forgets only the edit at the deadline in %s and never applies a stale save', backend => {
  const store = backend === 'memory' ? new MemorySessionStore() : new SqliteSessionStore(path.join(cwd, 'test.db'))
  try {
    fixture(store)
    const now = Date.UTC(2026, 11, 1)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    const [candidate] = current(store)
    expect(saveWorkLesson(store, 'to', true, { ...policy(candidate, text), days: 7 })).toBe(true)
    const [first] = current(store)
    expect(first.expiresAt).toBe(new Date(now + 7 * days).toISOString())
    clock.mockReturnValue(now + 6 * days)
    expect(save(store, first)).toBe(true)
    const [latest] = current(store)
    expect(latest.expiresAt).toBe(first.expiresAt)
    expect(match(store)).toHaveLength(1)
    clock.mockReturnValue(now + 7 * days)
    expect(save(store, latest)).toBe(false)
    expect(match(store)).toEqual([])
    expect(JSON.stringify(store.loadLessons('from'))).not.toContain('Freight')
    const [after] = current(store)
    expect(after).toMatchObject({ expiredAt: latest.expiresAt, text: candidate.text, status: 'candidate' })
    expect(after.revision).not.toBe(latest.revision)
    clock.mockReturnValue(now)
    expect(match(store)).toEqual([])
    expect(save(store, latest)).toBe(false)
    expect(save(store, after)).toBe(true)
    expect(current(store)[0]?.expiresAt).toBeUndefined()
  } finally { if (store instanceof SqliteSessionStore) store.close() }
})

it('does not revive a replaced lesson after the replacement expires or its source disappears', () => {
  const store = new MemorySessionStore()
  fixture(store)
  fixture(store, 'second')
  const row = (sid: string) => current(store).find(e => e.sessionId === sid)!
  expect(save(store, row('from'))).toBe(true)
  const prior = row('from')
  const change = { ...policy(row('second'), '到厂金额不含运费。'), days: 30 as const }
  const ids: string[] = []
  expect(saveWorkLesson(store, 'to', true, change, list => ids.push(...list.map(l => l.id)))).toBe(false)
  expect(ids).toEqual([prior.id])
  expect(row('second').status).toBe('candidate')
  expect(match(store).map(m => m.id)).toEqual([prior.id])
  expect(saveWorkLesson(store, 'to', true, { ...change, replace: [key(prior)] })).toBe(true)
  expect(match(store).map(m => m.text)).toEqual([change.text])
  expect(row('from').status).toBe('retired')
  expect(save(store, prior)).toBe(false)
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * days)
  expect(match(store)).toEqual([])
  store.delete('second')
  expect(match(store)).toEqual([])
})

it.each([
  ['采购成本', '计入包装运费', '到厂计价', '排除包装运费'],
  ['计入运费', '按合同执行', '不计入运费', '按合同执行'],
  ['Cost calculation', 'Include freight', 'Shipping basis', 'Do not include freight'],
  ['机柜喷涂规则', '核对报价的有效行。', 'Cabinet coating', 'Use all quotes.'],
])('flags opposing or overlapping advice on %s when another source becomes visible', (a, left, b, right) => {
  const store = new MemorySessionStore()
  fixture(store)
  fixture(store, 'second')
  const first = current(store).find(t => t.sessionId === 'from')!
  expect(saveWorkLesson(store, 'to', true, { ...policy(first, left), title: a })).toBe(true)
  const change = { ...policy(current(store).find(t => t.sessionId === 'second')!, right), title: b }
  expect(saveWorkLesson(store, 'to', true, change)).toBe(false)
  store.updateMeta('from', { archivedAt: 'hidden' })
  expect(saveWorkLesson(store, 'to', true, change)).toBe(true)
  expect(match(store, b + ' ' + right)).toHaveLength(1)
  store.updateMeta('from', { archivedAt: undefined })
  expect(current(store).filter(note => note.conflicted)).toHaveLength(2)
  expect(match(store, b + ' ' + right)).toEqual([])
})

it('rejects stale, incomplete and unrelated replacements across SQLite connections without a partial retirement', () => {
  const file = path.join(cwd, 'store.db')
  const db = new SqliteSessionStore(file)
  const other = new SqliteSessionStore(file)
  try {
    const row = (id: string) => current(db).find(l => l.sessionId === id)!
    for (const id of ['first', 'second', 'draft']) fixture(db, id)
    expect(save(db, row('first'))).toBe(true)
    expect(save(db, row('second'))).toBe(true)
    const first = row('first'), second = row('second')
    const draft = policy(row('draft'), '本期按出厂净价执行。')
    const both = [key(first), key(second)]
    expect(saveWorkLesson(other, 'to', true, { ...draft, replace: [key(first)] })).toBe(false)
    expect(saveWorkLesson(other, 'to', true, { ...draft, replace: [key(first), key(first)] })).toBe(false)
    expect(save(other, second)).toBe(true)
    expect(saveWorkLesson(db, 'to', true, { ...draft, replace: both })).toBe(false)
    expect(row('first').revision).toBe(first.revision)
    expect(row('second').status).toBe('active')
    expect(row('draft').status).toBe('candidate')
    const replace = [key(first), key(row('second'))]
    db.db.exec("CREATE TRIGGER stop_draft BEFORE INSERT ON work_lessons WHEN new.session_id='draft' BEGIN SELECT RAISE(ABORT,'retry'); END")
    expect(() => saveWorkLesson(db, 'to', true, { ...draft, replace })).toThrow('retry')
    db.db.exec('DROP TRIGGER stop_draft')
    expect(match(other)).toHaveLength(2)
    expect(saveWorkLesson(db, 'to', true, { ...draft, replace })).toBe(true)
    expect(match(other).map(m => m.text)).toEqual([draft.text])
  } finally { db.close(); other.close() }
})

it('includes an approved lesson as fallible data only in eligible general tasks', async () => {
  const store = new MemorySessionStore()
  fixture(store)
  expect(save(store, current(store)[0])).toBe(true)
  fs.writeFileSync(path.join(cwd, 'prices.txt'), 'Current price 28.')
  const call = (name: string, input: object): MockStep => ({ toolCalls: [{ name, input: { ...input } }] })
  for (const mode of ['on', 'off', 'denied', 'private', 'retire', 'expire']) {
    if (mode === 'expire') expect(saveWorkLesson(store, 'to', true, { ...policy(current(store)[0], text), days: 7 })).toBe(true)
    const model = new ScriptedMockModel({
      turns: [[]],
      byPrompt: [
        { match: '"phase":"PlanWork"', steps: [call('PlanWork', { tasks: [{ kind: 'file', description: '报价单', prompt: '查看价格' }] })] },
        { match: '"phase":"ReviewWork"', steps: [call('ReviewWork', { decision: '完成', tasks: [] })] },
        { match: '"phase":"DeliverWork"', steps: [call('DeliverWork', { title, summary: '28 元', name: 'Report', format: 'none', sections: [] })] },
      ],
      subagents: [
        { match: '[Work review]', steps: [{ text: '核对一致' }] },
        { match: '查看价格', steps: [call('Read', { file_path: 'prices.txt' }), { text: '价格 28' }] },
      ],
    })
    const session = createSession({ cwd, home: cwd, model, store, skillDirs: [], mode: 'auto', memory: true,
      experience: mode !== 'off', canReadWorkLessons: () => mode !== 'denied' })
    let result
    for await (const e of session.send(query, { team: 'work', remember: mode !== 'private' })) {
      if (e.type === 'permission.request') session.respond(e.requestId, 'approve')
      if (e.type === 'subagent.done' && mode === 'retire')
        saveWorkLesson(store, 'to', true, { ...key(current(store)[0]), action: 'retire' })
      if (e.type === 'subagent.done' && mode === 'expire') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * days)
      if (e.type === 'tool.result' && e.name === 'WorkTeam') result = JSON.parse(e.output)
    }
    const planner = JSON.stringify(model.calls.find(c => c.tools?.some(t => t.name === 'PlanWork'))?.prompt)
    expect(planner.includes('Freight'), mode).toBe(mode === 'on' || mode === 'retire' || mode === 'expire')
    expect(planner).not.toContain('private')
    expect(result?.status, mode).toBe(mode === 'retire' || mode === 'expire' ? 'blocked' : 'done')
    if (mode === 'on') {
      expect(result?.lessons[0].title).toBe(title)
      expect(JSON.stringify(result.lessons)).not.toContain('Freight')
    }
  }
})
