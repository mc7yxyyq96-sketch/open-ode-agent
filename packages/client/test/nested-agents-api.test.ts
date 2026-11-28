import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient } from '../src'

// NS-d over the API: with agents.maxDepth 2 (user settings) a sub-agent's own sub-agent is listed right under it (level,
// parent), its transcript / estimate / follow-up go through the main chat only
let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsd-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'nsd-home-'))
  fs.writeFileSync(path.join(dir, 'app.ts'), 'export const answer = 42\n')
  fs.mkdirSync(path.join(home, '.ode'))
  fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ agents: { maxDepth: 2 } }))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
const task = (prompt: string, role: string) => ({ toolCalls: [{ name: 'Task', input: { description: prompt.toLowerCase(), prompt, subagent_type: role } }] })
const script = {
  turns: [[task('Map the project', 'research'), { text: 'Mapped.' }]],
  subagents: [
    { match: 'Map the project', steps: [task('Read app.ts for me', 'explore'), { text: 'Mapped with help.' }] },
    { match: 'Read app.ts for me', steps: [{ toolCalls: [{ name: 'Read', input: { file_path: 'app.ts' } }] }, { text: 'answer = 42' }, { text: 'Updated: a const.' }] },
  ],
}

describe('NS-d nested sub-agents over the API', () => {
  it('lists the tree; a level-2 sub-agent is readable and can be woken up through the main chat only', async () => {
    const s = await startServer({ home, sessionsDir: path.join(home, 'sessions'), skillDirs: [], env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    await new Promise<void>((resolve) => {
      const sub = c.subscribe(id, (e: WireEvent) => e.type === 'done' && (sub.close(), resolve()))
      void c.send(id, 'map it')
    })
    const list = await c.agents(id)
    expect(list.map((a) => [a.role, a.depth ?? 1])).toEqual([['research', 1], ['explore', 2]])
    const [top, grand] = list
    expect(grand).toMatchObject({ parentAgentId: top!.id, status: 'done' })
    expect(JSON.stringify((await c.agentTranscript(id, grand!.id)).messages)).toContain('answer = 42')
    // not through the sub-agent's own id
    await expect(c.agentTranscript(top!.id, grand!.id)).rejects.toMatchObject({ status: 404 })
    expect((await c.messageAgent(id, grand!.id, { text: 'Is it a const?' })).result).toMatchObject({ kind: 'resumed' })
    for (let i = 0; i < 100 && (await c.agents(id))[1]!.status === 'running'; i++) await new Promise((ok) => setTimeout(ok, 50))
    expect((await c.agents(id))[1]).toMatchObject({ status: 'done', followUps: 1, depth: 2 })
  })
})
