import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyStepRewind, createSession, isSecretVar, listRestorePoints, parseShellStatements, rewindableSteps, ScriptedMockModel, shellSecrets, SqliteSessionStore, undoRewind, unregisterSecret, type MockScript, type SessionStore, MemorySessionStore } from '../src'

// INV-2d 「时光倒流」 slice 4: the agent shell's folder / variables, recorded per command and put back by rewinds
let dir: string
const SECRET = 'tok_9f8e7d6c5b4a3210zyxw'
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-shell-')))
  fs.mkdirSync(path.join(dir, 'sub'))
  unregisterSecret()
})
const bash = (command: string) => ({ toolCalls: [{ name: 'Bash', input: { command } }] })
const lastTool = (s: { messages(): any[] }) => {
  const t = s.messages().filter((m) => m.role === 'tool').at(-1)
  return JSON.stringify(t.content)
}

describe('INV-2d state-only commands', () => {
  it('reads cd / export / unset chains and nothing else', () => {
    expect(parseShellStatements('cd sub')).toEqual([{ cd: 'sub' }])
    expect(parseShellStatements("cd 'my dir' && export A=1 B=\"two words\"; unset C")).toEqual([{ cd: 'my dir' }, { export: ['A', '1'] }, { export: ['B', 'two words'] }, { unset: 'C' }])
    for (const c of ['cd sub && npm test', 'export A=$HOME', 'cd ~', 'cd -', 'cd', 'A=1', 'export A', 'cd a | cat', 'cd a || cd b', 'echo hi', 'export A=`x`', 'cd "$X"']) expect(parseShellStatements(c), c).toBeUndefined()
  })
  it('knows secret-looking variables by name or value', () => {
    expect(isSecretVar('API_TOKEN', 'short')).toBe(true)
    expect(isSecretVar('OPENAI_API_KEY', 'x')).toBe(true)
    expect(isSecretVar('FOO', 'sk-proj-abcdefghijklmnopqrstuvwxyz012345')).toBe(true)
    expect(isSecretVar('NODE_ENV', 'test')).toBe(false)
    expect(isSecretVar('PORT', '3000')).toBe(false)
  })
})

const script: MockScript = {
  turns: [
    [bash(`cd sub && export NODE_ENV=test && export API_TOKEN=${SECRET}`), bash('pwd; echo "env=$NODE_ENV"; echo "tok=${API_TOKEN:+set}"'), bash('cd ../..'), { text: 'set up' }],
    [bash('cd .. && export NODE_ENV=prod'), { toolCalls: [{ name: 'Write', input: { file_path: 'out.txt', content: 'x\n' } }] }, { text: 'changed' }],
  ],
}
async function run(store: SessionStore = new MemorySessionStore()) {
  const s = createSession({ model: new ScriptedMockModel(script), cwd: dir, skillDirs: [], mode: 'auto', store })
  for await (const _ of s.send('set up the shell')) void _
  const afterFirst = structuredClone(s.messages())
  for await (const _ of s.send('change it')) void _
  return { s, store, cps: store.checkpoints!, users: s.messages().flatMap((m, i) => (m.role === 'user' ? [i] : [])), afterFirst }
}

describe('INV-2d agent shell in a chat', () => {
  it('keeps the folder and variables between commands; secrets only as a hash, hidden from output', async () => {
    const { s, store, afterFirst } = await run()
    const tools = afterFirst.filter((m: any) => m.role === 'tool').map((m: any) => JSON.stringify(m.content))
    expect(tools[0]).toContain('Working directory: sub')
    expect(tools[0]).toContain('Set NODE_ENV=test')
    expect(tools[0]).toContain('Set API_TOKEN (secret-looking')
    expect(tools[1]).toContain(path.join(dir, 'sub'))
    expect(tools[1]).toContain('env=test')
    expect(tools[1]).toContain('tok=set')
    expect(tools[2]).toContain('outside this chat')
    expect(tools.join('')).not.toContain(SECRET)
    const meta = store.get(s.id)!.meta.shell!
    expect(meta.cwd).toBe('')
    expect(meta.env.NODE_ENV).toMatchObject({ value: 'prod' })
    expect(meta.env.API_TOKEN).toMatchObject({ secret: true })
    expect(meta.env.API_TOKEN!.value).toBeUndefined()
    // the chat keeps the command the model wrote; the shell state and the checkpoints never hold the value
    expect(JSON.stringify(store.get(s.id)!.meta)).not.toContain(SECRET)
    expect(JSON.stringify(store.checkpoints!.list(s.id))).not.toContain(SECRET)
    expect(JSON.stringify(store.checkpoints!.list(s.id))).toContain('export API_TOKEN=[REDACTED]')
  })

  it('a code rewind puts the folder and variables back; the plan says what changes; undo / redo too', async () => {
    const { s, store, cps, users } = await run()
    const plan = s.rewindPreview(users[1])
    expect(plan.shell).toEqual({ cwd: { from: '', to: 'sub' }, env: [{ name: 'NODE_ENV', from: 'prod', to: 'test' }] })
    // the state-only command is not listed as something a rewind cannot undo
    expect(plan.irreversible.map((a) => a.summary)).toEqual([])
    const r = s.rewind(users[1], { code: true, conversation: false })
    expect(r.shell).toEqual(plan.shell)
    expect(store.get(s.id)!.meta.shell).toMatchObject({ cwd: 'sub', env: { NODE_ENV: { value: 'test' } } })
    expect(store.get(s.id)!.meta.rewindNote).toMatch(/agent shell was rewound too: its working directory is sub again/)
    expect(listRestorePoints(cps, s.id)[0]).toMatchObject({ shell: true })
    const u = undoRewind({ store, checkpoints: cps, sessionId: s.id })
    expect(u.shell).toEqual({ cwd: { from: 'sub', to: '' }, env: [{ name: 'NODE_ENV', from: 'test', to: 'prod' }] })
    expect(store.get(s.id)!.meta.shell).toMatchObject({ cwd: '', env: { NODE_ENV: { value: 'prod' } } })
    undoRewind({ store, checkpoints: cps, sessionId: s.id, id: u.redo })
    expect(store.get(s.id)!.meta.shell!.cwd).toBe('sub')
  })

  it('back to before the first message: variables go; a secret comes back by undo only while its value is in memory', async () => {
    const { s, store, cps } = await run()
    const r = s.rewind(0, { code: true, conversation: false })
    expect(r.shell).toEqual({ env: [{ name: 'API_TOKEN', secret: true }, { name: 'NODE_ENV', from: 'prod' }] })
    expect(store.get(s.id)!.meta.shell).toEqual({ cwd: '', env: {} })
    // same process: the secret's value is still known
    const u = undoRewind({ store, checkpoints: cps, sessionId: s.id })
    expect(u.shell!.env.find((e) => e.name === 'API_TOKEN')).toEqual({ name: 'API_TOKEN', secret: true })
    expect(store.get(s.id)!.meta.shell!.env.API_TOKEN).toMatchObject({ secret: true })
    // a new process (memory gone): the variable cannot come back and is reported lost
    s.rewind(0, { code: true, conversation: false })
    shellSecrets(s.id).clear()
    const u2 = undoRewind({ store, checkpoints: cps, sessionId: s.id })
    expect(u2.shell!.env).toEqual([{ name: 'NODE_ENV', to: 'prod' }, { name: 'API_TOKEN', secret: true, lost: true }])
    expect(store.get(s.id)!.meta.rewindNote).toMatch(/secret variables could not be put back \(set them again if needed\): API_TOKEN/)
    expect(store.get(s.id)!.meta.shell!.env.API_TOKEN).toBeUndefined()
    expect(store.get(s.id)!.meta.rewindNote).not.toContain(SECRET)
  })

  it('a step rewind takes the shell back to just before that step', async () => {
    const steps: MockScript = {
      turns: [[bash('cd sub'), { toolCalls: [{ name: 'Write', input: { file_path: 'a.txt', content: 'a\n' } }] }, bash('export STAGE=two'), { toolCalls: [{ name: 'Write', input: { file_path: 'b.txt', content: 'b\n' } }] }, { text: 'ok' }]],
    }
    const store = new MemorySessionStore()
    const s = createSession({ model: new ScriptedMockModel(steps), cwd: dir, skillDirs: [], mode: 'auto', store })
    for await (const _ of s.send('go')) void _
    // relative paths follow the project folder, not the agent shell's
    expect(fs.existsSync(path.join(dir, 'a.txt'))).toBe(true)
    const [a, b] = rewindableSteps(store.checkpoints!, s.id)
    const rb = applyStepRewind({ store, checkpoints: store.checkpoints!, sessionId: s.id, step: b!.toolCallId })
    expect(rb.shell).toBeUndefined()
    const ra = applyStepRewind({ store, checkpoints: store.checkpoints!, sessionId: s.id, step: a!.toolCallId })
    expect(ra.shell).toEqual({ env: [{ name: 'STAGE', from: 'two' }] })
    expect(store.get(s.id)!.meta.shell).toEqual({ cwd: 'sub', env: {} })
    void lastTool
  })

  it('SQLite: the shell state survives a new process without the secret value', async () => {
    const file = path.join(dir, 'sessions.db')
    const { s, store } = await run(new SqliteSessionStore(file))
    ;(store as SqliteSessionStore).close()
    const again = new SqliteSessionStore(file)
    expect(again.get(s.id)!.meta.shell!.env.NODE_ENV).toMatchObject({ value: 'prod' })
    expect(JSON.stringify(again.get(s.id)!.meta) + JSON.stringify(again.checkpoints!.list(s.id))).not.toContain(SECRET)
    again.close()
  })
})
