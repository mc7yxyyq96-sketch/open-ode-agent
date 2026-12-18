import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { INTERRUPTED_RESULT, type SessionMeta } from '@ode/core'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createApp } from '../src/app'
import { startServer } from '../src'
import { saveQueue } from '../src/queue-store'

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fold-restart-')))
let id: string, workId: string, source: string, home: string
const closes: Array<() => Promise<void>> = []
const dir = () => path.join(home, '.ode', 'work-restarts')
const opts = () => ({ home, token: 'local', skillDirs: [], usageLog: false as const, rulesWatchMs: 0,
  env: { ODE_MOCK_SCRIPT: path.join(source, 'model.json') } })

beforeAll(() => {
  source = tmp()
  const fixture = fileURLToPath(new URL('./fixtures/work-crash.mjs', import.meta.url))
  const proc = spawnSync(process.execPath, ['--import', 'tsx', fixture, source], {
    cwd: path.resolve(path.dirname(fixture), '../../../..'), encoding: 'utf8', timeout: 25000,
  })
  expect(proc.status, proc.stderr).toBe(73)
  const result = JSON.parse(fs.readFileSync(path.join(source, 'cut.json'), 'utf8'))
  expect(result).toMatchObject({ completed: 1, total: 2 })
  id = result.id
  workId = result.workId
}, 30000)
beforeEach(() => {
  home = tmp()
  fs.cpSync(path.join(source, '.ode'), path.join(home, '.ode'), { recursive: true })
})
afterEach(async () => {
  for (const close of closes.splice(0)) await close()
  fs.rmSync(home, { recursive: true, force: true })
})
afterAll(() => { if (source) fs.rmSync(source, { recursive: true, force: true }) })

it('recovers after abrupt process death once without a subscriber, rechecks local reads and finalizes the SQLite receipt', async () => {
  expect(fs.readFileSync(path.join(dir(), id + '.' + workId), 'utf8')).toMatch(/^[0-9a-f]{64}$/)
  const start = async () => {
    const s = await startServer(opts())
    closes.push(s.close)
    return async () => (await fetch(s.url + '/api/sessions/' + id, { headers: { authorization: 'Bearer local' } })).json() as Promise<any>
  }
  const detail = await start()
  await vi.waitFor(async () => expect((await detail()).busy).toBe(false))
  const { messages, meta } = await detail()
  expect(meta.workCheckpoint).toBeUndefined()
  expect(meta.run).toBeUndefined()
  expect(messages[2].content[0].output.value).toBe(INTERRUPTED_RESULT)
  expect(JSON.parse(messages.at(-2).content[0].output.value)).toMatchObject({
    status: 'done', long: true, recoveries: 1, retry: workId,
    tasks: [{ workKind: 'file', reused: true }, { workKind: 'review', status: 'done' }],
  })
  expect(fs.readdirSync(dir())).toEqual([])
  await closes.shift()!()
  const again = await start()
  expect((await again()).messages).toEqual(messages)
})

function boot(extra: Record<string, string> = {}) {
  const s = createApp({ ...opts(), env: { ...opts().env, ...extra } })
  closes.push(s.close)
  return s
}

it('keeps a dormant task available if a CLI command starts a separate server', async () => {
  const cli = fileURLToPath(new URL('../../../apps/cli/src/main.ts', import.meta.url))
  const proc = spawnSync(process.execPath, ['--import', 'tsx', cli, 'proxy', 'status', '--json'], {
    cwd: path.resolve(path.dirname(cli), '../../..'), encoding: 'utf8', timeout: 20000,
    env: { ...process.env, HOME: home, USERPROFILE: home, ODE_HOME: path.join(home, '.ode'),
      ODE_MOCK_SCRIPT: opts().env.ODE_MOCK_SCRIPT, ODE_MANAGED_POLICY: path.join(home, 'none.json') },
  })
  expect(proc.status, proc.stderr).toBe(0)
  expect(fs.readdirSync(dir())).toHaveLength(1)
  const server = await startServer({ ...opts(), recoverWork: false })
  closes.push(server.close)
  const detail = await fetch(server.url + '/api/sessions/' + id, { headers: { authorization: 'Bearer local' } })
  expect(await detail.json()).toMatchObject({ busy: false, meta: { workCheckpoint: { workId } } })
  expect(fs.readdirSync(dir())).toHaveLength(1)
  await closes.shift()!()
  const desktop = boot()
  desktop.recoverWork()
  expect(desktop.live.get(id)?.busy).toBe(true)
  await vi.waitFor(() => expect(desktop.live.get(id)?.busy).toBe(false), { timeout: 4000 })
  expect(desktop.store.get(id)!.meta.workCheckpoint).toBeUndefined()
})

it('honours an abort that arrives before the restored session is ready', async () => {
  const s = boot()
  s.recoverWork()
  const l = s.live.get(id)!
  expect(l.busy).toBe(true)
  expect(l.controller).toBeDefined()
  l.controller!.abort()
  await vi.waitFor(() => expect(l.busy).toBe(false))
  expect(s.store.get(id)!.messages).toHaveLength(2)
  expect(fs.readdirSync(dir())).toEqual([])
})

it('lets two servers opening the same database claim only one run', async () => {
  const first = boot(), second = boot()
  first.recoverWork()
  second.recoverWork()
  expect(first.live.get(id)?.busy).toBe(true)
  expect(second.live.has(id)).toBe(false)
  await vi.waitFor(() => expect(first.live.get(id)?.busy).toBe(false))
  expect(second.store.get(id)!.messages.filter(m => m.role === 'user')).toHaveLength(2)
})

it.each([
  'inactive','archived','private','hidden','disabled','paused','inflight','stale','mismatch','delivery','spent',
  'missing','changed','unavailable','key','endpoint','queue','invalid','complete','settings','hooks','mcp','budget',
])('leaves the job alone if the startup guard fails (%s)', async which => {
  const s = boot(which === 'unavailable' ? { ODE_MOCK_SCRIPT: '' } : which === 'key'
    ? { OPENAI_API_KEY: 'changed' } : which === 'endpoint' ? { OPENAI_BASE_URL: 'https://changed.invalid' } : {})
  const meta = s.store.get(id)!.meta
  const mark = meta.run!
  const point = meta.workCheckpoint!
  const set = (changes: Partial<SessionMeta>) => s.store.updateMeta(id, changes)
  const settings = (content: object) => fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify(content))
  switch (which) {
    case 'inactive': set({ run: undefined }); break
    case 'archived': set({ archivedAt: new Date().toISOString() }); break
    case 'private': set({ notRemembered: [{ index: 0, by: 'switch' }] }); break
    case 'hidden': set({ keepOutOfPastChats: 'yes' }); break
    case 'disabled': set({ memory: false }); break
    case 'paused': set({ stepPause: { steps: 2, at: 'now' } }); break
    case 'inflight': set({ run: { ...mark, pid: process.pid } }); break
    case 'stale': set({ run: { ...mark, startedAt: new Date(Date.now() - 86_401_000).toISOString() } }); break
    case 'mismatch': set({ run: { ...mark, pending: ['call_other'] } }); break
    case 'delivery': set({ workCheckpoint: { ...point, stage: 'delivery' } }); break
    case 'spent': set({ workCheckpoint: { ...point, recoveries: 1 } }); break
    case 'missing': fs.rmSync(dir(), { recursive: true }); break
    case 'changed': set({ model: 'mock/other' }); break
    case 'settings': settings({ permissions: { deny: ['Read'] } }); break
    case 'hooks': settings({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'false' }] }] } }); break
    case 'mcp': settings({ mcpServers: { sample: { command: 'false' } } }); break
    case 'budget': settings({ spendLimit: { turnCny: 1 } }); break
    case 'queue': saveQueue(home, id, [{ id: '1', text: 'next', at: 'today', kind: 'queue' }]); break
    case 'invalid': fs.writeFileSync(path.join(dir(), id + '.' + workId), '0'.repeat(64)); break
    case 'complete': s.store.append(id, { role: 'tool', content: [
      { type: 'tool-result', toolName: 'WorkTeam', toolCallId: workId, output: { type: 'text', value: '{"status":"done"}' } },
    ] }); break
  }
  const before = structuredClone(s.store.get(id)!.messages)
  s.recoverWork()
  expect(s.live.get(id)?.busy).toBeFalsy()
  expect(s.store.get(id)!.messages).toEqual(before)
})
