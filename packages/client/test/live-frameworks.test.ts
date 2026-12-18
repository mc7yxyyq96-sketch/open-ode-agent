import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemorySessionStore, type LiveFramework, type LiveSource } from '@ode/core'
import { createApp } from '@ode/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentClient } from '../src'

const pair: LiveFramework = {
  entry: 'web/index.html',
  stack: { framework: 'vite', frontend: 'web/package.json', backend: 'api/main.py', app: 'app' },
}
const api: LiveFramework = {
  entry: pair.stack.backend,
  stack: { framework: 'fastapi', frontend: '', backend: pair.stack.backend, app: 'app' },
}
const viewport = { width: 720, height: 540 }
const py = (station: string) => [
  'from fastapi import FastAPI',
  'from fastapi.responses import HTMLResponse',
  'app = FastAPI()',
  '@app.get("/", response_class=HTMLResponse)',
  'def home():',
  '    return "<title>Station ' + station + '</title><h1>' + station + '</h1>"',
  '@app.get("/api/ticket")',
  'def quote():',
  '    return {"station": "' + station + '", "price": 432}',
].join('\n')

let home: string, cwd: string, sid: string, client: AgentClient, store: MemorySessionStore, server: ReturnType<typeof createApp>
function write(file: string, value: string) {
  const name = path.join(cwd, file)
  fs.mkdirSync(path.dirname(name), { recursive: true })
  fs.writeFileSync(name, value)
}
function deny(rule: string) {
  write('.ode/settings.json', JSON.stringify({ permissions: { deny: [rule] } }))
}
const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
async function list(source?: LiveSource) {
  const result = await client.livePreview(sid, { kind: 'list', source })
  if (result.kind !== 'list') throw new Error('Expected a list of launch options')
  return result.frameworks ?? []
}
async function prepare(project = pair, source?: LiveSource) {
  const result = await client.livePreview(sid, { kind: 'prepare', ...project, source })
  if (result.kind !== 'prepared') throw new Error('Expected an approved-file manifest')
  return result
}

beforeEach(async () => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-framework-client-')))
  cwd = path.join(home, 'project')
  write(pair.stack.frontend, JSON.stringify({ private: true, devDependencies: { vite: '^8' } }))
  write(pair.entry, '<!doctype html><title>Loading</title><button id="buy" style="width:120px;height:60px">Buy</button><script type="module" src="/src/main.ts"></script>')
  // TypeScript forces real Vite transformation. Price and station are only supplied by FastAPI.
  write('web/src/theme.css', 'button { color: navy }')
  write('web/src/main.ts', [
    'import "./theme.css"',
    'const button: HTMLButtonElement = document.querySelector("#buy")!',
    'button.onclick = async () => {',
    '  const { station, price } = await (await fetch("/api/ticket")).json()',
    '  document.title = station + " " + price',
    '}',
    'document.title = "Tickets"',
  ].join('\n'))
  write(api.entry, py('Summit'))
  store = new MemorySessionStore()
  server = createApp({ token: 'local', home, store, usageLog: false, skillDirs: [], rulesWatchMs: 0,
    env: { ODE_MOCK_SCRIPT: 'inline' }, modelOptions: { mockScript: [] } })
  client = new AgentClient('http://localhost', 'local', async (url, init) => server.app.request(String(url), init))
  sid = (await client.createSession({ cwd, provider: 'mock', memory: false })).meta.id
})
afterEach(async () => {
  await server.close()
  fs.rmSync(home, { recursive: true, force: true })
})

it('discovers paired and standalone projects with no installation and no static HTML requirement for Next or FastAPI', async () => {
  const next: LiveFramework = { entry: 'shop/package.json', stack: { framework: 'next', frontend: 'shop/package.json', backend: '' } }
  write(next.entry, JSON.stringify({ dependencies: { next: '^16' } }))
  write('shop/app/page.tsx', 'export default function Shop() { return <main>Shop</main> }')
  write('shop/node_modules/example/main.py', py('Dependency'))
  write('api/.env', 'EXAMPLE=excluded')
  const frameworks = await list()
  expect(frameworks).toEqual(expect.arrayContaining([pair, api, next]))
  expect(frameworks.some(option => option.stack.backend.includes('node_modules'))).toBe(false)
  expect((await prepare()).files.sort()).toEqual(['api/main.py', 'web/index.html', 'web/package.json', 'web/src/main.ts', 'web/src/theme.css'])
  expect((await prepare(next)).files.sort()).toEqual(['shop/app/page.tsx', 'shop/package.json'])
  expect((await prepare(api)).files).toEqual([api.entry])
  expect(store.get(sid)?.messages).toEqual([])
})

it('will not open a framework without confirmation or use its digest after a source file changes', async () => {
  const { digest } = await prepare()
  const open = { kind: 'open', viewport, ...pair } as const
  await expect(client.livePreview(sid, open)).rejects.toMatchObject({ code: 'live_invalid' })
  write('web/src/main.ts', 'document.title = "Updated"')
  await expect(client.livePreview(sid, { ...open, approvedDigest: digest })).rejects.toMatchObject({ code: 'live_changed' })
  const revised = await prepare()
  expect(revised.digest).not.toEqual(digest)
  write(api.entry, py('Harbor'))
  expect((await prepare()).digest).not.toEqual(revised.digest)
})

it('excludes denied apps from discovery and rejects a previously prepared launch when read permission changes', async () => {
  const { digest } = await prepare()
  deny('Read(api/main.py)')
  const projects = await list()
  expect(projects.some(project => project.stack.backend === api.entry)).toBe(false)
  expect(projects.some(project => project.stack.framework === 'vite')).toBe(true)
  await expect(client.livePreview(sid, { kind: 'open', viewport, ...pair, approvedDigest: digest }))
    .rejects.toMatchObject({ code: 'live_denied' })
})

it.each(['Bash(vite *)', 'Bash(python *)'])('rechecks the %s execution rule before either service starts', async rule => {
  const { digest } = await prepare()
  deny(rule)
  await expect(client.livePreview(sid, { kind: 'open', viewport, ...pair, approvedDigest: digest }))
    .rejects.toMatchObject({ code: 'live_denied' })
})

it('ties execution approval to the exact Python app even if both apps share a module', async () => {
  write(api.entry, py('Summit') + '\npreview = FastAPI()')
  const alternate = { ...api, stack: { ...api.stack, app: 'preview' } }
  const { digest, files } = await prepare(api)
  const other = await prepare(alternate)
  expect(other.files).toEqual(files)
  expect(other.digest).not.toBe(digest)
  await expect(client.livePreview(sid, { kind: 'open', viewport, ...alternate, approvedDigest: digest }))
    .rejects.toMatchObject({ code: 'live_changed' })
})

it('refuses injected launcher fields, path traversal and a non-framework entry masquerading as the selected project', async () => {
  for (const stack of [{ ...pair.stack, command: 'npm run dev' }, { ...pair.stack, app: 'app;exit' },
    { ...pair.stack, backend: '../main.py' }, { ...pair.stack, framework: 'custom' }]) {
    await expect(client.livePreview(sid, { kind: 'prepare', entry: pair.entry, stack } as Parameters<AgentClient['livePreview']>[1]))
      .rejects.toMatchObject({ code: 'live_invalid' })
  }
  write('web/about.html', '<title>Info</title>')
  await expect(prepare({ ...pair, entry: 'web/about.html' })).rejects.toMatchObject({ code: 'live_invalid' })
})

function initRepo() {
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  git('config', 'commit.gpgsign', 'false')
}

it.each(['edit', 'delete'])('checks an uncommitted source %s against the pinned development revision before dispatch', async action => {
  initRepo()
  git('add', 'web', 'api')
  git('commit', '-qm', 'Add ticket app')
  const developHead = git('rev-parse', 'HEAD')
  if (action === 'edit') write(api.entry, py('Harbor'))
  else fs.unlinkSync(path.join(cwd, 'web/src/theme.css'))
  const { digest } = await prepare()
  await expect(client.send(sid, 'Update the fare', undefined, undefined, {
    team: 'develop', developHead, liveBase: { ...pair, digest }, visual: pair,
  })).rejects.toMatchObject({ code: 'live_uncommitted' })
  expect(server.live.get(sid)?.busy).toBe(false)
  expect(await client.agents(sid)).toEqual([])
})

it('does not silently remove a paired API when dispatching a framework check', async () => {
  const { digest } = await prepare()
  await expect(client.send(sid, 'Verify price', undefined, undefined, {
    team: 'develop', liveBase: { ...pair, digest },
    visual: { entry: pair.entry, stack: { framework: 'vite', frontend: pair.stack.frontend, backend: '' } },
  })).rejects.toMatchObject({ code: 'visual_invalid' })
})

// Use a real retained Git tree. Its API module and frontend must remain discoverable
// after they disappear from the main checkout.
function keepBranch() {
  initRepo()
  git('commit', '--allow-empty', '-qm', 'seed')
  const branch = 'agent/split-preview'
  git('checkout', '-qb', branch)
  git('add', 'web', 'api')
  git('commit', '-qm', 'Add ticket app')
  const headSha = git('rev-parse', 'HEAD')
  git('checkout', '-q', 'main')
  const toolCallId = 'call-app'
  const tasks = ['service', 'tests'].map(description => ({ description, prompt: 'Develop ' + description }))
  const value = JSON.stringify({ tasks: [
    { id: toolCallId + ':0', status: 'done', branch, headSha, cleaned: true },
    { id: toolCallId + ':1', status: 'interrupted' },
  ] })
  store.append(sid,
    { role: 'assistant', content: [{ type: 'tool-call', toolName: 'Split', input: { tasks }, toolCallId }] },
    { role: 'tool', content: [{ type: 'tool-result', toolName: 'Split', output: { type: 'text', value }, toolCallId }] })
  return { source: { toolCallId, taskId: toolCallId + ':0' }, branch, headSha }
}

it('reads the framework from a pinned Fold commit and invalidates access when its reference moves', async () => {
  const { source, branch, headSha } = keepBranch()
  expect(await list()).toEqual([])
  expect(await list(source)).toContainEqual(pair)
  const before = await prepare(pair, source)
  expect(before).toMatchObject({ revision: headSha, source, files: expect.arrayContaining([api.entry, 'web/src/main.ts']) })
  write(api.entry, py('Harbor'))
  expect((await prepare(pair, source)).digest).toEqual(before.digest)
  git('branch', '-f', branch, 'main')
  await expect(prepare(pair, source)).rejects.toMatchObject({ code: 'live_source' })
})

const launch = it.runIf(process.env.OPENODE_CHROMIUM_PATH && process.env.OPENODE_FRAMEWORK_DEPS)
launch('transforms a Vite module from a Fold commit, clicks into its FastAPI service, and retires a stale view', async () => {
  const { source, branch, headSha } = keepBranch()
  fs.symlinkSync(path.resolve(process.env.OPENODE_FRAMEWORK_DEPS!), path.join(cwd, 'node_modules'), 'junction')
  write(api.entry, py('Harbor'))
  const { digest } = await prepare(pair, source)
  const view = await client.livePreview(sid, { kind: 'open', viewport, ...pair, source, approvedDigest: digest })
  if (view.kind !== 'view') throw new Error('Expected a live Vite page')
  expect(view).toMatchObject({ source, revision: headSha, stack: pair.stack })
  const frame = { kind: 'frame', token: view.token, digest } as const
  const visible = async (title: string) => vi.waitFor(async () => {
    expect(await client.livePreview(sid, frame)).toMatchObject({ title, errors: 0 })
  }, { timeout: 6000 })
  await visible('Tickets')
  await client.livePreview(sid, { ...frame, action: { kind: 'click', x: 40, y: 30 } })
  await visible('Summit 432')
  git('branch', '-f', branch, 'main')
  await expect(client.livePreview(sid, frame)).rejects.toMatchObject({ code: 'live_source' })
  await expect(client.livePreview(sid, frame)).rejects.toMatchObject({ code: 'live_closed' })
}, 60_000)

launch('renders a FastAPI HTML route, blocks POST and revokes the view when the Python source changes', async () => {
  fs.rmSync(path.join(cwd, 'web'), { recursive: true })
  write(api.entry, [
    'from fastapi import FastAPI',
    'from fastapi.responses import HTMLResponse',
    'app = FastAPI()',
    'orders = []',
    '@app.post("/api/order")',
    'def create():',
    '    orders.append("ticket")',
    '@app.get("/api/count")',
    'def count():',
    '    return {"count": len(orders)}',
    '@app.get("/", response_class=HTMLResponse)',
    'def home():',
    '    return """<title>Station Summit</title><button style="width:120px;height:60px">Order</button>',
    '<script>document.querySelector("button").onclick = async () => {',
    '  await fetch("/api/order", {method:"POST"}).catch(() => {})',
    '  const state = await (await fetch("/api/count")).json()',
    '  document.title = "Orders " + state.count',
    '}</script>"""',
  ].join('\n'))
  const { digest } = await prepare(api)
  const view = await client.livePreview(sid, { kind: 'open', viewport, ...api, approvedDigest: digest })
  if (view.kind !== 'view') throw new Error('Expected a live FastAPI page')
  expect(view).toMatchObject({ stack: api.stack, title: 'Station Summit', errors: 0 })
  const frame = { kind: 'frame', token: view.token, digest } as const
  await client.livePreview(sid, { ...frame, action: { kind: 'click', x: 40, y: 30 } })
  await vi.waitFor(async () => expect(await client.livePreview(sid, frame)).toMatchObject({ title: 'Orders 0' }),
    { timeout: 4000 })
  write(api.entry, py('Harbor'))
  await expect(client.livePreview(sid, { ...frame, action: { kind: 'pick', x: 20, y: 20 } }))
    .rejects.toMatchObject({ code: 'live_changed' })
  await expect(client.livePreview(sid, frame)).rejects.toMatchObject({ code: 'live_closed' })
}, 45_000)

launch('displays a FastAPI service without a home page using the live OpenAPI title and paths', async () => {
  write(api.entry, [
    'from fastapi import FastAPI',
    'app = FastAPI(title="Fares & Tickets")',
    '@app.get("/api/quote")',
    'def quote():',
    '    return {"price": 432}',
  ].join('\n'))
  const { digest } = await prepare(api)
  const view = await client.livePreview(sid, { kind: 'open', viewport, ...api, approvedDigest: digest })
  if (view.kind !== 'view') throw new Error('Expected a live OpenAPI overview')
  expect(view).toMatchObject({ stack: api.stack, title: 'Fares & Tickets', errors: 0 })
  const locate = (selector: string) => client.livePreview(sid, {
    kind: 'frame', token: view.token, digest, action: { kind: 'locate', selector },
  })
  expect(await locate('#api-title')).toMatchObject({ target: { label: 'Fares & Tickets' } })
  expect(await locate('code.route')).toMatchObject({ target: { label: '/api/quote' } })
}, 45_000)
