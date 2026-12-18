import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemorySessionStore, launchVisualProject, loadLiveProject, runGit } from '@ode/core'
import { createApp } from '@ode/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentClient } from '../src'

// Count launches without substituting the runtime, health checks or browser.
vi.mock('@ode/core', async original => {
  const core = await original<typeof import('@ode/core')>()
  return { ...core, launchVisualProject: vi.fn(core.launchVisualProject) }
})

const entry = 'index.html'
const stack = { frontend: 'web.mjs', backend: 'api.mjs', files: ['route.json'] }
const open = { kind: 'open', entry, stack, viewport: { width: 640, height: 480 } } as const
const service = (body: string) => [
  "import { createServer } from 'node:http'",
  "import { readFileSync } from 'node:fs'",
  'createServer((req,res) => {',
  "if (req.url === '/health') return res.setHeader('X-OpenOde-Ready',process.env.OPENODE_READY_TOKEN).end('ok')",
  body,
  '}).listen(Number(process.env.PORT), process.env.HOST)',
].join('\n')
let home: string, cwd: string, sid: string, client: AgentClient, server: ReturnType<typeof createApp>
const write = (file: string, contents: string) => fs.writeFileSync(path.join(cwd, file), contents)
async function prepare() {
  const result = await client.livePreview(sid, { kind: 'prepare', entry, stack })
  if (result.kind !== 'prepared') throw new Error('Expected a file list and snapshot digest')
  return result
}
function deny(rule: string) {
  fs.mkdirSync(path.join(cwd, '.ode'), { recursive: true })
  write('.ode/settings.json', JSON.stringify({ permissions: { deny: [rule] } }))
}

beforeEach(async () => {
  vi.mocked(launchVisualProject).mockClear()
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-runtime-')))
  cwd = path.join(home, 'site')
  fs.mkdirSync(cwd)
  write(entry, '<title>Offline</title><body>Board</body>')
  write('route.json', '{"name":"railway"}')
  write(stack.backend, service("res.setHeader('Content-Type','application/json').end(readFileSync('route.json'))"))
  write(stack.frontend, service([
    "const page = readFileSync('index.html','utf8').replace('Offline','Loading')",
    "const js = \"<script>fetch('/api/route').then(r=>r.json()).then(x=>document.title=x.name)</script>\"",
    "res.setHeader('Content-Type','text/html').end(page + js)",
  ].join('\n')))
  server = createApp({ token: 'local', home, store: new MemorySessionStore(), usageLog: false, skillDirs: [],
    rulesWatchMs: 0, env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: [] } })
  client = new AgentClient('http://localhost', 'local', async (url, init) => server.app.request(String(url), init))
  sid = (await client.createSession({ cwd, provider: 'mock', memory: false })).meta.id
})
afterEach(async () => {
  await server.close()
  fs.rmSync(home, { recursive: true, force: true })
})

it('prepares a read-only manifest and requires approval for precisely those files and launcher roles', async () => {
  expect((await client.config()).visualRuntime).toBe(true)
  const { digest, files } = await prepare()
  expect(files.sort()).toEqual(['api.mjs', 'index.html', 'route.json', 'web.mjs'])
  await expect(client.livePreview(sid, open)).rejects.toMatchObject({ code: 'live_invalid' })
  const approved = { ...open, approvedDigest: digest }
  await expect(client.livePreview(sid, { ...approved, stack: undefined })).rejects.toMatchObject({ code: 'live_invalid' })
  const swapped = { ...stack, frontend: stack.backend, backend: stack.frontend }
  await expect(client.livePreview(sid, { ...approved, stack: swapped })).rejects.toMatchObject({ code: 'live_changed' })
  write('route.json', '{"name":"revised"}')
  await expect(client.livePreview(sid, approved)).rejects.toMatchObject({ code: 'live_changed' })
  expect((await prepare()).digest).not.toBe(digest)
  expect(launchVisualProject).not.toHaveBeenCalled()
})

it.each(['Bash(node api.mjs)', 'Read(route.json)'])('rechecks %s policy between preparation and execution', async rule => {
  const approved = { ...open, approvedDigest: (await prepare()).digest }
  deny(rule)
  await expect(client.livePreview(sid, approved)).rejects.toMatchObject({ code: 'live_denied' })
  expect(launchVisualProject).not.toHaveBeenCalled()
})

it.runIf(process.env.OPENODE_CHROMIUM_PATH)('renders the API response, refreshes once without relaunch and closes on edit', async () => {
  const { digest } = await prepare()
  const result = await client.livePreview(sid, { ...open, approvedDigest: digest })
  if (result.kind !== 'view') throw new Error('Expected live view')
  expect(result).toMatchObject({ digest, stack })
  const frame = { kind: 'frame', digest, token: result.token } as const
  await vi.waitFor(async () => expect(await client.livePreview(sid, frame)).toMatchObject({ title: 'railway' }), { timeout: 4000 })
  await expect(client.livePreview(sid, { ...frame, refresh: true })).resolves.toMatchObject({ kind: 'view', digest })
  write(stack.backend, 'process.exit(2)')
  await expect(client.livePreview(sid, { ...frame, action: { kind: 'click', x: 30, y: 30 } })).rejects.toMatchObject({ code: 'live_changed' })
  await expect(client.livePreview(sid, frame)).rejects.toMatchObject({ code: 'live_closed' })
  expect(launchVisualProject).toHaveBeenCalledTimes(1)
}, 30_000)

async function commitBase() {
  await runGit(cwd, ['init', '-q'])
  await runGit(cwd, ['add', '.'])
  await runGit(cwd, ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'base'])
  const developHead = (await runGit(cwd, ['rev-parse', 'HEAD'])).trim()
  const { digest } = await loadLiveProject(cwd, entry, () => true)
  return { developHead, digest }
}

it('rejects an unapproved or mismatched image recipient without dispatching development', async () => {
  const { developHead, digest } = await commitBase()
  const visual = { entry, stack, vision: { goal: 'The route is visible' } }
  for (const visualRecipient of [undefined, 'other/model']) {
    const options = { team: 'develop', developHead, liveBase: { entry, digest }, visual, visualRecipient } as const
    await expect(client.send(sid, 'work', undefined, undefined, options)).rejects.toMatchObject({ code: 'visual_model' })
    expect(server.live.get(sid)?.busy).toBe(false)
  }
  expect(await client.agents(sid)).toEqual([])
  expect(launchVisualProject).not.toHaveBeenCalled()
})

it('never downgrades a runtime check to offline verification on an older server', async () => {
  const old = new AgentClient('http://localhost', 'local', async (_, init) => {
    expect(init?.method).not.toBe('POST')
    return Response.json({ teamTurns: true, developTeamTurns: true, livePreview: true, visualChecks: true })
  })
  for (const visual of [{ entry, stack }, { entry, vision: { goal: 'The route is visible' } }, { entry, repairLimit: 0 }]) {
    const options = { team: 'develop', liveBase: { entry, digest: '0'.repeat(64) }, visual } as const
    await expect(old.send(sid, 'work', undefined, undefined, options)).rejects.toMatchObject({ code: 'team_unavailable' })
  }
})

it('fails closed when the approved server cannot start, even with a working offline entry', async () => {
  write(stack.backend, 'process.exit(2)')
  const approvedDigest = (await prepare()).digest
  await expect(client.livePreview(sid, { ...open, approvedDigest })).rejects.toMatchObject({ code: 'live_stack' })
  expect(launchVisualProject).toHaveBeenCalledTimes(1)
})

it('checks private server files against Git even when the selected preview is offline', async () => {
  const { developHead, digest } = await commitBase()
  write('route.json', '{"name":"uncommitted"}')
  const options = { team: 'develop', developHead, liveBase: { entry, digest }, visual: { entry, stack } } as const
  await expect(client.send(sid, 'work', undefined, undefined, options)).rejects.toMatchObject({ code: 'live_uncommitted' })
  expect(await client.agents(sid)).toEqual([])
  expect(launchVisualProject).not.toHaveBeenCalled()
})
