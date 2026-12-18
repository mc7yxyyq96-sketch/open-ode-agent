import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemorySessionStore, type MockScript, runGit } from '@ode/core'
import { createApp, type SendBody } from '@ode/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentClient } from '../src'

let home: string
let close: (() => Promise<void>) | undefined
afterEach(async () => {
  await close?.()
  close = undefined
  if (home) fs.rmSync(home, { recursive: true, force: true })
})

// Real app, client and session engine, but in-process fetch and an isolated mock provider.
async function boot(mockScript: MockScript = []) {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fold-team-api-')))
  const cwd = path.join(home, 'project')
  fs.mkdirSync(cwd)
  const store = new MemorySessionStore()
  const server = createApp({
    home, store, token: 'local', skillDirs: [], usageLog: false,
    env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript }, rulesWatchMs: 0,
  })
  close = () => server.close()
  const client = new AgentClient('http://127.0.0.1', 'local', async (url, init) => server.app.request(String(url), init))
  const { meta: { id } } = await client.createSession({ cwd, provider: 'mock', model: 'main' })
  const waitIdle = () => vi.waitFor(() => expect(server.live.get(id)?.busy).toBe(false), { interval: 10, timeout: 3000 })
  return { client, id, server, store, waitIdle }
}

describe('explicit team messages', () => {
  it('lists only successful child reads relative to the shared folder without their contents', async () => {
    const { client, id, waitIdle } = await boot({
      turns: [], subagents: [{ match: 'find receipts', steps: [
        { toolCalls: [{ name: 'Read', input: { file_path: 'report.md' } }, { name: 'Read', input: { file_path: 'missing.md' } }] },
        { text: 'Checked sources.' },
      ] }],
    })
    fs.writeFileSync(path.join(home, 'project', 'report.md'), 'Report body 393')
    await client.send(id, 'find receipts', undefined, undefined, { team: 'brief' })
    await waitIdle()
    const children = await client.agents(id)
    expect(children.map((child) => child.readPaths)).toEqual([['report.md'], ['report.md'], ['report.md']])
    expect(JSON.stringify(children)).not.toContain('Report body 393')
    expect(JSON.stringify(children)).not.toContain(home)
    expect((await client.agentTranscript(id, children[0]!.id)).agent.readPaths).toBeUndefined()
    expect((await client.getSession(id)).meta.agentReadPaths).toBeUndefined()
    expect((await client.getSession(children[0]!.id)).meta.agentReadPaths).toBeUndefined()
  })

  it('does not downgrade a dynamic request to a fixed or ordinary turn on old servers', async () => {
    const methods: string[] = []
    const client = new AgentClient('http://127.0.0.1', 'local', async (_, init) => {
      methods.push(init?.method ?? 'GET')
      return Response.json({ teamTurns: true })
    })
    await expect(client.send('id', 'work', undefined, undefined, { team: 'dynamic' })).rejects.toMatchObject({ code: 'team_unavailable' })
    expect(methods).toEqual(['GET'])
  })

  it('checks general task support on each send and sends only the selected call ID', async () => {
    let supported = true
    const sent: unknown[] = []
    const client = new AgentClient('http://127.0.0.1', 'local', async (_, init) => {
      if (init?.method !== 'POST') return Response.json({ teamTurns: true, dynamicTeamTurns: true, workTeamTurns: supported })
      sent.push(JSON.parse(String(init.body)))
      return Response.json({ ok: true })
    })
    const options = { team: 'work', workResume: 'call_42', summary: 'do not send' } as const
    await client.send('id', 'continue', undefined, undefined, options)
    supported = false
    await expect(client.send('id', 'other', undefined, undefined, options)).rejects.toMatchObject({ code: 'team_unavailable' })
    await expect(client.send('id', 'other', undefined, undefined, { workResume: 'call_42' })).rejects.toMatchObject({ code: 'work_resume_invalid' })
    await client.send('id', 'ordinary')
    expect(sent).toEqual([{ text: 'continue', team: 'work', workResume: 'call_42' }, { text: 'ordinary' }])
  })

  it('rejects incompatible, malformed or stale work references before storing the message', async () => {
    const { client, server, id } = await boot()
    const post = (body: object) => server.app.request('/api/sessions/' + id + '/messages', {
      method: 'POST', headers: { Authorization: 'Bearer local', 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'work', ...body }),
    })
    for (const team of [undefined, 'brief', 'code', 'dynamic', 'develop']) {
      expect((await post({ team, workResume: 'call_42' })).status).toBe(400)
    }
    for (const workResume of [true, 1, {}, null, '', '../old', 'x'.repeat(129), 'call_missing']) {
      expect((await post({ team: 'work', workResume })).status).toBe(400)
    }
    for (const bad of [{ delivery: 'queue' }, { delivery: 'steer' }, { planFirst: true }, { developHead: 'abc1234' }]) {
      expect((await post({ team: 'work', ...bad })).status).toBe(400)
    }
    expect(await client.getSession(id)).toMatchObject({ busy: false, queue: [], messages: [] })
  })

  it('passes the latest verified work ID through a non-Git session once and clears it for later sends', async () => {
    const { client, id, server, store, waitIdle } = await boot()
    expect((await client.config()).workTeamTurns).toBe(true)
    await client.send(id, 'ordinary')
    await waitIdle()
    const live = server.live.get(id)!
    const send = vi.spyOn(live.session!, 'send')
    const prior = { version: 1, status: 'done', sessionId: id, title: 'Counts', summary: '3 items', sources: [] }
    const toolName = 'WorkTeam'
    for (const toolCallId of ['call_first', 'call_latest']) {
      store.append(id,
        { role: 'assistant', content: [{ type: 'tool-call', toolName, toolCallId, input: {} }] },
        { role: 'tool', content: [{ type: 'tool-result', toolName, toolCallId, output: { type: 'text', value: JSON.stringify({ ...prior, workId: toolCallId }) } }] })
    }
    const resume = (workResume: string) => client.send(id, 'continue', undefined, undefined, { team: 'work', workResume })
    await expect(resume('call_first')).rejects.toMatchObject({ status: 400, code: 'work_resume_invalid' })
    expect(send).not.toHaveBeenCalled()
    await resume('call_latest')
    await waitIdle()
    expect(send).toHaveBeenCalledWith('continue', expect.objectContaining({ team: 'work', workResume: 'call_latest' }))
    await client.send(id, 'fresh task', undefined, undefined, { team: 'work' })
    await waitIdle()
    expect(send.mock.calls.at(-1)?.[1]?.team).toBe('work')
    expect(send.mock.calls.at(-1)?.[1]?.workResume).toBeUndefined()
    await client.send(id, 'ordinary again')
    await waitIdle()
    expect(send.mock.calls.at(-1)?.[1]?.team).toBeUndefined()
    expect(send.mock.calls.at(-1)?.[1]?.workResume).toBeUndefined()
  })

  it('checks development support on every dispatch without falling back to a normal message', async () => {
    let supported = true
    const sent: unknown[] = []
    const client = new AgentClient('http://127.0.0.1', 'local', async (_, init) => {
      if (init?.method === 'POST') {
        sent.push(JSON.parse(String(init.body)))
        return Response.json({ ok: true })
      }
      return Response.json({ teamTurns: true, dynamicTeamTurns: true, developTeamTurns: supported })
    })
    const options = { team: 'develop', developHead: 'abc1234' } as const
    await client.send('id', 'feature', undefined, undefined, options)
    supported = false
    await expect(client.send('id', 'other', undefined, undefined, options)).rejects.toMatchObject({ code: 'team_unavailable' })
    await client.send('id', 'ordinary')
    expect(sent).toEqual([{ text: 'feature', ...options }, { text: 'ordinary' }])
  })

  it('validates the Git preview before spending a planning turn, preserving the draft and idle chat', async () => {
    const { client, id, waitIdle } = await boot()
    const cwd = path.join(home, 'project')
    const submit = (developHead?: string) => client.send(id, 'write code', undefined, undefined, { team: 'develop', developHead })
    expect(await client.config()).toMatchObject({ teamTurns: true, developTeamTurns: true })
    await expect(submit()).rejects.toMatchObject({ code: 'team_git_required' })
    await runGit(cwd, ['init', '-q', '-b', 'main'])
    await expect(submit()).rejects.toMatchObject({ code: 'team_git_required' })
    await runGit(cwd, ['-c', 'user.name=Desktop', '-c', 'user.email=desktop@example.invalid', 'commit', '-qm', 'base', '--allow-empty'])
    const { status } = await client.gitStatus(cwd)
    expect(status?.head).toBeTruthy()
    await expect(submit('HEAD~1')).rejects.toMatchObject({ status: 400 })
    await expect(client.send(id, 'no mode', undefined, undefined, { developHead: status!.head })).rejects.toMatchObject({ status: 400 })
    await expect(submit('0000000000000000000000000000000000000000')).rejects.toMatchObject({ code: 'team_git_changed' })
    for (const d of ['queue', 'steer'] as const)
      await expect(client.send(id, 'write code', d, undefined, { team: 'develop' })).rejects.toMatchObject({ status: 400 })
    await expect(client.send(id, 'write code', undefined, undefined, { team: 'develop', planFirst: true })).rejects.toMatchObject({ status: 400 })
    expect(await client.getSession(id)).toMatchObject({ messages: [], busy: false, queue: [] })
    await client.send(id, 'normal chat')
    await waitIdle()
    expect(await client.agents(id)).toHaveLength(0)
  })

  it('pins the full Git commit in the core call and never reuses the write mode on the next turn', async () => {
    const { client, id, server, waitIdle } = await boot()
    const cwd = path.join(home, 'project')
    await runGit(cwd, ['init', '-q', '-b', 'main'])
    await runGit(cwd, ['-c', 'user.name=Desktop', '-c', 'user.email=desktop@example.invalid', 'commit', '-qm', 'base', '--allow-empty'])
    const head = (await runGit(cwd, ['rev-parse', 'HEAD'])).trim()
    await client.send(id, 'ordinary chat')
    await waitIdle()
    const live = server.live.get(id)!
    const send = vi.spyOn(live.session!, 'send')
    await client.send(id, 'add a feature', undefined, undefined, { team: 'develop', remember: false, developHead: head.slice(0, 7) })
    await waitIdle()
    expect(send).toHaveBeenCalledWith('add a feature', expect.objectContaining({ team: 'develop', developHead: head, remember: false }))
    // The mock provider returned prose instead of a plan. There must be no fallback write.
    expect(live.buffer.at(-1)).toMatchObject({ type: 'done', reason: 'error' })
    expect(await client.agents(id)).toHaveLength(0)
    await client.send(id, 'ordinary again')
    await waitIdle()
    expect(send.mock.calls.at(-1)?.[1]?.team).toBeUndefined()
    expect(send.mock.calls.at(-1)?.[1]?.developHead).toBeUndefined()
    expect(live.buffer.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
  })

  it('does not post a team request to a server lacking explicit support', async () => {
    const methods: string[] = []
    const client = new AgentClient('http://127.0.0.1', 'local', async (_, init) => {
      methods.push(init?.method ?? 'GET')
      return Response.json({})
    })
    await expect(client.send('id', 'work', undefined, undefined, { team: 'brief' })).rejects.toMatchObject({ code: 'team_unavailable' })
    await client.send('id', 'ordinary turn')
    expect(methods).toEqual(['GET', 'POST'])
  })

  it.each(['brief', 'code'] as const)('runs %s once, respects role pins and preserves the original user text and memory flag', async (team) => {
    const { client, id, waitIdle, server } = await boot()
    await client.setRoleModel('challenger', 'mock/second')
    const text = 'Compare the options in my notes.'
    expect(await client.send(id, text, undefined, undefined, { team, remember: false })).toEqual({ ok: true })
    await waitIdle()
    const children = await client.agents(id)
    expect(children.map((child) => child.role).sort()).toEqual(['analyst', 'challenger', 'verifier'])
    expect(children.every((child) => child.status === 'done')).toBe(true)
    expect(children.find((child) => child.role === 'challenger')?.model).toBe('mock/second')
    const detail = await client.getSession(id)
    expect(detail.meta.notRemembered).toEqual([{ index: 0, by: 'switch' }])
    expect(server.live.get(id)?.buffer.find((e) => e.type === 'turn.start')).toMatchObject({ text, notRemembered: 'switch' })
    await expect(client.send(children[0]!.id, 'recurse', undefined, undefined, { team })).rejects.toMatchObject({ status: 409 })
    await client.send(id, 'Ordinary next turn')
    await waitIdle()
    expect(await client.agents(id)).toHaveLength(3)
    expect((await client.getSession(id)).messages.at(-1)?.role).toBe('assistant')
    expect(server.live.get(id)?.buffer.some((e) => e.type === 'subagent.start')).toBe(false)
  })

  it('applies a role change made during a turn on the next turn, not halfway through verification', async () => {
    const { client, id, waitIdle, server } = await boot({
      turns: [], subagents: [{ match: 'first run', steps: [{ text: 'report', hangMs: 120 }] }],
    })
    await client.send(id, 'first run', undefined, undefined, { team: 'brief' })
    const live = server.live.get(id)!
    await vi.waitFor(() => expect(live.buffer.filter((e) => e.type === 'subagent.start')).toHaveLength(2), { interval: 5 })
    await client.setRoleModel('verifier', 'mock/next')
    expect(live.busy).toBe(true)
    await waitIdle()
    const first = await client.agents(id)
    expect(first.find((a) => a.role === 'verifier')?.model).toBe('mock/main')
    await client.send(id, 'second run', undefined, undefined, { team: 'code' })
    await waitIdle()
    const second = (await client.agents(id)).filter((a) => !first.some((prior) => prior.id === a.id))
    expect(second.find((a) => a.role === 'verifier')?.model).toBe('mock/next')
  })

  it('stops both active children and never starts the waiting verifier after cancellation', async () => {
    const { client, id, waitIdle, server } = await boot({
      turns: [], subagents: [{ match: 'wait here', steps: [{ text: 'pending', hangMs: 30_000 }] }],
    })
    await client.send(id, 'wait here', undefined, undefined, { team: 'brief' })
    await vi.waitFor(() => expect(server.live.get(id)?.buffer.filter((e) => e.type === 'subagent.start')).toHaveLength(2), { interval: 5 })
    await client.abort(id)
    await waitIdle()
    expect((await client.agents(id)).map((child) => child.status)).toEqual(['interrupted', 'interrupted'])
    expect(server.live.get(id)?.buffer.at(-1)).toMatchObject({ type: 'done', reason: 'aborted' })
  })

  it('rejects invalid inputs before storing messages or scheduling any work', async () => {
    const { client, id } = await boot()
    const team = 'brief'
    for (const bad of ['bad', '', false, null, {}]) {
      await expect(client.send(id, 'go', undefined, undefined, { team: bad as SendBody['team'] })).rejects.toMatchObject({ status: 400 })
    }
    for (const text of [' ', 'a'.repeat(32_001)]) {
      await expect(client.send(id, text, undefined, undefined, { team })).rejects.toMatchObject({ status: 400 })
    }
    for (const delivery of ['queue', 'steer'] as const) {
      await expect(client.send(id, 'go', delivery, undefined, { team })).rejects.toMatchObject({ status: 400 })
    }
    await expect(client.send(id, 'image', undefined, [{ data: 'iVBORw0KGgo=' }], { team })).rejects.toThrow(/image attachments/)
    await expect(client.send('missing', 'go', undefined, undefined, { team })).rejects.toMatchObject({ status: 404 })
    await client.updateSession(id, { mode: 'plan' })
    await expect(client.send(id, 'go', undefined, undefined, { team })).rejects.toMatchObject({ status: 409 })
    expect(await client.getSession(id)).toMatchObject({ busy: false, queue: [], messages: [] })
  })

  it('does not replace a busy turn or jump ahead of its queue after a stop', async () => {
    const { client, id, waitIdle } = await boot([{ text: 'waiting', hangMs: 30_000 }])
    await client.send(id, 'start')
    await expect(client.send(id, 'team', undefined, undefined, { team: 'code' })).rejects.toMatchObject({ status: 409 })
    await client.send(id, 'queued', 'queue')
    await client.abort(id)
    await waitIdle()
    await expect(client.send(id, 'team', undefined, undefined, { team: 'code' })).rejects.toMatchObject({ status: 409 })
    expect((await client.getSession(id)).queue.map((q) => q.text)).toEqual(['queued'])
    expect(await client.agents(id)).toHaveLength(0)
  })

  it('releases the busy flag when a preset excludes Task, leaving normal turns available', async () => {
    const { client, id, waitIdle } = await boot()
    await client.savePreset({ name: 'Solo', toolsOff: ['agents'] })
    const p = await client.previewPreset(id, 'Solo')
    await client.applyPreset(id, { preset: 'Solo', key: p.key })
    await expect(client.send(id, 'team', undefined, undefined, { team: 'brief' })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/Task tool/) })
    expect(await client.getSession(id)).toMatchObject({ busy: false, messages: [] })
    await client.send(id, 'hello')
    await waitIdle()
    expect((await client.getSession(id)).messages.at(-1)?.role).toBe('assistant')
  })
})
