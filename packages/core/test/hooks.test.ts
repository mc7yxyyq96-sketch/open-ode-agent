import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { createSession, hookEnv, MemorySessionStore, loadSettings, matches, ScriptedMockModel, type AgentEvent, type HooksConfig, type MockScript } from '../src'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hooks-'))
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'keep me\n')
})

/** write a node hook script into the workspace and return the command that runs it */
function script(name: string, body: string): string {
  fs.writeFileSync(path.join(dir, name), `const input = JSON.parse(require('fs').readFileSync(0, 'utf8'));\n${body}\n`)
  return `node ${name}`
}

async function run(s: ReturnType<typeof createSession>, text: string): Promise<AgentEvent[]> {
  const out: AgentEvent[] = []
  for await (const e of s.send(text)) {
    out.push(e)
    if (e.type === 'permission.request') s.respond(e.requestId, 'approve')
  }
  return out
}

const userTexts = (prompt: any[]) =>
  prompt.filter((m) => m.role === 'user').map((m) => m.content.map((p: any) => (p.type === 'text' ? p.text : '')).join(''))

describe('hooks: settings and matching', () => {
  it('merges hooks from every settings file and honours disableAllHooks', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hooks-home-'))
    fs.mkdirSync(path.join(home, '.ode'))
    fs.mkdirSync(path.join(dir, '.ode'))
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo user' }] }] } }))
    fs.writeFileSync(
      path.join(dir, '.ode', 'settings.json'),
      JSON.stringify({
        hooks: {
          Stop: [{ hooks: [{ command: 'echo project' }] }],
          PreToolUse: [{ matcher: 'Bash', hooks: [{ command: './check.sh', timeout: 5 }, { command: '' }, { type: 'prompt', command: 'x' }] }],
          Bogus: [{ hooks: [{ command: 'nope' }] }],
        },
      }),
    )
    const s = loadSettings(dir, home)
    expect(s.hooks?.Stop?.map((m) => m.hooks[0].command)).toEqual(['echo user', 'echo project'])
    expect(s.hooks?.PreToolUse).toEqual([{ matcher: 'Bash', hooks: [{ command: './check.sh', timeout: 5 }] }])
    expect((s.hooks as any).Bogus).toBeUndefined()
    fs.writeFileSync(path.join(dir, '.ode', 'settings.local.json'), JSON.stringify({ disableAllHooks: true }))
    expect(loadSettings(dir, home).hooks).toEqual({})
  })

  it('matchers are anchored regexes; empty and * match everything', () => {
    expect(matches(undefined, 'Bash')).toBe(true)
    expect(matches('*', 'Edit')).toBe(true)
    expect(matches('Edit|Write', 'Write')).toBe(true)
    expect(matches('Edit', 'MultiEdit')).toBe(false)
    expect(matches('mcp__inv__.*', 'mcp__inv__list')).toBe(true)
    expect(matches('(', '(')).toBe(true) // bad regex falls back to an exact match
  })

  it('hook commands never see provider API keys', () => {
    const env = hookEnv('/w', { PATH: '/bin', DEEPSEEK_API_KEY: 'x', OPENAI_API_KEY: 'y', ANTHROPIC_AUTH_TOKEN: 'z', HOME: '/h' })
    expect(env).toEqual({ PATH: '/bin', HOME: '/h', ODE_PROJECT_DIR: '/w', CLAUDE_PROJECT_DIR: '/w' })
  })
})

describe('hooks in the agent loop', () => {
  it('a PreToolUse hook blocks rm: the command never runs and the model sees the reason', async () => {
    const guard = script('guard.js', `if (/\\brm\\b/.test(input.tool_input.command)) { console.error('rm is not allowed here; move files to trash/ instead'); process.exit(2) }`)
    const hooks: HooksConfig = { PreToolUse: [{ matcher: 'Bash', hooks: [{ command: guard }] }] }
    const script1: MockScript = [
      { text: 'Reading first.', toolCalls: [{ name: 'Read', input: { file_path: 'notes.txt' } }] },
      { text: 'Deleting.', toolCalls: [{ name: 'Bash', input: { command: 'rm notes.txt' } }] },
      { text: 'Okay, I will not delete it.' },
    ]
    const model = new ScriptedMockModel(script1)
    const log = path.join(dir, 'logs', 'hooks.jsonl')
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto', hooks, hookLog: log })
    const events = await run(s, 'clean up')
    expect(fs.existsSync(path.join(dir, 'notes.txt'))).toBe(true)
    const hookRuns = events.filter((e) => e.type === 'hook.result') as any[]
    // the matcher only selects Bash: Read ran without the hook
    expect(hookRuns).toHaveLength(1)
    expect(hookRuns[0]).toMatchObject({ event: 'PreToolUse', toolName: 'Bash', matcher: 'Bash', outcome: 'blocked', exitCode: 2, effect: 'blocked_tool' })
    expect(hookRuns[0].message).toMatch(/rm is not allowed/)
    expect(events.find((e) => e.type === 'permission.result')).toMatchObject({ decision: 'deny_hook', message: expect.stringMatching(/rm is not allowed/) })
    const result = events.filter((e) => e.type === 'tool.result').at(-1) as any
    expect(result).toMatchObject({ name: 'Bash', isError: true })
    expect(result.output).toMatch(/^Blocked by a PreToolUse hook: rm is not allowed/)
    expect(JSON.stringify(model.calls[2].prompt)).toMatch(/Blocked by a PreToolUse hook/)
    const lines = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ event: 'PreToolUse', command: guard, outcome: 'blocked', sessionId: s.id, stderr: expect.stringMatching(/rm is not allowed/) })
  })

  it('a PostToolUse hook runs a formatter on the written file, in the workspace folder', async () => {
    const fmt = script(
      'fmt.js',
      `const fs = require('fs'); const f = input.tool_input.file_path; fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/\\t/g, '  ').replace(/[ ]+$/gm, ''));
       fs.writeFileSync('hook-cwd.txt', process.cwd() + '|' + input.hook_event_name + '|' + input.tool_name + '|' + (input.tool_response.output.length > 0));`,
    )
    const hooks: HooksConfig = { PostToolUse: [{ matcher: 'Write|Edit', hooks: [{ command: fmt }] }] }
    const model = new ScriptedMockModel([
      { text: 'Writing.', toolCalls: [{ name: 'Write', input: { file_path: path.join(dir, 'src.ts'), content: 'function f() {\n\treturn 1   \n}\n' } }] },
      { text: 'Done.' },
    ])
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'acceptEdits', hooks })
    const events = await run(s, 'write src.ts')
    expect(fs.readFileSync(path.join(dir, 'src.ts'), 'utf8')).toBe('function f() {\n  return 1\n}\n')
    expect(fs.readFileSync(path.join(dir, 'hook-cwd.txt'), 'utf8')).toBe(`${fs.realpathSync(dir)}|PostToolUse|Write|true`)
    expect(events.filter((e) => e.type === 'hook.result')).toMatchObject([{ event: 'PostToolUse', outcome: 'ok', exitCode: 0 }])
    // the checkpoint "after" state includes the formatter's change, so a rewind sees no outside edit
    const plan = s.rewindPreview(0)
    expect(plan.files.map((f: any) => [path.basename(f.path), f.action, f.changedOutside || undefined])).toEqual([['src.ts', 'delete', undefined]])
  })

  it('PostToolUse exit 2 appends feedback to the result; failing tools skip the hook', async () => {
    const lint = script('lint.js', `console.error('lint: 1 problem (no-var)'); process.exit(2)`)
    const model = new ScriptedMockModel([
      { text: 'Writing.', toolCalls: [{ name: 'Write', input: { file_path: path.join(dir, 'a.js'), content: 'var x = 1\n' } }] },
      { text: 'Bad read.', toolCalls: [{ name: 'Read', input: { file_path: 'missing.txt' } }] },
      { text: 'Done.' },
    ])
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto', hooks: { PostToolUse: [{ hooks: [{ command: lint }] }] } })
    const events = await run(s, 'go')
    const results = events.filter((e) => e.type === 'tool.result') as any[]
    expect(results[0].isError).toBe(false)
    expect(results[0].output).toMatch(/\[PostToolUse hook feedback\]\nlint: 1 problem \(no-var\)/)
    expect(results[1].isError).toBe(true)
    expect(events.filter((e) => e.type === 'hook.result')).toMatchObject([{ toolName: 'Write', outcome: 'blocked', effect: 'feedback' }])
  })

  it('UserPromptSubmit can block a prompt (not stored, model not called) or add context', async () => {
    const check = script(
      'prompt.js',
      `if (/password/i.test(input.prompt)) { console.error('Prompts must not contain passwords.'); process.exit(2) } console.log('Current sprint: S42')`,
    )
    const model = new ScriptedMockModel()
    const s = createSession({ model, cwd: dir, skillDirs: [], hooks: { UserPromptSubmit: [{ hooks: [{ command: check }] }] } })
    const blocked = await run(s, 'my password is hunter2')
    expect(blocked.at(-1)).toEqual({ type: 'done', reason: 'blocked' })
    expect(blocked.find((e) => e.type === 'hook.result')).toMatchObject({ outcome: 'blocked', effect: 'blocked_prompt', message: 'Prompts must not contain passwords.' })
    expect(model.calls).toHaveLength(0)
    expect(s.messages()).toHaveLength(0)
    const ok = await run(s, 'what are we working on?')
    expect(ok.at(-1)).toEqual({ type: 'done', reason: 'stop' })
    expect(ok.find((e) => e.type === 'hook.result')).toMatchObject({ outcome: 'ok', effect: 'context' })
    const sent = userTexts(model.calls[0].prompt as any[])
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatch(/^<system-reminder>UserPromptSubmit hook output:\nCurrent sprint: S42<\/system-reminder>\n\nwhat are we working on\?$/)
  })

  it('SessionStart runs once before the first turn and reports startup vs resume', async () => {
    const start = script('start.js', `console.log('source=' + input.source)`)
    const hooks: HooksConfig = { SessionStart: [{ hooks: [{ command: start }] }] }
    const model = new ScriptedMockModel()
    const store = new MemorySessionStore()
    const s = createSession({ model, cwd: dir, skillDirs: [], hooks, store })
    await run(s, 'one')
    await run(s, 'two')
    const users = userTexts(model.calls[1].prompt as any[])
    expect(users[0]).toMatch(/SessionStart hook output:\nsource=startup/)
    expect(users[1]).toBe('two') // only the first message carries it
    // a new session object over the same stored session is a resume
    const resumed = createSession({ model, cwd: dir, skillDirs: [], hooks, store, sessionId: s.id })
    const events = await run(resumed, 'three')
    expect(events.find((e) => e.type === 'hook.result')).toMatchObject({ event: 'SessionStart', outcome: 'ok' })
    expect(userTexts(model.calls[2].prompt as any[])[2]).toMatch(/source=resume/)
  })

  it('a Stop hook keeps the turn going until it is satisfied (stop_hook_active on the retry)', async () => {
    const stop = script('stop.js', `if (!input.stop_hook_active) { console.error('Run the tests before finishing.'); process.exit(2) }`)
    const script1: MockScript = { turns: [[{ text: 'All done.' }], [{ text: 'Tests pass. Now done.' }]] }
    const model = new ScriptedMockModel(script1)
    const s = createSession({ model, cwd: dir, skillDirs: [], hooks: { Stop: [{ hooks: [{ command: stop }] }] } })
    const events = await run(s, 'fix it')
    expect(model.calls).toHaveLength(2)
    expect(JSON.stringify(model.calls[1].prompt)).toMatch(/A Stop hook asked you to keep working before you finish:\\nRun the tests before finishing\./)
    expect(events.filter((e) => e.type === 'hook.result')).toMatchObject([
      { event: 'Stop', outcome: 'blocked', effect: 'continued' },
      { event: 'Stop', outcome: 'ok' },
    ])
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
  })

  it('a Stop hook that never lets go is capped at 3 continuations', async () => {
    const model = new ScriptedMockModel()
    const s = createSession({ model, cwd: dir, skillDirs: [], hooks: { Stop: [{ hooks: [{ command: 'echo "keep going" >&2; exit 2' }] }] } })
    const events = await run(s, 'hi')
    expect(model.calls).toHaveLength(4)
    const runs = events.filter((e) => e.type === 'hook.result') as any[]
    expect(runs.map((r) => r.effect)).toEqual(['continued', 'continued', 'continued', undefined])
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' })
  })

  it('JSON output: permissionDecision allow skips the prompt (not safety checks); a timeout or crash does not block', async () => {
    const approve = script(
      'approve.js',
      `console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'echo is safe' } }))`,
    )
    const model = new ScriptedMockModel([
      { text: 'Echo.', toolCalls: [{ name: 'Bash', input: { command: 'echo hi' } }] },
      { text: 'Sudo.', toolCalls: [{ name: 'Bash', input: { command: 'sudo true' } }] },
      { text: 'Done.' },
    ])
    const hooks: HooksConfig = {
      PreToolUse: [
        { matcher: 'Bash', hooks: [{ command: approve }] },
        { matcher: 'Bash', hooks: [{ command: 'sleep 5', timeout: 0.3 }, { command: 'exit 7' }] },
      ],
    }
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'default', hooks })
    const events: AgentEvent[] = []
    for await (const e of s.send('go')) {
      events.push(e)
      if (e.type === 'permission.request') s.respond(e.requestId, 'deny')
    }
    const asks = events.filter((e) => e.type === 'permission.request') as any[]
    expect(asks.map((a) => a.input.command)).toEqual(['sudo true'])
    const first = (events.filter((e) => e.type === 'hook.result') as any[]).slice(0, 3)
    expect(first.map((r) => r.outcome)).toEqual(['ok', 'timeout', 'error'])
    expect(first[0].message).toBe('permission: allow (echo is safe)')
    expect(first[2].message).toBe('exit code 7')
    expect((events.find((e) => e.type === 'tool.result') as any).output).toMatch(/hi/)
  })
})
