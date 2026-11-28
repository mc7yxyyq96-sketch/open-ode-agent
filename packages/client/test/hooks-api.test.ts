import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer, type WireEvent } from '@ode/server'
import { AgentClient, applyEvent, describeHook, emptyState, historyToItems, type ChatState } from '../src'

let dir: string
let home: string
const servers: RunningServer[] = []
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-proj-'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-home-'))
  fs.mkdirSync(path.join(dir, '.ode'))
  // guard: block any Bash command containing "rm "; prompt guard: block prompts mentioning "password"
  fs.writeFileSync(
    path.join(dir, 'guard.sh'),
    `#!/bin/sh\ninput=$(cat)\ncase "$input" in *'rm '*) echo "no deleting files here" >&2; exit 2;; esac\nexit 0\n`,
  )
  fs.writeFileSync(path.join(dir, 'prompt.sh'), `#!/bin/sh\ninput=$(cat)\ncase "$input" in *password*) echo "prompt mentions a password" >&2; exit 2;; esac\necho "Project rule: answer briefly."\n`)
  fs.writeFileSync(
    path.join(dir, '.ode', 'settings.json'),
    JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'sh guard.sh' }] }],
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'sh prompt.sh' }] }],
      },
    }),
  )
})
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

const script = {
  turns: [
    [{ toolCalls: [{ name: 'Bash', input: { command: 'rm -rf build' } }, { name: 'Bash', input: { command: 'echo ok' } }] }, { text: 'done' }],
    [{ text: 'never reached' }],
  ],
}

async function boot() {
  const s = await startServer({ home, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: script as any }, heartbeatMs: 50 })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}
function until(c: AgentClient, id: string, type: string, events: WireEvent[] = []) {
  return new Promise<WireEvent[]>((resolve) => {
    const sub = c.subscribe(id, (e) => {
      events.push(e)
      if (e.type === type) {
        sub.close()
        resolve(events)
      }
    })
  })
}

describe('hooks over the API', () => {
  it('streams hook results, blocks tools and prompts, and survives a reload', async () => {
    const c = await boot()
    const id = (await c.createSession({ cwd: dir, provider: 'mock', mode: 'auto' })).meta.id
    const all: WireEvent[] = []
    let d = until(c, id, 'done', all)
    await c.send(id, 'clean up')
    await d
    const hooks = all.filter((e) => e.type === 'hook.result') as any[]
    expect(hooks.map((h) => [h.event, h.outcome, h.effect])).toEqual([
      ['UserPromptSubmit', 'ok', 'context'],
      ['PreToolUse', 'blocked', 'blocked_tool'],
      ['PreToolUse', 'ok', undefined],
    ])
    let st: ChatState = emptyState()
    for (const e of all) st = applyEvent(st, e)
    const tools = st.items.filter((i) => i.kind === 'tool') as any[]
    expect(tools[0]).toMatchObject({ status: 'denied', permission: { decision: 'deny_hook', message: 'no deleting files here' } })
    expect(tools[0].hooks).toHaveLength(1)
    expect(describeHook(tools[0].hooks[0])).toEqual({ title: 'PreToolUse hook blocked Bash', tone: 'warn' })
    expect(tools[1]).toMatchObject({ status: 'done', output: 'ok' })
    // the context hook shows as a quiet row; its text reached the model hidden from the transcript
    const hookRows = st.items.filter((i) => i.kind === 'hook') as any[]
    expect(hookRows.map((h) => describeHook(h).title)).toEqual(['UserPromptSubmit hook added context'])

    // blocked prompt: not stored, bubble marked, no rewind index
    const before = (await c.getSession(id)).messages.length
    const b: WireEvent[] = []
    d = until(c, id, 'done', b)
    await c.send(id, 'my password is hunter2')
    const done = (await d).at(-1) as any
    expect(done.reason).toBe('blocked')
    for (const e of b) st = applyEvent(st, e)
    const lastUser = st.items.filter((i) => i.kind === 'user').at(-1) as any
    expect(lastUser).toMatchObject({ text: 'my password is hunter2', blocked: 'prompt mentions a password' })
    expect(lastUser.index).toBeUndefined()
    const det = await c.getSession(id)
    expect(det.messages.length).toBe(before)

    // reload from history: blocked tool is still shown as blocked; the hidden context never shows
    const items = historyToItems(det.messages as any).items as any[]
    expect(items.find((i) => i.kind === 'tool')).toMatchObject({ status: 'denied', permission: { decision: 'deny_hook', message: 'no deleting files here' } })
    expect(items.filter((i) => i.kind === 'user').map((i) => i.text)).toEqual(['clean up'])

    // runs are logged under the agent home, not the project
    const log = fs.readFileSync(path.join(home, '.ode', 'logs', 'hooks.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(log.map((r) => r.event)).toEqual(['UserPromptSubmit', 'PreToolUse', 'PreToolUse', 'UserPromptSubmit'])
  })
})
