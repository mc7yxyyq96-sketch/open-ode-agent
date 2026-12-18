import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSession, MemorySessionStore, ScriptedMockModel, type SessionMeta } from '@ode/core'
import { createApp } from '@ode/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentClient } from '../src'

let home: string
let close: (() => Promise<void>) | undefined

afterEach(async () => {
  await close?.()
  close = undefined
  if (home) fs.rmSync(home, { recursive: true, force: true })
})

async function boot() {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fold-work-history-')))
  const cwd = path.join(home, 'project')
  fs.mkdirSync(cwd)
  const store = new MemorySessionStore()
  const server = createApp({
    home, store, token: 'local', skillDirs: [], usageLog: false,
    env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: [] }, rulesWatchMs: 0,
  })
  close = () => server.close()
  const client = new AgentClient('http://127.0.0.1', 'local', async (url, init) => server.app.request(String(url), init))
  const { meta: { id } } = await client.createSession({ cwd, provider: 'mock', model: 'main' })
  const waitIdle = () => vi.waitFor(() => expect(server.live.get(id)?.busy).toBe(false), { interval: 10, timeout: 3000 })
  const post = (body: object) => server.app.request('/api/sessions/' + id + '/messages', {
    method: 'POST', headers: { Authorization: 'Bearer local', 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'review prices', ...body }),
  })
  function save(sourceId: string, toolCallId = 'call_42', meta: Partial<SessionMeta> = {}, extra: object = {}) {
    if (!store.get(sourceId)) store.create({ id: sourceId, cwd, model: 'mock/main', createdAt: new Date().toISOString(), ...meta })
    const toolName = 'WorkTeam'
    const value = JSON.stringify({
      sessionId: sourceId, workId: toolCallId, version: 1, status: 'done',
      title: '报价核对', summary: '共计 3 家供应商。' + '可比较。'.repeat(50),
      sources: [{ ref: 'hidden-source.csv' }], tables: [{ values: [['private cell']] }], ...extra,
    })
    store.append(sourceId,
      { role: 'user', content: 'private question' },
      { role: 'assistant', content: [{ type: 'tool-call', toolName, toolCallId, input: { tasks: [] } }] },
      { role: 'tool', content: [{ type: 'tool-result', toolName, toolCallId, output: { type: 'text', value } }] })
  }
  const send = (workResume: string) => client.send(id, 'check for updates', undefined, undefined, { team: 'work', workResume })
  return { client, store, save, server, waitIdle, send, post, id }
}

describe('user-selected project work history', () => {
  it('lists only the last successful result of each other chat, limited and without sources or rows', async () => {
    const { client, id, save, server } = await boot()
    expect(await client.config()).toMatchObject({ workHistory: true, workRetry: true, workResearch: true })
    save(id)
    for (let i = 1; i <= 15; i++) save('other_' + i, 'call_old', { updatedAt: new Date(1000 * i).toISOString() })
    save('other_15', 'call_new')
    save('other_15', 'call_bad', {}, { status: 'blocked' })
    const sessionBefore = server.live.get(id)?.session
    const { items } = await client.workHistory(id)
    expect(server.live.get(id)?.session).toBe(sessionBefore)
    expect(items).toHaveLength(10)
    expect(items[0]).toEqual({ id: 'other_15:call_new', title: '报价核对', summary: expect.any(String), updatedAt: new Date(15_000).toISOString() })
    expect(items[0]!.summary.length).toBeLessThanOrEqual(160)
    expect(items[9]!.id).toBe('other_6:call_old')
    expect(JSON.stringify(items)).not.toMatch(/private|hidden-source/)
    const denied = await server.app.request('/api/sessions/' + id + '/work-history')
    expect(denied.status).toBe(401)
    await expect(client.workHistory('missing')).rejects.toMatchObject({ status: 404 })
  })

  it('rejects inaccessible, hidden, private, different-project, mismatched and nested receipts even by exact id', async () => {
    const { id, save, send, store, client } = await boot()
    const metadata = [
      { parentId: id }, { agentRole: 'analyst' }, { cwd: home }, { memory: false }, { keepOutOfPastChats: 'yes' },
      { archivedAt: 'yes' }, { notRemembered: [{ index: 0, by: 'switch' as const }] },
    ]
    for (const [i, m] of metadata.entries()) save('s' + i, 'call_42', m)
    save('forged', 'call_42', {}, { sessionId: id })
    save('private', 'call_42', {}, { privateWork: true })
    save('detached')
    store.get('detached')!.messages.splice(1, 1)
    save(id)
    expect((await client.workHistory(id)).items).toEqual([])
    for (const sid of [...metadata.map((_, i) => 's' + i), 'forged', 'private', 'detached', id]) {
      await expect(send(sid + ':call_42')).rejects.toMatchObject({ status: 400, code: 'work_resume_invalid' })
    }
    expect(store.get(id)?.messages).toHaveLength(3)
  })

  it('resolves only after explicit selection and revalidates changes, deletion and memory status', async () => {
    const { client, id, save, send, waitIdle, server, store } = await boot()
    save('source')
    const ref = (await client.workHistory(id)).items[0]!.id
    await client.send(id, 'hello')
    await waitIdle()
    const session = server.live.get(id)!.session!
    const spy = vi.spyOn(session, 'send')
    expect(session.workHistory()[0]?.id).toBe(ref)
    await send(ref)
    await waitIdle()
    expect(spy).toHaveBeenCalledWith('check for updates', expect.objectContaining({ team: 'work', workResume: ref }))
    await client.send(id, 'ordinary')
    await waitIdle()
    expect(spy.mock.calls.at(-1)?.[1]?.workResume).toBeUndefined()
    spy.mockClear()
    save('source', 'call_latest')
    await expect(send(ref)).rejects.toMatchObject({ code: 'work_resume_invalid' })
    const fresh = (await client.workHistory(id)).items[0]!.id
    store.updateMeta('source', { keepOutOfPastChats: 'hidden' })
    expect((await client.workHistory(id)).items).toEqual([])
    await expect(send(fresh)).rejects.toMatchObject({ code: 'work_resume_invalid' })
    store.updateMeta('source', { keepOutOfPastChats: undefined })
    await client.updateSession(id, { memory: false })
    expect((await client.workHistory(id)).items).toEqual([])
    await expect(send(fresh)).rejects.toMatchObject({ code: 'work_resume_invalid' })
    await client.updateSession(id, { memory: true })
    store.delete('source')
    await expect(send(fresh)).rejects.toMatchObject({ code: 'work_resume_invalid' })
    expect(spy).not.toHaveBeenCalled()
  })

  it.each([{ memory: { pastChats: false } }, { memory: { enabled: false } }, { permissions: { deny: ['PastChats'] } }, { permissions: { ask: ['PastChats'] } }])('enforces live history settings %j', async settings => {
    const { client, id, save, send } = await boot()
    save('source')
    const ref = (await client.workHistory(id)).items[0]!.id
    fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify(settings))
    expect((await client.workHistory(id)).items).toEqual([])
    await expect(send(ref)).rejects.toMatchObject({ status: 400, code: 'work_resume_invalid' })
  })

  it('rejects malformed opt-ins and stale restarts before recording a message', async () => {
    const { client, id, post } = await boot()
    for (const body of [
      { team: 'work', workResume: 'other:call_x:y' }, { team: 'work', workResume: 'other/../:call_2' },
      { team: 'work', workRetry: {} }, { team: 'work', workRetry: 'source:call_2' }, { team: 'work', workRetry: 'call_absent' },
      { team: 'work', workRetry: 'call_2', workResume: 'call_1' }, { team: 'work', workRetry: 'call_2', workResearch: true },
      { team: 'work', workResearch: false }, { team: 'work', workResearch: 'true' }, { team: 'code', workResearch: true },
      { workRetry: 'call_2' }, { workResearch: true },
    ]) expect((await post(body)).status, JSON.stringify(body)).toBe(400)
    expect(await client.getSession(id)).toMatchObject({ busy: false, messages: [] })
  })

  it('honors changed host privacy settings in an already running engine', async () => {
    const { client, id, save, server, waitIdle } = await boot()
    save('source')
    await client.send(id, 'hello')
    await waitIdle()
    const session = server.live.get(id)!.session!
    const ref = session.workHistory()[0]!.id
    expect(session.teamError('work', ref)).toBeUndefined()
    fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
    const filename = path.join(home, '.ode', 'settings.json')
    fs.writeFileSync(filename, JSON.stringify({ memory: { pastChats: false } }))
    expect(session.workHistory()).toEqual([])
    expect(session.teamError('work', ref)).toBeTruthy()
    fs.writeFileSync(filename, '{')
    expect(session.workHistory()).toEqual([])
    expect(session.teamError('work', ref)).toBeTruthy()
    fs.writeFileSync(filename, '{}')
    expect(session.teamError('work', ref)).toBeUndefined()
  })

  it('only hands the selected summary and references to the planner and uses a new local read', async () => {
    const { id, save, client, store } = await boot()
    save('source')
    save('unselected', 'call_old', {}, { summary: 'another private project brief' })
    const ref = (await client.workHistory(id)).items.find(i => i.id === 'source:call_42')!.id
    const cwd = store.get(id)!.meta.cwd
    fs.writeFileSync(path.join(cwd, 'terms.txt'), 'Budget updated to 1,200.')
    const call = (name: string, input: Record<string, unknown>) => ({ toolCalls: [{ name, input }] })
    const model = new ScriptedMockModel({
      turns: [],
      byPrompt: [
        { match: '"phase":"PlanWork"', steps: [call('PlanWork', { tasks: [{ kind: 'file', description: 'Read terms', prompt: 'Look at terms' }] })] },
        { match: '"phase":"ReviewWork"', steps: [call('ReviewWork', { decision: 'Ready', tasks: [] })] },
        { match: '"phase":"DeliverWork"', steps: [call('DeliverWork', { title: 'Update', summary: 'Current limit 1200.', name: 'Report', sections: [], format: 'none' })] },
      ],
      subagents: [
        { match: '[Work review]', steps: [{ text: 'Verified against local file' }] },
        { match: 'Look at terms', steps: [call('Read', { file_path: 'terms.txt' }), { text: 'Current budget is 1200.' }] },
      ],
    })
    const session = createSession({ cwd, home, sessionId: id, skillDirs: [], model, store, memory: true, mode: 'auto' })
    const events = []
    for await (const event of session.send('Use the previous results to check the budget.', { team: 'work', workResume: ref })) {
      events.push(event)
      if (event.type === 'permission.request') session.respond(event.requestId, 'deny')
    }
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
    expect(events.some(e => e.type === 'tool.result' && e.name === 'Read' && e.output.includes('1,200'))).toBe(true)
    const prompts = JSON.stringify(model.calls.filter(c => c.tools?.[0]?.name === 'PlanWork').map(c => c.prompt))
    expect(prompts).toContain('共计 3 家供应商')
    expect(prompts).toContain('hidden-source.csv')
    expect(prompts).not.toMatch(/private cell|private question|another private project brief/)
  })

  it('rechecks server support and sends only the selected options', async () => {
    let upgraded = false
    const posts: unknown[] = []
    const client = new AgentClient('http://127.0.0.1', 'local', async (_, init) => {
      if (init?.method !== 'POST') return Response.json({ teamTurns: true, workTeamTurns: true, workHistory: upgraded, workRetry: upgraded, workResearch: upgraded })
      posts.push(JSON.parse(String(init.body)))
      return Response.json({ ok: true })
    })
    const send = (o: { workResume?: string; workResearch?: true; workRetry?: string }) =>
      client.send('id', 'run', undefined, undefined, { team: 'work', ...o })
    for (const extra of [{ workResume: 'other:call_1' }, { workResearch: true as const }, { workRetry: 'call_2' }])
      await expect(send(extra)).rejects.toMatchObject({ status: 409, code: 'team_unavailable' })
    upgraded = true
    await expect(send({ workRetry: 'call_2', workResearch: true })).rejects.toMatchObject({ code: 'work_retry_invalid' })
    await send({ workResearch: true, workResume: 'other:call_1' })
    await send({ workRetry: 'call_2' })
    expect(posts).toEqual([
      { text: 'run', team: 'work', workResume: 'other:call_1', workResearch: true },
      { text: 'run', team: 'work', workRetry: 'call_2' },
    ])
  })
})

describe('project work library', () => {
  const pdf = { format: 'pdf', path: '报价清单.pdf', bytes: 3, digest: createHash('sha256').update('abc').digest('hex') }

  it('searches current and earlier receipts, using only visible metadata and pagination', async () => {
    const { client, save, id, server } = await boot()
    const before = server.live.get(id)?.session
    expect(await client.config()).toMatchObject({ workLibrary: true })
    save(id, 'call_self', {}, { title: '本次任务', completedAt: '2026-11-05T16:25:12.000Z' })
    save('source', 'call_first', {}, { summary: 'First quarter', files: [pdf], completedAt: '2026-11-01T10:00:00.000Z' })
    save('source', 'call_next', {}, { title: '又一个报价', completedAt: '2026-11-03T10:00:00.000Z' })
    save('source', 'call_missing', {}, { status: 'blocked' })
    const page = await client.workLibrary(id, { offset: 1, limit: 1 })
    expect(page).toMatchObject({ enabled: true, total: 3, items: [{ workId: 'call_next' }] })
    const search = await client.workLibrary(id, { q: '"first quarter" 清单.PDF hidden-source.CSV -本次' })
    expect(search).toMatchObject({ total: 1, items: [{ sessionId: 'source', workId: 'call_first', files: [pdf] }] })
    expect(search.items[0]!.id).toMatch(/^pin:source:[a-f0-9]{64}$/)
    expect((await client.workLibrary(id, { q: 'private' })).total).toBe(0)
    expect(JSON.stringify(search)).not.toMatch(/private question|private cell|tool-call/)
    expect(server.live.get(id)?.session).toBe(before)
    await expect(client.workLibrary('missing')).rejects.toMatchObject({ status: 404 })
    for (const query of [{ q: 'x'.repeat(501) }, { limit: 0 }, { limit: 51 }, { offset: -1 }, { offset: 0.1 }])
      await expect(client.workLibrary(id, query)).rejects.toMatchObject({ status: 400 })
  })

  it('requires the exact historic output and rechecks its privacy on reuse', async () => {
    const { id, save, send, client, store, server, waitIdle } = await boot()
    save('source', 'call_old')
    const pin = (await client.workLibrary(id)).items[0]!.id
    save('source', 'call_new')
    await expect(send('source:call_old')).rejects.toMatchObject({ code: 'work_resume_invalid' })
    await send(pin)
    await waitIdle()
    const session = server.live.get(id)!.session!
    expect(session.teamError('work', pin)).toBeUndefined()
    store.updateMeta('source', { notRemembered: [{ index: 0, by: 'words' }] })
    expect(session.teamError('work', pin)).toBeTruthy()
    await expect(send(pin)).rejects.toMatchObject({ code: 'work_resume_invalid' })
    store.updateMeta('source', { notRemembered: [] })
    const message = store.get('source')!.messages[2]!
    if (message.role !== 'tool' || message.content[0]?.type !== 'tool-result' || message.content[0].output.type !== 'text') throw Error('No receipt')
    message.content[0].output.value = message.content[0].output.value.replace('报价核对', '新报价')
    await expect(send(pin)).rejects.toMatchObject({ code: 'work_resume_invalid' })
    const next = (await client.workLibrary(id, { q: '新报价' })).items[0]!.id
    expect(next).not.toBe(pin)
    expect(session.teamError('work', next)).toBeUndefined()
    store.delete('source')
    await expect(send(next)).rejects.toMatchObject({ code: 'work_resume_invalid' })
  })

  it('refuses disabled, hidden, private, unrelated and detached records, also within this chat', async () => {
    const { save, id, client, store, send } = await boot()
    save(id, 'call_local')
    const pin = (await client.workLibrary(id)).items[0]!.id
    save(id, 'call_private', {}, { privateWork: true })
    save('unrelated', 'call_1', { cwd: home })
    save('child', 'call_1', { parentId: id })
    save('hidden', 'call_1', { keepOutOfPastChats: 'hidden' })
    save('archived', 'call_1', { archivedAt: 'archived' })
    save('off', 'call_1', { memory: false })
    save('damaged', 'call_1', {}, { sessionId: id })
    save('detached')
    store.get('detached')!.messages.splice(1, 1)
    expect(await client.workLibrary(id)).toMatchObject({ total: 1, items: [{ id: pin }] })
    store.updateMeta(id, { keepOutOfPastChats: 'hide' })
    expect((await client.workLibrary(id)).total).toBe(0)
    await expect(send(pin)).rejects.toMatchObject({ code: 'work_resume_invalid' })
    store.updateMeta(id, { keepOutOfPastChats: undefined, memory: false })
    expect(await client.workLibrary(id)).toEqual({ enabled: false, total: 0, items: [] })
    await expect(send(pin)).rejects.toMatchObject({ code: 'work_resume_invalid' })
  })

  it('verifies recorded outputs only, without exposing contents or following links', async () => {
    const { id, client, store, save } = await boot()
    save('source', 'call_pdf', {}, { files: [pdf] })
    save('source', 'call_bad', {}, { files: [{ ...pdf, path: '../external.pdf' }] })
    const list = await client.workLibrary(id)
    expect(list.items.find(i => i.workId === 'call_bad')?.files).toEqual([])
    const pin = list.items.find(i => i.workId === 'call_pdf')!.id
    const cwd = store.get(id)!.meta.cwd
    const file = path.join(cwd, pdf.path)
    const check = (p = pdf.path) => client.checkWorkFile(id, pin, p)
    expect(await check()).toEqual({ state: 'unavailable' })
    fs.writeFileSync(file, 'abc')
    expect(await check()).toEqual({ state: 'same' })
    expect(await check('../external.pdf')).toEqual({ state: 'unavailable' })
    fs.writeFileSync(file, 'abd')
    expect(await check()).toEqual({ state: 'changed' })
    fs.unlinkSync(file)
    const ext = path.join(home, 'external.pdf')
    fs.writeFileSync(ext, 'abc')
    fs.linkSync(ext, file)
    expect(await check()).toEqual({ state: 'unavailable' })
    fs.unlinkSync(file)
    if (process.platform !== 'win32') {
      fs.symlinkSync(ext, file)
      expect(await check()).toEqual({ state: 'unavailable' })
      fs.unlinkSync(file)
    }
    fs.writeFileSync(file, 'abc')
    fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
    const settings = path.join(home, '.ode', 'settings.json')
    fs.writeFileSync(settings, JSON.stringify({ permissions: { deny: ['Read'] } }))
    expect(await check()).toEqual({ state: 'unavailable' })
    fs.writeFileSync(settings, JSON.stringify({ memory: { pastChats: false } }))
    expect(await client.workLibrary(id)).toEqual({ enabled: false, total: 0, items: [] })
    expect(await check()).toEqual({ state: 'unavailable' })
  })
})
