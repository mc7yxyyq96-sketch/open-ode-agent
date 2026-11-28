import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadSettings, MemorySessionStore } from '@ode/core'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient, ApiError } from '../src'

// BL-182: what the agent finds when it looks back at earlier chats, and the switch for it
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'past-chats-home-')))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  fs.rmSync(home, { recursive: true, force: true })
})

describe('past chats API', () => {
  it('searches earlier chats and saves the switch', async () => {
    const store = new MemorySessionStore()
    const proj = path.join(home, 'proj')
    fs.mkdirSync(proj)
    store.create({ id: 'aaaa1111-0000', cwd: proj, model: 'mock', createdAt: '2026-10-01T00:00:00Z', title: 'Upload retries' })
    store.append('aaaa1111-0000', { role: 'user', content: 'make the upload retry with jitter' } as any)
    store.create({ id: 'bbbb2222-0000', cwd: proj, model: 'mock', createdAt: '2026-10-02T00:00:00Z', memory: false })
    store.append('bbbb2222-0000', { role: 'user', content: 'private upload jitter talk' } as any)
    store.create({ id: 'cccc3333-0000', cwd: path.join(home, 'other'), model: 'mock', createdAt: '2026-10-03T00:00:00Z' })
    store.create({ id: 'dddd4444-0000', cwd: proj, model: 'mock', createdAt: '2026-10-03T00:00:00Z', parentId: 'aaaa1111-0000' } as any)
    const s = await startServer({ home, store, skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [] } as any }, heartbeatMs: 50 } as any)
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    expect((await c.memory()).pastChats).toBe(true)
    const r = await c.pastChats('jitter', { cwd: proj })
    expect(r.enabled).toBe(true)
    expect(r.hits.map((h) => h.id)).toEqual(['aaaa1111-0000'])
    // BL-183: what the agent can see from here (the memory-off chat stays private; sub-agent transcripts never count)
    expect(r.counts).toEqual({ searchable: 2, here: 1, private: 1, memoryOff: 1, keptOut: 0 })
    expect(r.keptOut).toEqual([])
    expect((await c.setMemoryPastChats(false)).pastChats).toBe(false)
    expect(loadSettings(home, home).memory?.pastChats).toBe(false)
    expect((await c.pastChats('jitter', { cwd: proj })).enabled).toBe(false)
    const bad = await fetch(`${s.url}/api/memory/settings`, { method: 'PUT', headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ pastChats: 'yes' }) })
    expect(bad.status).toBe(400)
    await expect(c.pastChats('x', { cwd: 'relative/dir' })).rejects.toBeInstanceOf(ApiError)
  })
  it('BL-184: keeps one chat out of past chats and lets it back in', async () => {
    const store = new MemorySessionStore()
    const proj = path.join(home, 'proj')
    fs.mkdirSync(proj)
    store.create({ id: 'aaaa1111-0000', cwd: proj, model: 'mock', createdAt: '2026-10-01T00:00:00Z', title: 'Upload retries' })
    store.append('aaaa1111-0000', { role: 'user', content: 'make the upload retry with jitter' } as any)
    store.create({ id: 'bbbb2222-0000', cwd: proj, model: 'mock', createdAt: '2026-10-02T00:00:00Z', title: 'Salary talk' })
    store.append('bbbb2222-0000', { role: 'user', content: 'jitter in my salary negotiation' } as any)
    const s = await startServer({ home, store, skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [] } as any }, heartbeatMs: 50 } as any)
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    expect((await c.pastChats('jitter', { cwd: proj })).hits.map((h) => h.id).sort()).toEqual(['aaaa1111-0000', 'bbbb2222-0000'])
    // BL-188: the Memory preview leaves the open chat out of the hits and the counts
    const ex = await c.pastChats('jitter', { cwd: proj, exclude: 'bbbb2222-0000' })
    expect(ex.hits.map((h) => h.id)).toEqual(['aaaa1111-0000'])
    expect(ex.counts.searchable).toBe(1)
    expect((await c.pastChats('jitter', { cwd: proj })).counts.searchable).toBe(2)
    const v = await c.keepOutOfPastChats('bbbb2222-0000')
    expect(typeof v.meta.keepOutOfPastChats).toBe('string')
    const first = v.meta.keepOutOfPastChats
    // asking again keeps the first time
    expect((await c.keepOutOfPastChats('bbbb2222-0000')).meta.keepOutOfPastChats).toBe(first)
    const r = await c.pastChats('jitter', { cwd: proj })
    expect(r.hits.map((h) => h.id)).toEqual(['aaaa1111-0000'])
    expect(r.counts).toEqual({ searchable: 1, here: 1, private: 1, memoryOff: 0, keptOut: 1 })
    expect(r.keptOut).toEqual([{ id: 'bbbb2222-0000', title: 'Salary talk', cwd: proj, when: expect.any(String), keptOutAt: first }])
    // the chat itself is still there and in the list
    expect((await c.listSessions()).some((x: any) => x.id === 'bbbb2222-0000')).toBe(true)
    const bad = await fetch(`${s.url}/api/sessions/bbbb2222-0000`, { method: 'PATCH', headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ keepOutOfPastChats: 'yes' }) })
    expect(bad.status).toBe(400)
    expect((await c.keepOutOfPastChats('bbbb2222-0000', false)).meta.keepOutOfPastChats).toBeUndefined()
    expect((await c.pastChats('jitter', { cwd: proj })).counts.keptOut).toBe(0)
    expect(store.get('bbbb2222-0000')!.meta.keepOutOfPastChats).toBeUndefined()
  })
  it('BL-188: a file changed by a shell command counts, and says so', async () => {
    const store = new MemorySessionStore()
    const proj = path.join(home, 'proj')
    fs.mkdirSync(proj)
    store.create({ id: 'cccc3333-0000', cwd: proj, model: 'mock', createdAt: '2026-10-03T00:00:00Z', title: 'Bump version' })
    store.append(
      'cccc3333-0000',
      { role: 'user', content: 'bump the version' } as any,
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'b1', toolName: 'Bash', input: { command: "sed -i 's/2.3/2.4/' package.json" } }] } as any,
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'b1', toolName: 'Bash', output: { type: 'text', value: '' } }] } as any,
    )
    const s = await startServer({ home, store, skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [] } as any }, heartbeatMs: 50 } as any)
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    expect((await c.recentPastChats({ cwd: proj })).chats[0].recap).toMatchObject({ changed: ['package.json'], changedCount: 1, byCommand: 1, commands: 1 })
    const f = await c.recentPastChats({ cwd: proj, file: 'package.json' })
    expect(f.chats.map((x) => [x.id, x.edits, x.commandEdits])).toEqual([['cccc3333-0000', 1, 1]])
  })
  it('BL-186: lists the latest chats with a recap and the chats that changed a file', async () => {
    const store = new MemorySessionStore()
    const proj = path.join(home, 'proj')
    fs.mkdirSync(proj)
    store.create({ id: 'aaaa1111-0000', cwd: proj, model: 'mock', createdAt: '2026-10-01T00:00:00Z', title: 'Upload retries' })
    store.append(
      'aaaa1111-0000',
      { role: 'user', content: 'make the upload retry with jitter' } as any,
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'e1', toolName: 'Edit', input: { file_path: 'src/upload.ts' } }] } as any,
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'e1', toolName: 'Edit', output: { type: 'text', value: 'ok' } }] } as any,
      { role: 'assistant', content: 'Retries are in.' } as any,
    )
    store.create({ id: 'bbbb2222-0000', cwd: proj, model: 'mock', createdAt: '2026-10-02T00:00:00Z', memory: false })
    store.append('bbbb2222-0000', { role: 'user', content: 'private' } as any)
    const s = await startServer({ home, store, skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [] } as any }, heartbeatMs: 50 } as any)
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const r = await c.recentPastChats({ cwd: proj })
    expect(r.enabled).toBe(true)
    expect(r.chats.map((x) => x.id)).toEqual(['aaaa1111-0000'])
    expect(r.chats[0].recap).toMatchObject({ asked: 'make the upload retry with jitter', outcome: 'Retries are in.', changed: ['src/upload.ts'], changedCount: 1 })
    const f = await c.recentPastChats({ cwd: proj, file: 'src/upload.ts' })
    expect(f.file).toBe('src/upload.ts')
    expect(f.chats.map((x) => [x.id, x.edits])).toEqual([['aaaa1111-0000', 1]])
    expect((await c.recentPastChats({ cwd: proj, file: 'src/other.ts' })).chats).toEqual([])
    // BL-187: the preview leaves out the chat it is shown from
    expect((await c.recentPastChats({ cwd: proj, exclude: 'aaaa1111-0000' })).chats.map((x) => x.id)).not.toContain('aaaa1111-0000')
    expect((await c.recentPastChats({ cwd: proj, file: 'src/upload.ts', exclude: 'aaaa1111-0000' })).chats).toEqual([])
    const get = (q: string) => fetch(`${s.url}/api/memory/past-chats/recent?${q}`, { headers: { authorization: `Bearer ${s.token}` } })
    expect((await get('cwd=relative')).status).toBe(400)
    expect((await get(`cwd=${encodeURIComponent(proj)}&scope=nope`)).status).toBe(400)
    expect((await get(`cwd=${encodeURIComponent(proj)}&file=`)).status).toBe(400)
    expect((await get(`cwd=${encodeURIComponent(proj)}&file=${'x'.repeat(1001)}`)).status).toBe(400)
  })
})
