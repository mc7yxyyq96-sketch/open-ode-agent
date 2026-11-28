import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient } from '../src'

const servers: RunningServer[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

describe('hooks over the API', () => {
  it('lists configured hooks with runs from the log, and toggles them off for the workspace', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-api-home-'))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-api-proj-'))
    fs.mkdirSync(path.join(dir, '.ode'))
    fs.writeFileSync(path.join(dir, '.ode/settings.json'), JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo checked' }] }] } }))
    const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: { turns: [[{ text: 'one' }], [{ text: 'two' }]] } } as any, heartbeatMs: 50 })
    servers.push(s)
    const c = new AgentClient(s.url, s.token)

    let h = await c.hooks(dir)
    expect(h.hooks).toMatchObject([{ event: 'UserPromptSubmit', command: 'echo checked', scope: 'project' }])
    expect(h.hooks[0].stats).toBeUndefined()
    expect(h.runs).toEqual([])
    expect(h.logFile).toBe(path.join(home, '.ode/logs/hooks.jsonl'))

    const id = (await c.createSession({ cwd: dir, provider: 'mock' })).meta.id
    const turn = (text: string) =>
      new Promise<void>((resolve) => {
        const sub = c.subscribe(id, (e: WireEvent) => {
          if (e.type === 'done') {
            sub.close()
            resolve()
          }
        })
        void c.send(id, text)
      })
    await turn('hello')
    h = await c.hooks(dir)
    expect(h.runs).toMatchObject([{ event: 'UserPromptSubmit', command: 'echo checked', outcome: 'ok', sessionId: id, cwd: dir }])
    expect(h.hooks[0].stats).toMatchObject({ runs: 1, failures: 0 })

    h = await c.setHooksDisabled(dir, true)
    expect(h).toMatchObject({ disabled: true, disabledBy: [path.join(dir, '.ode/settings.local.json')] })
    await turn('again') // the idle session rebuilds without hooks
    expect((await c.hooks(dir)).runs).toHaveLength(1)
    expect((await c.setHooksDisabled(dir, false)).disabled).toBe(false)

    await expect(c.hooks('relative')).rejects.toThrow(/absolute/)
    await expect(c.setHooksDisabled(path.join(dir, 'nope'), true)).rejects.toThrow(/not a directory/)
  })
})
