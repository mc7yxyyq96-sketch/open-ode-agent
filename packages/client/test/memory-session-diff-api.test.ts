import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { diffMemorySnapshots, recordMemorySessionChange } from '@ode/core'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

// BL-330b: GET /api/memory carries the per-chat memory diff, with chat existence, filtered by cwd
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-session-api-')))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  fs.rmSync(home, { recursive: true, force: true })
})

it('lists recent chats\' memory changes; deleted chats stay without a link; other projects are filtered out', async () => {
  const s = await startServer({ home, sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [] } as any }, heartbeatMs: 50 })
  servers.push(s)
  const c = new AgentClient(s.url, s.token)
  const shop = path.join(home, 'shop')
  const other = path.join(home, 'other')
  fs.mkdirSync(shop)
  fs.mkdirSync(other)
  expect((await c.memory(shop)).sessions).toEqual([])
  const chat = (await c.createSession({ cwd: shop, provider: 'mock' })).meta
  const item = (id: string, text: string, project?: string) => ({ id, text, scope: (project ? 'project' : 'user') as 'project' | 'user', ...(project ? { project } : {}) })
  recordMemorySessionChange(home, { sessionId: chat.id, project: shop, at: '2026-11-07T14:00:00.000Z', diff: diffMemorySnapshots(new Map([['old', item('old', '[next-step] 补上登录边界测试', shop)]]), new Map([['new', item('new', '[next-step] 先修购物车价格', shop)]])) })
  recordMemorySessionChange(home, { sessionId: 'gone', project: other, at: '2026-11-07T15:00:00.000Z', diff: diffMemorySnapshots(new Map(), new Map([['o', item('o', 'other project note', other)], ['u', item('u', 'likes tea')]])) })
  const here = (await c.memory(shop)).sessions!
  expect(here.map((e) => e.sessionId)).toEqual(['gone', chat.id])
  expect(here[0]).toMatchObject({ exists: false, added: [{ id: 'u', text: 'likes tea' }] }) // the other project's note is not shown here
  expect(here[1]).toMatchObject({ exists: true, added: [{ id: 'new' }], removed: [{ id: 'old', text: '[next-step] 补上登录边界测试' }] })
  expect((await c.memory(other)).sessions!.map((e) => e.sessionId)).toEqual(['gone'])
  expect((await c.memory()).sessions).toHaveLength(2)
})
