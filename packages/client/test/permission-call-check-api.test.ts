// BL-217: the Permissions test box checks file / web / MCP tool calls too, not just shell commands
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient } from '../src'

let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcc-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'pcc-home-'))
  fs.mkdirSync(path.join(dir, '.ode'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, '.ode', 'settings.json'),
    JSON.stringify({ permissions: { allow: ['Edit(src/**)', 'WebFetch(domain:example.com)', 'mcp__github'], deny: ['Read(.env*)', 'mcp__github__delete_repo'], ask: ['Bash(npm publish*)'] } }),
  )
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
})

async function boot() {
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [[{ text: 'ok' }]] } as any }, heartbeatMs: 50 })
  servers.push(s)
  const c = new AgentClient(s.url, s.token)
  const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
  return { c, id }
}

describe('tool-call checks over the API', () => {
  it('reads Tool(target), addresses and mcp__ names; shell commands still split', async () => {
    const { c, id } = await boot()
    const w = await c.permissionCheck(id, { command: 'Write(src/app.ts)' })
    expect(w.explanation.result.decision).toBe('allow')
    expect(w.explanation.commands).toEqual([])
    expect(w.explanation.call).toMatchObject({ tool: 'Write', kind: 'edit', relPath: 'src/app.ts', rule: { list: 'allow', raw: 'Edit(src/**)' }, ruleNames: ['Write', 'Edit'] })

    const env = await c.permissionCheck(id, { command: 'Read(.env.local)' })
    expect(env.explanation.result.decision).toBe('deny')
    expect(env.explanation.call?.rule?.raw).toBe('Read(.env*)')

    const web = await c.permissionCheck(id, { command: 'https://docs.example.com/guide' })
    expect(web.explanation.call).toMatchObject({ tool: 'WebFetch', host: 'docs.example.com', rule: { list: 'allow' } })
    const other = await c.permissionCheck(id, { command: 'WebFetch(https://news.ycombinator.com)' })
    expect(other.explanation.result.decision).toBe('ask')
    expect(other.explanation.call?.suggest).toBe('WebFetch(domain:news.ycombinator.com)')

    expect((await c.permissionCheck(id, { command: 'mcp__github__get_issue' })).explanation.result.decision).toBe('allow')
    expect((await c.permissionCheck(id, { command: 'mcp__github__delete_repo' })).explanation.result.decision).toBe('deny')

    // explicit tool + target
    const t = await c.permissionCheck(id, { tool: 'Edit', command: 'docs/a.md', mode: 'acceptEdits' })
    expect(t.explanation.result.decision).toBe('allow')
    expect(t.explanation.call?.suggest).toBe('Edit(docs/a.md)')

    // Bash(...) unwraps; plain commands are unchanged
    const b = await c.permissionCheck(id, { command: 'Bash(npm publish --tag beta)', shell: 'bash' })
    expect(b.explanation.call).toBeUndefined()
    expect(b.explanation.commands[0]?.rule?.raw).toBe('Bash(npm publish*)')
    expect((await c.permissionCheck(id, { command: 'git status', shell: 'bash' })).explanation.call).toBeUndefined()

    // nothing was written or read
    expect(fs.readdirSync(dir)).toEqual(['.ode'])
  })

  it('says what is missing', async () => {
    const { c, id } = await boot()
    await expect(c.permissionCheck(id, { command: 'Read()' })).rejects.toThrow(/needs a file path/)
    await expect(c.permissionCheck(id, { command: 'WebFetch(not a site)' })).rejects.toThrow(/needs a web address/)
    await expect(c.permissionCheck(id, { tool: 'rm -rf', command: 'x' })).rejects.toThrow(/tool must be/)
  })
})
