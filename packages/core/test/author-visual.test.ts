import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createSession, MemorySessionStore, ScriptedMockModel, type AgentEvent, type MockStep, type SessionOptions,
  type SplitTaskState, type VisualSpec, type VisualReport,
} from '../src'
import { runGit } from '../src/git'
import { BUILTIN_ROLES } from '../src/agents/roles'
import { loadLiveProject } from '../src/tools/live-project'

const native = it.runIf(!!process.env.OPENODE_CHROMIUM_PATH)
const call = (name: string, input: Record<string, unknown>): MockStep => ({ toolCalls: [{ name, input }] })
const jobs = [
  { description: '修改样式', prompt: 'Update ticket layout.' },
  { description: '补充测试', prompt: 'Add a fare test.' },
]
const visual = { entry: 'index.html', clicks: ['#futureButton'], expect: { selector: '#total', text: 'UNREQUESTED' } }
const plan = call('PlanDevelopment', { tasks: jobs, reserve: [] })
const finish = call('ReviewDevelopment', { decision: 'Both assignments complete.', tasks: [] })
let home: string, cwd: string
const git = (...args: string[]) => runGit(cwd, args).then(r => r.trim())
const initial = 'button { width: 160px; height: 72px; }\n'
const finishTask = { text: 'Updated layout.\nTests: not-run' }
const edit = (from: string, to: string) => call('Edit', { file_path: 'style.css', old_string: from, new_string: to })
const faulty = [call('Read', { file_path: 'style.css' }), edit('160px', '850px'), finishTask]
const fix = edit('850px', '200px')
const writeTest = call('Write', { file_path: 'price.test.js', content: 'console.log(42)\n' })

beforeEach(async () => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-author-')))
  cwd = path.join(home, 'shop')
  fs.mkdirSync(cwd)
  await git('init', '-q', '-b', 'main')
  await git('config', 'user.name', 'Test')
  await git('config', 'user.email', 'test@example.invalid')
  fs.writeFileSync(path.join(cwd, 'index.html'), '<!doctype html><link rel="stylesheet" href="style.css"><button id="ticket">Book a return trip</button>')
  fs.writeFileSync(path.join(cwd, 'style.css'), initial)
  await git('add', '.')
  await git('commit', '-qm', 'tickets')
})
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }) })

async function run(steps: MockStep[], config: {
  spec?: VisualSpec | false
  options?: Partial<SessionOptions>
  refuse?: string
  second?: MockStep[]
  observe?(e: AgentEvent, stop: AbortController): void
} = {}) {
  const model = new ScriptedMockModel({
    turns: [[plan, { text: 'Review branches.' }]],
    byPrompt: [{ match: '"progress":', steps: [finish] }, { match: '"request":', steps: [plan] }],
    subagents: [
      { match: jobs[0]!.prompt, steps },
      { match: jobs[1]!.prompt, steps: config.second ?? [writeTest, { text: 'Added regression test.' }] },
    ],
  })
  const store = new MemorySessionStore()
  const session = createSession({ cwd, home, mode: 'auto', skillDirs: [], model, store, ...config.options })
  const events: AgentEvent[] = []
  const stop = new AbortController()
  for await (const event of session.send('Update the ticket page and add tests.', {
    team: 'develop', visual: config.spec === false ? undefined : config.spec ?? visual, signal: stop.signal,
  })) {
    events.push(event)
    config.observe?.(event, stop)
    if (event.type === 'permission.request') session.respond(event.requestId, config.refuse === event.name ? 'deny' : 'approve')
  }
  const tasks = new Map<string, SplitTaskState>()
  for (const e of events) if (e.type === 'split.task') tasks.set(e.task.id, e.task)
  const checks = events.filter(e => e.type === 'tool.result' && e.name === 'VisualCheck') as Extract<AgentEvent, { type: 'tool.result' }>[]
  return { tasks: [...tasks.values()], checks, events, model, store }
}

describe('host-bound visual checks in isolated developer turns', () => {
  it.runIf(process.env.OPENODE_CHROMIUM_PATH && process.env.OPENODE_FRAMEWORK_DEPS)(
    'builds Vite from both worktrees with parent dependencies and rechecks a repaired mobile layout', async () => {
      fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ devDependencies: { vite: '^8' } }))
      fs.writeFileSync(path.join(cwd, 'main.py'), 'from fastapi import FastAPI\napp=FastAPI()\n')
      fs.writeFileSync(path.join(cwd, '.gitignore'), 'node_modules\n')
      fs.symlinkSync(path.resolve(process.env.OPENODE_FRAMEWORK_DEPS!), path.join(cwd, 'node_modules'), 'junction')
      await git('add', '.')
      await git('commit', '-qm', 'Vite app')
      const spec: VisualSpec = { entry: 'index.html', stack: { framework: 'vite', frontend: 'package.json', backend: 'main.py', app: 'app' } }
      const { tasks, checks, events } = await run([...faulty, fix, finishTask], { spec })
      expect(checks, JSON.stringify(checks)).toHaveLength(3)
      expect(tasks[0]).toMatchObject({ visualRetest: true, visual: { passed: true, attempts: 2 } })
      expect(tasks[1]?.visual).toMatchObject({ passed: true, attempts: 1 })
      expect(events.filter(e => e.type === 'permission.request' && e.name === 'VisualCheck')).toHaveLength(3)
      expect(await git('show', tasks[0]!.headSha + ':style.css')).toContain('200px')
      expect(await git('show', tasks[1]!.headSha + ':style.css')).toContain('160px')
      expect(await git('status', '--porcelain')).toBe('')
    }, 120_000)

  native('reopens the same developer for a mobile regression and binds both independent receipts to their tips', async () => {
    const base = await loadLiveProject(cwd, 'index.html', () => true)
    const { tasks, checks, model, events } = await run([...faulty, fix, { text: 'Fixed the narrow layout.\nTests: not-run' }])
    expect(tasks).toHaveLength(2)
    const flagged = events.flatMap(e => e.type === 'split.task' && e.task.status === 'running' && e.task.visual ? [e.task] : [])
    expect(flagged).toHaveLength(1)
    expect(flagged[0]?.visual).toMatchObject({ passed: false })
    expect(flagged[0]?.visual?.digest).not.toBe(tasks[0]?.visual?.digest)
    expect(checks, JSON.stringify(checks)).toHaveLength(3)
    const [author, tester] = tasks
    expect(author).toMatchObject({ status: 'done', visualRetest: true, visual: { passed: true }, tests: 'not-run' })
    expect(tester?.visual).toMatchObject({ digest: base.digest, passed: true })
    expect(author?.visual?.digest).not.toBe(tester?.visual?.digest)
    expect(author?.visual?.screens.map(s => [s.width, s.steps])).toEqual([[1024, 0], [390, 0]])
    expect(tester?.visualRetest).toBeUndefined()
    expect(await git('show', author!.headSha + ':style.css')).toContain('200px')
    expect(await git('show', tester!.headSha + ':style.css')).toContain('160px')
    expect(await git('status', '--porcelain')).toBe('')
    expect(checks.some(c => c.output.includes('"code":"overflow"') && c.output.includes('Fix only'))).toBe(true)
    expect(model.calls.some(c => c.tools?.some(t => t.name === 'VisualCheck') && JSON.stringify(c.prompt).includes('overflow'))).toBe(true)
    expect(JSON.stringify(checks)).not.toMatch(/base64|UNREQUESTED|futureButton/)
    expect(events.filter(e => e.type === 'subagent.start')).toHaveLength(2)
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'stop' })
  })

  native('does not run a third check or accept a model claim while a defect persists', async () => {
    const { tasks, checks } = await run([...faulty, { text: 'I fixed it. Tests: passed' }, fix, finishTask])
    expect(checks).toHaveLength(3)
    expect(tasks[0]).toMatchObject({ visualRetest: true, visual: { passed: false } })
    expect(tasks[0]?.visual?.screens[1]?.issues.some(i => i.code === 'overflow')).toBe(true)
    expect(await git('show', tasks[0]!.headSha + ':style.css')).toContain('850px')
  })

  native('audits a nested project and does not send a tests-only writer to repair untouched page assets', async () => {
    const nested = path.join(cwd, 'ui')
    fs.mkdirSync(nested)
    fs.copyFileSync(path.join(cwd, 'index.html'), path.join(nested, 'index.html'))
    fs.writeFileSync(path.join(nested, 'style.css'), initial.replace('160px', '900px'))
    await git('add', 'ui')
    await git('commit', '-qm', 'nested project')
    const { tasks, checks, model } = await run([finishTask], { options: { cwd: nested } })
    expect(checks).toHaveLength(2)
    expect(tasks.map(t => t.visual?.passed)).toEqual([false, false])
    expect(tasks[1]?.visual?.screens[1]?.issues.some(i => i.code === 'overflow')).toBe(true)
    expect(tasks[1]?.visualRetest).toBeUndefined()
    const review = model.calls.find(c => c.tools?.some(t => t.name === 'ReviewDevelopment'))
    expect(JSON.stringify(review?.prompt)).toContain('overflow')
  })

  it('refuses caller-supplied tool targets and malformed visual checks before any branch starts', async () => {
    await expect(run([], { spec: { entry: '../index.html' } })).rejects.toThrow('Invalid visual')
    await expect(run([], { options: { toolAllow: name => name !== 'VisualCheck' } })).rejects.toThrow('unavailable')
    expect(await git('branch', '--list', 'agent/*')).toEqual('')
  })

  native('leaves a failing receipt when the role budget cannot fit a repair and a new report', async () => {
    const agents = BUILTIN_ROLES.map(role => role.name === 'build' ? { ...role, maxSteps: 4 } : role)
    const { checks, tasks } = await run([...faulty, fix, finishTask], { options: { agents } })
    expect(checks).toHaveLength(2)
    expect(tasks[0]).toMatchObject({ status: 'done', visual: { passed: false } })
    expect(tasks[0]?.visualRetest).toBeUndefined()
    expect(await git('show', tasks[0]!.headSha + ':style.css')).toContain('850px')
  })

  native('executes exploratory clicks without letting the model change the page or the mandatory final check', async () => {
    fs.writeFileSync(path.join(cwd, 'index.html'), `<!doctype html><button id="plus">Add</button>
      <button id="book">Book</button><div id="paid">Ready</div>
      <script>
        let count = 1
        document.querySelector('#plus').onclick = () => count++
        document.querySelector('#book').onclick = () => document.querySelector('#paid').textContent = '¥' + (120 * count)
      </script>`)
    await git('commit', '-qam', 'ticket interactions')
    const check = (text: string) => call('VisualCheck', { clicks: ['#plus', '#book'], expect: { selector: '#paid', text } })
    const { checks, tasks } = await run([
      call('VisualCheck', { entry: 'other.html' }),
      call('VisualCheck', { clicks: ['input[value=guess]'] }),
      call('VisualCheck', { clicks: Array(11).fill('#book') }),
      call('VisualCheck', { expect: { selector: '#paid', text: 'guess', script: 'return true' } }),
      check('¥240'), check('¥480'), call('VisualCheck', {}), finishTask,
    ])
    expect(checks.filter(c => c.isError)).toHaveLength(5)
    expect(checks.some(c => c.output.includes('inspections exhausted'))).toBe(true)
    const reports: VisualReport[] = checks.filter(c => !c.isError).map(c => JSON.parse(c.output.split('\n').at(-1)!))
    expect(reports).toHaveLength(4)
    expect(reports.filter(v => v.screens.every(s => s.steps === 2)).map(r => r.passed)).toEqual([true, false])
    const failed = reports.find(r => !r.passed)!
    expect(failed.screens.map(s => s.issues[0]?.code)).toEqual(['mismatch', 'mismatch'])
    expect(JSON.stringify(failed)).not.toMatch(/240元|¥240|¥480/)
    expect(tasks[0]?.visual?.passed).toBe(true)
    expect(tasks[0]?.visual?.screens.map(s => s.steps)).toEqual([0, 0])
    expect(tasks[0]?.visualRetest).toBeUndefined()
  })

  native('prevents the check from blessing changes made by Git hooks during snapshot', async () => {
    const file = path.join(cwd, '.git/hooks/pre-commit')
    fs.writeFileSync(file, '#!/bin/sh\necho "button {width:900px}" > style.css\ngit add style.css\n', { mode: 0o755 })
    const { checks, tasks } = await run([finishTask])
    expect(checks.every(c => !c.isError)).toBe(true)
    expect(tasks[1]?.visual).toMatchObject({ passed: false, digest: '' })
    expect(await git('show', tasks[1]!.headSha + ':style.css')).toContain('900px')
  })

  it('honors a Read deny on a dependency even in auto mode', async () => {
    const { checks, tasks } = await run([finishTask], { options: { rules: { deny: ['Read(style.css)'] } } })
    expect(checks).toHaveLength(2)
    expect(checks.every(c => c.isError)).toBe(true)
    expect(tasks.every(t => !t.visual?.passed && !t.visualRetest)).toBe(true)
  })

  it('aborts a denied check and never reassigns it', async () => {
    const { events, tasks, model } = await run([finishTask], { options: { rules: { ask: ['VisualCheck'] } }, refuse: 'VisualCheck' })
    expect(events.some(e => e.type === 'permission.request' && e.name === 'VisualCheck')).toBe(true)
    expect(tasks.every(t => t.status === 'interrupted' && !t.visual)).toBe(true)
    expect(model.calls.some(c => c.tools?.some(t => t.name === 'ReviewDevelopment'))).toBe(false)
  })

  it('does not grant the tool to an ordinary developer or an injected model flag', async () => {
    const { checks, tasks, model } = await run([call('VisualCheck', { visual }), finishTask], { spec: false })
    expect(model.calls.some(c => c.tools?.some(t => t.name === 'VisualCheck'))).toBe(false)
    expect(checks.every(c => c.isError)).toBe(true)
    expect(tasks.every(t => !t.visual)).toBe(true)
  })

  it('stops at the visual boundary without publishing a stale pass or leaving worktrees behind', async () => {
    const { events, tasks } = await run([finishTask], { observe(e, stop) {
      if (e.type === 'tool.call' && e.name === 'VisualCheck') stop.abort()
    } })
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'aborted' })
    expect(tasks.every(t => !t.visual?.passed)).toBe(true)
    expect((await git('worktree', 'list')).split('\n')).toHaveLength(1)
  })
})

const stack = { frontend: 'web.mjs', backend: 'api.mjs' }
const vision = { goal: 'One well-spaced ticket action.' }

async function addServices() {
  const server = `import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
createServer((request, response) => {
  if (request.url === '/health') {
    response.setHeader('X-OpenOde-Ready', process.env.OPENODE_READY_TOKEN)
    return response.end('OK')
  }
  if (request.url === '/api/value') {
    response.setHeader('Content-Type','application/json')
    return response.end('{"title":"Return ticket"}')
  }
  response.setHeader('Content-Type', request.url === '/style.css' ? 'text/css' : 'text/html')
  response.end(readFileSync('.' + request.url))
}).listen(Number(process.env.PORT), process.env.HOST)`
  fs.writeFileSync(path.join(cwd, stack.backend), server)
  fs.writeFileSync(path.join(cwd, stack.frontend), server)
  fs.appendFileSync(path.join(cwd, 'index.html'), `<script>
    document.querySelector('#ticket').onclick = async () => {
      const data = await (await fetch('/api/value')).json()
      document.querySelector('#ticket').textContent = data.title
    }
  </script>`)
  await git('add', '.')
  await git('commit', '-qm', 'local services')
}

describe('visual iteration and paired service authorization', () => {
  it('stops screenshot delivery when the approved parent relay changes during a turn', async () => {
    const relay = new ScriptedMockModel()
    const relayId = 'test/vision-relay'
    let active = true
    const { checks, tasks } = await run([finishTask], {
      spec: { ...visual, vision },
      options: {
        vision: { enabled: false, relay: relayId },
        resolveModel: id => ({ id, model: relay }),
        pinVisualDestination: id => () => active && id === relayId,
      },
      observe(e) { if (e.type === 'tool.call' && e.name === 'VisualCheck') active = false },
    })
    expect(active).toBe(false)
    expect(relay.calls).toHaveLength(0)
    expect(checks.every(c => c.isError)).toBe(true)
    expect(tasks.every(t => !t.visual?.passed)).toBe(true)
  })

  it('blocks denied or restricted launches before the planning call even in full access', async () => {
    const spec = { entry: visual.entry, stack }
    for (const options of [
      { rules: { deny: ['Bash(node api.mjs)'] } },
      { rules: { deny: ['VisualCheck(node web.mjs)'] } },
      { toolAllow: (name: string) => name !== 'Bash' },
      { toolGuard: (name: string, input: unknown) => name === 'Bash' && JSON.stringify(input).includes('web.mjs') ? 'policy' : undefined },
    ]) await expect(run([], { spec, options: { mode: 'fullAccess', ...options } })).rejects.toThrow('not allowed')
    expect(await git('branch', '--list', 'agent/*')).toEqual('')
  })

  it('requires a separate one-shot launch approval bound to the author files and screenshot choice', async () => {
    await addServices()
    const { events, tasks } = await run([finishTask], {
      spec: { ...visual, stack, vision }, refuse: 'VisualCheck',
      options: { mode: 'fullAccess', rules: { allow: ['VisualCheck', 'Bash'] } },
    })
    const asked = events.flatMap(e => e.type === 'permission.request' && e.name === 'VisualCheck' ? [e] : [])
    expect(asked).toHaveLength(2)
    for (const item of asked) {
      expect(item.safety).toBe(true)
      expect(item.suggestedRule).toBeUndefined()
      expect(item.preview).toMatch(/node api.mjs[\s\S]+node web.mjs[\s\S]+screenshots[\s\S]+SHA-256 [a-f0-9]{64}/)
    }
    expect(tasks.every(t => t.status === 'interrupted' && !t.visual)).toBe(true)
  })

  it('applies Bash hooks before offering a stack approval', async () => {
    await addServices()
    const command = 'node -e "if(JSON.parse(require(\'fs\').readFileSync(0,\'utf8\')).tool_input.command===\'node web.mjs\') process.exit(2)"'
    const { events, tasks } = await run([finishTask], {
      spec: { ...visual, stack },
      options: { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ command }] }] } },
    })
    expect(events.some(e => e.type === 'permission.request' && e.name === 'VisualCheck')).toBe(false)
    expect(events.filter(e => e.type === 'permission.result' && e.decision === 'deny_hook')).toHaveLength(2)
    expect(tasks.every(t => t.status === 'interrupted')).toBe(true)
  })

  it('refuses to execute an author snapshot changed while its launch prompt is open', async () => {
    await addServices()
    const folders = new Map<string, string>()
    const { checks, tasks } = await run([finishTask], {
      spec: { ...visual, stack },
      observe(e) {
        if (e.type === 'split.task' && e.task.path) folders.set(e.task.id, e.task.path)
        if (e.type === 'permission.request' && e.name === 'VisualCheck') {
          const file = path.join(folders.get(e.agent!.toolCallId)!, stack.frontend)
          fs.appendFileSync(file, '\n// unexpected change')
        }
      },
    })
    expect(checks).toHaveLength(2)
    expect(checks.every(c => c.isError)).toBe(true)
    expect(tasks.every(t => t.visual?.passed === false && t.visual.attempts === 1)).toBe(true)
  })

  native('honors the opt-out and stops repeated repairs for an unchanged failed digest', async () => {
    const noRepairs = await run([...faulty, fix, finishTask], { spec: { ...visual, repairLimit: 0 } })
    expect(noRepairs.tasks[0]?.visual).toMatchObject({ attempts: 1, passed: false })
    expect(noRepairs.checks).toHaveLength(2)
    const repeated = await run([...faulty, finishTask, fix, finishTask], { spec: { ...visual, repairLimit: 3 } })
    expect(repeated.tasks[0]?.visual).toMatchObject({ attempts: 2, passed: false })
    expect(repeated.checks).toHaveLength(3)
    expect(await git('show', repeated.tasks[0]!.headSha + ':style.css')).toContain('850px')
  }, 60_000)

  native('restarts both services on each approved inspection and preserves the selected review model for repeated repairs', async () => {
    await addServices()
    // Run the authors sequentially here to give the reviewer deterministic
    // replies. The server, Chromium, Git and usage paths are real.
    const fail = { verdict: 'revise', summary: 'Spacing', issues: [{ width: 390, detail: 'Revisit spacing on the phone.' }] }
    const pass = { verdict: 'pass', summary: 'Consistent spacing.', issues: [] }
    const reviews = [pass, fail, fail, pass]
    let testing = false
    const relay = new ScriptedMockModel([{ text: JSON.stringify(pass) }])
    const generate = relay.doGenerate.bind(relay)
    relay.doGenerate = async options => {
      const reply = await generate(options)
      reply.content = [{ type: 'text', text: JSON.stringify(testing ? pass : reviews.shift()) }]
      return reply
    }
    const relayId = 'test/vision-relay'
    const spec = { ...visual, stack, vision }
    const { tasks, events, checks, model, store } = await run([
      call('VisualCheck', { stack: { frontend: 'other.js' } }),
      call('VisualCheck', { vision: { goal: 'change' } }),
      call('VisualCheck', { repairLimit: 50 }),
      call('VisualCheck', { clicks: ['#ticket'], expect: { selector: '#ticket', text: 'Return ticket' } }),
      call('Read', { file_path: 'style.css' }), edit('160px', '180px'), finishTask,
      edit('180px', '210px'), finishTask,
      edit('210px', '230px'), finishTask,
    ], {
      spec,
      observe(event) {
        if (event.type === 'subagent.start') testing = event.description === jobs[1]!.description
      },
      options: {
        mode: 'auto', taskLimits: { maxRunning: 1 }, vision: { enabled: false, relay: relayId },
        resolveModel: id => ({ id, model: relay }),
      },
    })
    expect(checks.filter(c => c.isError)).toHaveLength(3)
    expect(events.filter(e => e.type === 'permission.request' && e.name === 'VisualCheck'), JSON.stringify(checks)).toHaveLength(5)
    const first = checks.filter(c => !c.isError).map(c => JSON.parse(c.output.split('\n').at(-1)!)).find(r => r.screens[0].steps === 1)
    expect(first).toMatchObject({ passed: true, review: { verdict: 'pass' }, screens: [{ steps: 1 }, { steps: 1 }] })
    expect(tasks[0]).toMatchObject({ status: 'done', visualRetest: true, visual: {
      passed: true, attempts: 3, review: { model: relayId, verdict: 'pass' }, screens: [{ steps: 0 }, { steps: 0 }],
    } })
    expect(await git('show', tasks[0]!.headSha + ':style.css')).toContain('230px')
    expect(tasks[1]?.visual).toMatchObject({ passed: true, attempts: 1 })
    const defects = events.flatMap(e => e.type === 'split.task' && e.task.status === 'running' && e.task.visual ? [e.task.visual] : [])
    expect(defects.map(d => d.attempts)).toEqual([1, 2])
    expect(new Set([...defects, tasks[0]!.visual!].map(d => d.digest)).size).toBe(3)
    expect(defects.every(d => d.review?.verdict === 'revise' && d.screens[1]?.issues[0]?.code === 'vision')).toBe(true)
    expect(model.calls.some(c => JSON.stringify(c.prompt).includes(fail.issues[0]!.detail))).toBe(true)
    expect(relay.calls).toHaveLength(5)
    expect(reviews).toHaveLength(0)
    expect(events.filter(e => e.type === 'usage' && e.model === relayId && e.inputTokens > 0 && e.agent)).toHaveLength(5)
    for (const event of events) if (event.type === 'subagent.start')
      expect(JSON.stringify(store.get(event.agentId))).not.toMatch(/\/9j\/|data:image/)
    expect(JSON.stringify(checks)).not.toMatch(/\/9j\/|data:image|UNREQUESTED|futureButton/)
    expect(await git('status', '--porcelain')).toBe('')
  }, 75_000)
})
