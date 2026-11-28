import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient } from '../src'

// Deleting a chat over the API drops the git refs its rewind restore points were kept as (INV-2g); they used to stay in
// the repository for good once the chat (and its restore points) were gone
let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'delrefs-proj-')))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'delrefs-home-'))
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})
const script = { turns: [[{ toolCalls: [{ name: 'Write', input: { file_path: 'a.txt', content: 'secret draft\n' } }] }, { text: 'one' }]] }
async function turn(c: AgentClient, id: string, text: string) {
  const d = new Promise<WireEvent>((resolve) => {
    const sub = c.subscribe(id, (e) => {
      if (e.type === 'done') {
        sub.close()
        resolve(e)
      }
    })
  })
  await c.send(id, text)
  await d
}

describe('deleting a chat over the API', () => {
  it('drops its refs/agent/rewind/<chat>/ refs and nothing else', async () => {
    const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' } }).trim()
    git('init', '-q', '-b', 'main')
    fs.writeFileSync(path.join(dir, 'README.md'), 'hi\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ rewind: { gitRefs: true } }))
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    await turn(c, id, 'first')
    const index = (await c.timeline(id)).messages[0]!.index
    const r = await c.rewind(id, { index, code: true, conversation: false })
    expect(r.gitRef).toBe(`refs/agent/rewind/${id}/1`)
    git('update-ref', 'refs/agent/rewind/someone-else/1', 'HEAD')
    const head = git('rev-parse', 'HEAD')
    await c.deleteSession(id)
    expect(git('for-each-ref', '--format=%(refname)').split('\n').sort()).toEqual(['refs/agent/rewind/someone-else/1', 'refs/heads/main'])
    expect(git('rev-parse', 'HEAD')).toBe(head)
  })
})
