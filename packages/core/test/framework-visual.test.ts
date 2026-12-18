import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LiveAsset, LiveProject, LiveStack, VisualSpec } from '../src/live-types'
import { frameworkResource } from '../src/tools/framework-response'
import { discoverLiveFrameworks } from '../src/tools/framework-discovery'
import { liveStackCommands } from '../src/tools/live-stack'
import { validVisualSpec } from '../src/tools/visual-audit'
import { inspectVisualProject, loadVisualProject } from '../src/tools/visual-project'

const backend = 'api/main.py'
const vite: LiveStack = { framework: 'vite', frontend: 'vite/package.json', backend, app: 'app' }
const next: LiveStack = { ...vite, framework: 'next', frontend: 'next/package.json' }
const api: LiveStack = { framework: 'fastapi', frontend: '', backend, app: 'app' }
const entry = 'vite/index.html'
const example = fileURLToPath(new URL('../../../examples/fold-frameworks/', import.meta.url))
let cwd: string
beforeEach(async () => {
  cwd = await mkdtemp(path.join(os.tmpdir(), 'fold-frameworks-'))
  await cp(example, cwd, { recursive: true, filter: f => !['node_modules', '.venv', '__pycache__', '.next'].includes(path.basename(f)) })
})
afterEach(async () => { await rm(cwd, { recursive: true, force: true }) })

it('detects the React project with JSX keys but rejects sensitive source text', async () => {
  const list = () => discoverLiveFrameworks(cwd, () => true)
  expect(await list()).toContainEqual({ entry: next.frontend, stack: next })
  await writeFile(path.join(cwd, 'next/pages/index.jsx'), 'API_TOKEN=not_a_real_key\nexport default function A(){return <p key={x}/>}')
  expect((await list()).some(f => f.stack.framework === 'next')).toBe(false)
  await expect(loadVisualProject(cwd, { entry: next.frontend, stack: next }, () => true)).rejects.toThrow()
})

it('requires the matching framework, entry, app and approval target for every visual check', async () => {
  expect(validVisualSpec({ entry: next.frontend, stack: next })).toBe(true)
  expect(validVisualSpec({ entry: backend, stack: api })).toBe(true)
  expect(validVisualSpec({ entry: backend })).toBe(false)
  expect(validVisualSpec({ entry, stack: next })).toBe(false)
  expect(validVisualSpec({ entry: next.frontend, stack: { ...next, app: 'app --reload' } })).toBe(false)
  expect(liveStackCommands(api)).toEqual(['python -I -B -m uvicorn main:app --host 127.0.0.1 --port 0 --app-dir api'])
  expect(liveStackCommands(vite).map(s => s.split(' ')[0])).toEqual(['python', 'vite', 'vite'])
  expect(liveStackCommands(next).map(s => s.split(' ')[0])).toEqual(['python', 'next', 'next'])
  const project = await loadVisualProject(cwd, { entry, stack: vite }, () => true)
  await expect(inspectVisualProject(cwd, project, { entry, stack: { ...vite, app: 'other' } })).rejects.toThrow()
  await expect(loadVisualProject(cwd, { entry, stack: { ...vite, app: 'other' } }, () => true)).rejects.toThrow()
})

it('checks the whole selected source set, including new files and edits to server code', async () => {
  const snapshot = () => loadVisualProject(cwd, { entry, stack: vite }, () => true)
  const first = await snapshot()
  expect([...first.assets.keys()].every(f => f.startsWith('vite/') || f === backend)).toBe(true)
  await writeFile(path.join(cwd, 'api/.env'), 'unused')
  await writeFile(path.join(cwd, 'next/pages/hidden.js'), 'ignored')
  expect(await first.current()).toBe(true)
  await mkdir(path.join(cwd, 'vite/src'), { recursive: true })
  await writeFile(path.join(cwd, 'vite/src/theme.css'), 'body{color:blue}')
  expect(await first.current()).toBe(false)
  const second = await snapshot()
  expect(second.digest).not.toBe(first.digest)
  await writeFile(path.join(cwd, backend), 'from fastapi import FastAPI\napp = FastAPI()\n')
  expect(await second.current()).toBe(false)
  expect((await snapshot()).digest).not.toBe(second.digest)
})

it('renders only escaped API descriptions and forbids arbitrary assets or non-local destinations', async () => {
  const read = vi.fn(async (): Promise<LiveAsset> => ({ mime: 'application/json',
    bytes: Buffer.from(JSON.stringify({ openapi: '3.1.0', info: { title: '<script>bad</script>' }, paths: {
      '/api/x': { post: { summary: '<img src=x>' } },
    } })) }))
  const project = { stack: api, readStack: read } as unknown as LiveProject
  const serve = (url: string, type: string) => frameworkResource(project, new URL(url, 'https://preview.invalid'), type)
  const html = (await serve('/', 'Document'))!.bytes.toString()
  expect(html).toContain('&lt;script&gt;')
  expect(html).not.toContain('<img')
  expect(html).toContain('/api/x')
  for (const url of ['https://outside.invalid/', '/.env', '/node_modules/a.js', '/@fs/src.js', '/api/run.js', '/a%2fb.js', '/package.json', '/main.py'])
    expect(await serve(url, 'Script')).toBeUndefined()
  expect(read).toHaveBeenCalledTimes(1)
  read.mockResolvedValueOnce({ bytes: Buffer.from('{"name":"<script>"}'), mime: 'application/json' })
  const json = (await serve('/', 'Document'))!.bytes.toString()
  expect(json).toContain('id="api-response"')
  expect(json).toContain('&lt;script&gt;')
})

// Opt in on machines with Vite, Next, React and FastAPI already installed.
// Do not install anything from a test process or relax browser isolation.
const installed = process.env.OPENODE_FRAMEWORK_DEPS
it.runIf(installed && process.env.OPENODE_CHROMIUM_PATH).each([vite, next])(
  'builds $framework with FastAPI and verifies a quote from both browser sizes', async stack => {
    const spec: VisualSpec = { entry: stack.framework === 'vite' ? entry : next.frontend, stack,
      clicks: ['#qty24', '#quote'], expect: { selector: '#total', text: '¥308.00' } }
    const project = await loadVisualProject(cwd, spec, () => true)
    project.frameworkRoot = path.dirname(path.resolve(installed!))
    const result = await inspectVisualProject(cwd, project, spec)
    expect(result).toMatchObject({ passed: true, digest: project.digest, screens: [
      { width: 1024, steps: 2, issues: [] }, { width: 390, steps: 2, issues: [] },
    ] })
  }, 170_000)
