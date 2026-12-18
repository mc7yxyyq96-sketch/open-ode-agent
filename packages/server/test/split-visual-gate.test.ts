import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {
  readUsage, recordUsage, SqliteSessionStore, updateConnection, usageLogPath, verifySplitCandidate, type SplitVerificationContext, type VisualSpec,
} from '@ode/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startServer, type RunningServer, type SplitCheck, type SplitCheckList } from '../src'
import { visualPassed } from '../src/split-visual'

// Seed only the scheduler's paired messages. Git, HTTP, SQLite, the browser
// and the test process all run on disposable projects.
const native = it.runIf(!!process.env.OPENODE_CHROMIUM_PATH)
let home: string, cwd: string, base: string, store: SqliteSessionStore, server: RunningServer
const branches = ['agent/split-choice', 'agent/split-cost']
const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
const write = (name: string, text: string) => fs.writeFileSync(path.join(cwd, name), text)
const spec: VisualSpec = { entry: 'index.html', clicks: ['#more'], expect: { selector: '#total', text: '42' } }
const vision = { goal: 'A large readable total below the button.' }
const stack = { frontend: 'web.mjs', backend: 'api.mjs' }
const relayServers: ReturnType<typeof createServer>[] = []
const url = '/api/sessions/parent/split-checks'
const post = (endpoint: string, body?: unknown) => fetch(server.url + endpoint, {
  method: body === undefined ? 'GET' : 'POST',
  headers: { authorization: 'Bearer ' + server.token, 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
})
const request = () => ({ requestId: randomUUID(), toolCallId: 'choice', branches, command: 'node --test', maxRepairs: 0 })
const answer = (row: SplitCheck, extra: object) =>
  post(url + '/' + row.id + '/answer', { allow: true, approvalId: row.approvalId, ...extra })
const merge = (row: SplitCheck) => post('/api/split/merge-ordered', { branches, cwd, checkId: row.id })
const waitFor = (id: string, status: SplitCheck['status']) => vi.waitUntil(async () => {
  const row = ((await (await post(url)).json()) as SplitCheckList).checks.find(item => item.id === id)
  if (row && !row.active && row.status !== status) throw new Error(JSON.stringify(row))
  return row?.status === status ? row : undefined
}, { timeout: 18_000, interval: 50 }) as Promise<SplitCheck>
async function start(maxRepairs = 0) {
  const response = await post(url, { ...request(), maxRepairs })
  expect(response.status).toBe(202)
  return waitFor(((await response.json()) as SplitCheck).id, 'awaiting_test')
}

// Exercise the saved-connection transport. Only the structured verdict is
// scripted. Hash the actual JPEGs received by this disposable loopback relay.
async function relay(replies: unknown[]) {
  const images: string[][] = []
  const model = 'Gate-Vision'
  const endpoint = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url !== '/v1/chat/completions') return res.end(JSON.stringify({ data: [{ id: model }] }))
    let body = ''
    for await (const chunk of req) body += chunk
    const parts = JSON.parse(body).messages.at(-1).content as Array<{ type: string; image_url: { url: string } }>
    images.push(parts.filter(p => p.type === 'image_url').map(p => {
      const url = p.image_url.url
      if (!url.startsWith('data:image/jpeg;base64,/9j/')) return 'missing JPEG'
      return createHash('sha256').update(url.split(',')[1]!, 'base64').digest('hex')
    }))
    res.end(JSON.stringify({
      id: 'review', object: 'chat.completion', created: 1, model,
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(replies.shift()) } }],
      usage: { prompt_tokens: 817, completion_tokens: 36, total_tokens: 853 },
    }))
  })
  relayServers.push(endpoint)
  await new Promise<void>(done => endpoint.listen(0, '127.0.0.1', done))
  const port = (endpoint.address() as { port: number }).port
  const saved = await post('/api/connections', {
    preset: 'custom', protocol: 'openai-chat', deploy: 'self-hosted', name: model + '-' + port, baseURL: 'http://127.0.0.1:' + port + '/v1',
    models: [{ id: model, enabled: true }],
  })
  expect(saved.ok).toBe(true)
  const { connection } = await saved.json() as { connection: { id: string } }
  const reviewer = 'conn:' + connection.id + '/' + model
  fs.writeFileSync(path.join(home, '.ode/settings.json'), JSON.stringify({ vision: { relay: reviewer }, sandbox: { mode: 'full' } }))
  return { reviewer, images, id: connection.id, baseURL: 'http://127.0.0.1:' + port + '/v1' }
}

function addServices() {
  git('checkout', '-q', branches[0]!)
  const serve = (respond: string) => `import { createServer } from 'node:http'
    import { readFileSync } from 'node:fs'
    const { PORT, HOST, OPENODE_READY_TOKEN } = process.env
    createServer((q,r) => {
      if (q.url === '/health') return r.setHeader('X-OpenOde-Ready',OPENODE_READY_TOKEN).end('ok')
      ${respond}
    }).listen(Number(PORT), HOST)`
  write(stack.backend, serve(`r.setHeader('Content-Type','text/plain').end(q.url === '/api/total' ? '86' : 'wrong')`))
  write(stack.frontend, serve(`
    if (q.url === '/index.html') return r.setHeader('Content-Type','text/html').end(readFileSync('index.html'))
    r.setHeader('Content-Type','text/javascript').end(
      "document.querySelector('#more').onclick=async()=>document.querySelector('#total').textContent=await (await fetch('/api/total')).text()")
  `))
  git('add', stack.backend, stack.frontend)
  git('commit', '-qm', 'include both services')
  git('checkout', '-q', 'main')
}
async function boot() {
  store = new SqliteSessionStore(path.join(home, 'sessions.db'))
  server = await startServer({
    home, store, env: { ODE_MOCK_SCRIPT: 'inline' },
    modelOptions: { mockChunkDelayMs: 0, mockScript: { turns: [], subagents: [
      { match: '[Split consult]', steps: [{ text: 'The total should be 77.' }] },
      { match: '[Split coordinate]', steps: [{ text: JSON.stringify({ tasks: [{ owner: 1, files: ['pay.js'], plan: 'Show 77.' }] }) }] },
      { match: '[Split repair]', steps: [
        { toolCalls: [{ name: 'Read', input: { file_path: 'pay.js' } }] },
        { toolCalls: [{ name: 'Edit', input: { file_path: 'pay.js', old_string: '"42"', new_string: '"77"' } }] },
        { text: 'Changed the total.' },
      ] },
    ] } },
    rulesWatchMs: 0, proxyAutostart: false, skillDirs: [],
  })
}
function record(visual: unknown = spec) {
  const tasks = branches.map(description => ({ description, prompt: 'Implement ' + description, subagent_type: 'build' }))
  const value = JSON.stringify({ adaptive: true, visual, tasks: branches.map((branch, i) => ({
    ...tasks[i], wave: 1, id: 'choice:' + i, branch, files: 1, cleaned: true, status: 'done',
    baseSha: base, headSha: git('rev-parse', branch), tests: 'passed', visual: { passed: true },
  })) })
  store.append('parent',
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'choice', toolName: 'Split', input: { adaptive: true, tasks } }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'choice', toolName: 'Split', output: { type: 'text', value } }] })
}
beforeEach(async () => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-gate-')))
  cwd = path.join(home, 'site')
  fs.mkdirSync(cwd)
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@localhost')
  git('config', 'commit.gpgsign', 'false')
  write('index.html', '<h1>Original</h1>')
  write('pay.js', 'void 0')
  write('app.test.mjs', `import test from 'node:test'
import { writeFileSync } from 'node:fs'
test('unit test', () => writeFileSync('generated.html','<h1>42</h1>'))`)
  git('add', '.')
  git('commit', '-qm', 'origin')
  base = git('rev-parse', 'HEAD')
  for (const [i, branch] of branches.entries()) {
    git('checkout', '-qb', branch)
    if (i === 0) write('index.html', '<button id="more">Add</button><p id="total">21</p><script src="pay.js"></script>')
    else write('pay.js', 'document.querySelector("#more").onclick=()=>document.querySelector("#total").textContent="42"')
    git('commit', '-qam', branch)
    git('checkout', '-q', 'main')
  }
  await boot()
  store.create({ id: 'parent', cwd, model: 'mock/test', mode: 'default', createdAt: new Date().toISOString() })
})
afterEach(async () => {
  await server.close()
  for (const relay of relayServers.splice(0)) {
    relay.closeAllConnections()
    relay.close()
  }
  fs.rmSync(home, { recursive: true, force: true })
})

describe('Visual verification of the combined Git candidate', () => {
  it.runIf(process.env.OPENODE_CHROMIUM_PATH && process.env.OPENODE_FRAMEWORK_DEPS)(
    'builds the paired Vite and FastAPI candidate from its two actual branch tips', async () => {
      fs.appendFileSync(path.join(cwd, '.git/info/exclude'), '\nnode_modules\n')
      fs.symlinkSync(path.resolve(process.env.OPENODE_FRAMEWORK_DEPS!), path.join(cwd, 'node_modules'), 'junction')
      git('checkout', '-q', branches[0]!)
      write('package.json', JSON.stringify({ devDependencies: { vite: '*' } }))
      write('index.html', '<button id="more">Quote</button><p id="total">—</p><script type="module" src="/pay.js"></script>')
      git('add', 'package.json', 'index.html')
      git('commit', '-qm', 'Vite frontend')
      git('checkout', '-q', branches[1]!)
      write('main.py', 'from fastapi import FastAPI\napp=FastAPI()\n@app.get("/api/quote")\ndef quote(): return {"cost":308}\n')
      write('pay.js', 'document.querySelector("#more").onclick=async()=>{document.querySelector("#total").textContent=(await (await fetch("/api/quote")).json()).cost}')
      git('add', 'pay.js', 'main.py')
      git('commit', '-qm', 'server pricing')
      git('checkout', '-q', 'main')
      const pair = { framework: 'vite', frontend: 'package.json', backend: 'main.py', app: 'app' }
      const chosen = { ...spec, stack: pair, expect: { selector: '#total', text: '308' } }
      record(chosen)
      const changed = { ...chosen, stack: { ...pair, app: 'other' } }
      expect((await post(url, { ...request(), visual: changed })).status).toBe(400)
      const pending = await start()
      expect((await answer(pending, { visual: true, stack: true })).status).toBe(202)
      const done = await waitFor(pending.id, 'passed')
      expect(done.visualReport).toMatchObject({ passed: true, screens: [
        { steps: 1, width: 1024, issues: [] }, { steps: 1, width: 390, issues: [] },
      ] })
      expect(done.visualCandidate).toEqual(done.candidate)
      expect(git('rev-parse', 'HEAD')).toBe(base)
    }, 50_000)

  it('requires the same goal, launchers, resources, repair limit and fresh runtime grants', async () => {
    const chosen = { ...spec, vision, stack: { ...stack, files: ['data.json'] }, repairLimit: 2 }
    record(chosen)
    for (const visual of [spec, { ...chosen, stack }, { ...chosen, stack: { ...chosen.stack, frontend: 'other.mjs' } },
      { ...chosen, repairLimit: 3 }, { ...chosen, vision: { goal: 'Accept anything.' } }])
      expect((await post(url, { ...request(), visual })).status).toBe(400)
    const pending = await start()
    expect(pending.visual).toEqual(chosen)
    for (const extra of [{ visual: true }, { visual: true, stack: true }, { visual: true, vision: true }])
      expect((await answer(pending, extra)).status).toBe(409)
    expect((await answer(pending, { allow: false })).status).toBe(202)
    expect((await waitFor(pending.id, 'failed')).exitCode).toBeNull()
    expect(git('rev-parse', 'HEAD')).toBe(base)
  }, 25_000)

  native('runs both services, exercises the backend, binds the model to both final frames and charges its usage', async () => {
    addServices()
    const { reviewer, images } = await relay([{ verdict: 'pass', summary: 'Clear totals.', issues: [] }])
    const chosen = { ...spec, expect: { selector: '#total', text: '86' }, vision, stack }
    record(chosen)
    const pending = await start()
    expect(pending.visualModel).toBe(reviewer)
    expect(images).toHaveLength(0)
    expect((await answer(pending, { visual: true, stack: true, vision: true })).status).toBe(202)
    const done = await waitFor(pending.id, 'passed')
    const report = done.visualReport!
    expect(report).toMatchObject({ passed: true, attempts: 1,
      review: { model: reviewer, verdict: 'pass', hashes: images[0], inputTokens: 817, outputTokens: 36 } })
    expect(images).toEqual([report.screens.map(screen => screen.hash)])
    expect(JSON.stringify(done)).not.toContain('data:image')
    expect(readUsage(usageLogPath(home))).toEqual([expect.objectContaining({ inputTokens: 817, outputTokens: 36, model: 'Gate-Vision' })])
    expect(visualPassed(chosen, { ...report, review: undefined })).toBe(false)
    expect(visualPassed(chosen, { ...report, review: { ...report.review!, hashes: [...images[0]!].reverse() } })).toBe(false)
    expect(visualPassed(chosen, { ...report, review: { ...report.review!, verdict: 'revise' } })).toBe(false)
    expect((await merge(done)).status).toBe(200)
    expect(git('rev-parse', 'HEAD')).toBe(done.candidate)
  }, 40_000)

  native('rechecks a new candidate on a semantic defect even when every deterministic check passed', async () => {
    const { images } = await relay([
      { verdict: 'revise', summary: 'The displayed total is hard to read.', issues: [{ width: 390, detail: 'Rework the small total.' }] },
      { verdict: 'pass', summary: 'The total reads clearly.', issues: [] },
    ])
    record({ ...spec, expect: undefined, vision })
    const first = await start(1)
    expect((await answer(first, { visual: true, vision: true })).status).toBe(202)
    const repair = await waitFor(first.id, 'awaiting_tool')
    expect(repair.exitCode).toBe(0)
    expect(repair.visualReport?.screens.map(s => s.issues.map(i => i.code))).toEqual([[], ['vision']])
    expect(repair.events.find(e => e.visualReport)?.message).toContain('Rework the small total.')
    expect((await merge(repair)).status).toBe(409)
    const inbox = await (await post('/api/waiting')).json() as { items: { requestId: string; sessionId: string }[] }
    const item = inbox.items[0]!
    expect((await post('/api/sessions/' + item.sessionId + '/permissions/' + item.requestId, { decision: 'approve' })).ok).toBe(true)
    const next = await waitFor(first.id, 'awaiting_test')
    expect(next.candidate).not.toEqual(first.candidate)
    expect((await answer(next, { visual: true })).status).toBe(409)
    expect(images).toHaveLength(1)
    expect((await answer(next, { visual: true, vision: true })).status).toBe(202)
    const final = await waitFor(first.id, 'passed')
    expect(final.visualReport).toMatchObject({ passed: true, attempts: 2, review: { verdict: 'pass', hashes: images[1] } })
    expect(images).toHaveLength(2)
    expect(images[0]).not.toEqual(images[1])
    expect((await merge(final)).status).toBe(200)
  }, 50_000)

  native('fails closed without an image-capable session or relay even on a valid static page', async () => {
    record({ ...spec, vision })
    const pending = await start(1)
    expect(pending.visualModel).toBeUndefined()
    expect((await answer(pending, { visual: true, vision: true })).status).toBe(202)
    const done = await waitFor(pending.id, 'failed')
    expect(done).toMatchObject({ repairs: 0, exitCode: 0, visualReport: { passed: false, review: { verdict: 'unavailable' } } })
    expect((await merge(done)).status).toBe(409)
  }, 30_000)

  it('rechecks a launcher permission revoked while the approval was open', async () => {
    addServices()
    const { images } = await relay([])
    record({ ...spec, vision, stack })
    const pending = await start(1)
    write('.ode/settings.json', JSON.stringify({ permissions: { deny: ['Bash(node api.mjs)'] } }))
    expect((await answer(pending, { visual: true, stack: true, vision: true })).status).toBe(202)
    const done = await waitFor(pending.id, 'failed')
    expect(done).toMatchObject({ repairs: 0, exitCode: 0, visualReport: { passed: false, digest: '' } })
    expect((await merge(done)).status).toBe(409)
    expect(images).toHaveLength(0)
  }, 30_000)

  it('does not send screenshots to a replacement endpoint under the approved connection id', async () => {
    const replacement = await relay([])
    const original = await relay([])
    record({ ...spec, vision })
    const pending = await start(1)
    expect(pending.visualModel).toBe(original.reviewer)
    updateConnection(home, original.id, { baseURL: replacement.baseURL })
    expect((await answer(pending, { visual: true, vision: true })).status).toBe(202)
    const done = await waitFor(pending.id, 'failed')
    expect(done).toMatchObject({ repairs: 0, exitCode: 0, visualReport: { passed: false, digest: '' } })
    expect((await merge(done)).status).toBe(409)
    expect(original.images).toHaveLength(0)
    expect(replacement.images).toHaveLength(0)
  }, 30_000)

  it('does not let a free parent bypass a hard spending cap on a paid visual relay', async () => {
    const { reviewer, images } = await relay([])
    fs.writeFileSync(path.join(home, '.ode/settings.json'), JSON.stringify({
      vision: { relay: reviewer }, spendLimit: { dailyCny: 1, hardStop: true },
    }))
    recordUsage(usageLogPath(home), {
      source: 'server', pid: process.pid, cwd, provider: 'openai', model: 'fixture',
      inputTokens: 1, outputTokens: 1, costUSD: 10, at: new Date().toISOString(),
    }, '')
    record({ ...spec, vision })
    expect((await post(url, request())).status).toBe(402)
    expect(images).toHaveLength(0)
  })

  it('rejects malformed saved specs and cannot weaken, substitute or inject checks', async () => {
    record({ ...spec, arbitrary: 'not a spec' })
    expect((await post(url, request())).status).toBe(404)
    store.truncate('parent', 0)
    record()
    for (const visual of [{ entry: 'index.html' }, { ...spec, clicks: ['#other'] }, { ...spec, passed: true },
      { ...spec, expect: { selector: '#total', text: '21' } }, { ...spec, entry: '../index.html' }]) {
      expect((await post(url, { ...request(), visual })).status).toBe(400)
    }
    expect((await post(url, { ...request(), visualReport: { passed: true } })).status).toBe(400)
    expect((await post(url, { ...request(), toolCallId: undefined })).status).toBe(400)
    const pending = await start()
    expect(pending.visual).toEqual(spec)
    expect((await answer(pending, {})).status).toBe(409)
    expect((await answer(pending, { allow: false })).status).toBe(202)
    const failed = await waitFor(pending.id, 'failed')
    expect(failed.visualReport).toBeUndefined()
    expect(failed.exitCode).toBeNull()
    expect((await merge(failed)).status).toBe(409)
    expect(git('rev-parse', 'HEAD')).toBe(base)
  }, 25_000)

  native('requires both real viewports, persists evidence, then merges only the reviewed candidate', async () => {
    record()
    const pending = await start()
    expect((await answer(pending, { visual: true })).status).toBe(202)
    const done = await waitFor(pending.id, 'passed')
    expect(done).toMatchObject({ visualCandidate: pending.candidate, candidate: pending.candidate, exitCode: 0 })
    expect(done.visualReport).toMatchObject({ entry: spec.entry, passed: true, digest: expect.stringMatching(/^[a-f0-9]{64}$/) })
    expect(done.visualReport?.screens.map(s => [s.width, s.height, s.steps, s.issues, s.hash.length])).toEqual([
      [1024, 720, 1, [], 64], [390, 780, 1, [], 64],
    ])
    expect(done.events.find(e => e.visualReport)).toMatchObject({ candidate: done.candidate, attempt: 1, visualReport: done.visualReport })
    expect(JSON.stringify(done)).not.toContain('jpeg')
    expect(git('rev-parse', 'HEAD')).toBe(base)
    expect((await merge(done)).ok).toBe(true)
    expect(git('rev-parse', 'HEAD')).toBe(done.candidate)
    await server.close()
    await boot()
    const saved = await waitFor(done.id, 'merged')
    expect(saved.visualReport).toEqual(done.visualReport)
    expect((await merge(done)).status).toBe(409)
  }, 25_000)

  native('blocks a successful process and a claimed child pass if the expected page state is wrong', async () => {
    record({ ...spec, expect: { selector: '#total', text: '77' } })
    const pending = await start()
    expect((await answer(pending, { visual: true })).status).toBe(202)
    const done = await waitFor(pending.id, 'failed')
    expect(done.exitCode).toBe(0)
    expect(done.visualReport?.passed).toBe(false)
    expect(done.visualReport?.screens.every(s => s.issues.some(i => i.code === 'mismatch'))).toBe(true)
    expect((await merge(done)).status).toBe(409)
    expect(git('rev-parse', 'HEAD')).toBe(base)
  }, 25_000)

  native('returns visual findings to a scoped writer, then requires a new approval and both checks on the repaired commit', async () => {
    const target = { ...spec, expect: { selector: '#total', text: '77' } }
    record(target)
    const first = await start(1)
    expect((await answer(first, { visual: true })).status).toBe(202)
    const repair = await waitFor(first.id, 'awaiting_tool')
    expect(repair.visualReport?.passed).toBe(false)
    const inbox = await (await post('/api/waiting')).json() as { items: { requestId: string; sessionId: string; name: string }[] }
    expect(inbox.items).toHaveLength(1)
    const item = inbox.items[0]!
    expect(item).toMatchObject({ sessionId: repair.childSessionId, name: 'Edit' })
    expect((await post('/api/sessions/' + item.sessionId + '/permissions/' + item.requestId, { decision: 'approve' })).ok).toBe(true)
    const second = await waitFor(first.id, 'awaiting_test')
    expect(second.visual).toEqual(target)
    expect(second.visualReport).toBeUndefined()
    expect(second.candidate).not.toBe(first.candidate)
    expect((await answer(first, { visual: true })).status).toBe(409)
    expect((await answer(second, { visual: true })).status).toBe(202)
    const final = await waitFor(first.id, 'passed')
    expect(final.events.filter(e => !!e.visualReport).map(e => [e.attempt, e.candidate, e.visualReport?.passed]))
      .toEqual([[1, first.candidate, false], [2, second.candidate, true]])
    expect(final.visualCandidate).toBe(second.candidate)
    expect((await merge(final)).ok).toBe(true)
    expect(git('rev-parse', 'HEAD')).toBe(second.candidate)
    expect(git('show', 'HEAD:pay.js')).toContain('"77"')
  }, 50_000)

  it.each(['Read(pay.js)', 'VisualCheck'])('rechecks the parent policy %s on dependencies after approval', async rule => {
    record()
    const pending = await start(1)
    write('.ode/settings.json', JSON.stringify({ permissions: { deny: [rule] } }))
    expect((await answer(pending, { visual: true })).status).toBe(202)
    const done = await waitFor(pending.id, 'failed')
    expect(done).toMatchObject({ exitCode: 0, repairs: 0, visualReport: { passed: false, digest: '' } })
    expect((await merge(done)).status).toBe(409)
  }, 25_000)

  native('cancels a running browser and cannot merge using the earlier process success', async () => {
    record({ ...spec, clicks: ['#missing'] })
    const pending = await start()
    expect((await answer(pending, { visual: true })).status).toBe(202)
    await vi.waitFor(async () => {
      const [running] = ((await (await post(url)).json()) as SplitCheckList).checks
      expect(running?.visualRunning).toBe(true)
    }, { timeout: 12_000, interval: 30 })
    expect((await post(url + '/' + pending.id + '/stop', {})).status).toBe(202)
    const stopped = await waitFor(pending.id, 'stopped')
    expect(stopped.visualRunning).toBeFalsy()
    expect((await merge(stopped)).status).toBe(409)
    expect(git('rev-parse', 'HEAD')).toBe(base)
  }, 25_000)

  it('ignores untracked HTML generated by the command and does not request an automated repair', async () => {
    record({ entry: 'generated.html' })
    const pending = await start(1)
    expect((await answer(pending, { visual: true })).status).toBe(202)
    const done = await waitFor(pending.id, 'failed')
    expect(done).toMatchObject({ exitCode: 0, repairs: 0, visualReport: { passed: false, digest: '' } })
    expect((await merge(done)).status).toBe(409)
    expect(fs.existsSync(path.join(cwd, 'generated.html'))).toBe(false)
  }, 25_000)

  it('reruns command and inspection after a scoped repair, rejecting a stale or dirty candidate', async () => {
    const tested: string[] = [], inspected: string[] = []
    const run = async (ctx: SplitVerificationContext) => {
      await ctx.assertClean()
      tested.push(ctx.candidate)
      return { exitCode: 0, output: 'command passed' }
    }
    const check = await verifySplitCandidate(cwd, branches, {
      run, maxRepairs: 1,
      async inspect(ctx) {
        inspected.push(ctx.candidate)
        return { passed: fs.readFileSync(path.join(ctx.worktree.path, 'pay.js'), 'utf8').includes('updated'),
          repairable: true, output: 'pay.js visual issue' }
      },
      async repair(ctx) {
        expect(ctx.output).toContain('pay.js visual issue')
        fs.appendFileSync(path.join(ctx.worktree.path, 'pay.js'), '\n// updated\n')
      },
    })
    expect(check).toMatchObject({ repairs: 1, status: 'passed', exitCode: 0 })
    expect(check.proof).toBeDefined()
    expect(inspected).toEqual(tested)
    expect(new Set(inspected).size).toBe(2)
    expect(check.candidate).toBe(inspected[1])
    const dirty = await verifySplitCandidate(cwd, branches, {
      run,
      async inspect(ctx) {
        fs.appendFileSync(path.join(ctx.worktree.path, 'pay.js'), '// unexpected')
        return { passed: true, repairable: true, output: 'looks OK' }
      },
    })
    expect(dirty.status).toBe('error')
    expect(dirty.proof).toBeUndefined()
    expect(git('rev-parse', 'HEAD')).toBe(base)
  }, 25_000)
})
