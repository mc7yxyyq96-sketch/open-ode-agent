import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { LiveAsset, LiveProject, LiveStack } from '../src/live-types'
import { frameworkEntry } from '../src/tools/framework-discovery'
import { startFrameworkStack } from '../src/tools/framework-runtime'

let root: string
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'ode-tests-runtime-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

const api: LiveStack = { framework: 'fastapi', frontend: '', backend: 'service/main.py', app: 'app' }
const vite: LiveStack = { ...api, frontend: 'web/package.json', framework: 'vite' }
const next: LiveStack = { ...vite, framework: 'next' }
const server = [
  'from fastapi import FastAPI, Request',
  'from fastapi.responses import RedirectResponse',
  'import os',
  'app = FastAPI()',
  '@app.get("/api/fare")',
  'def fare(request: Request):',
  '    return {"price": 432, "port":request.url.port, "cwd":os.getcwd(), "has_path": "npm" in os.environ.get("PATH",""),',
  '            "internal_header": "x-ode-proof" in request.headers, "inherited":"ODE_PEER" in os.environ}',
  '@app.get("/api/go")',
  'def go(): return RedirectResponse("/api/fare")',
].join('\n')

function asset(text: string): LiveAsset {
  return { bytes: Buffer.from(text), mime: 'application/octet-stream' }
}

function snapshot(stack: LiveStack, py = server): LiveProject {
  const assets = new Map<string, LiveAsset>([['service/main.py', asset(py)]])
  if (stack.frontend) {
    assets.set(stack.frontend, asset(JSON.stringify({
      name: 'local-preview', private: true, dependencies: { [stack.framework!]: '*' },
      scripts: { build: 'exit 3', dev: 'exit 3', start: 'exit 3', postinstall: 'exit 3' },
    })))
    if (stack.framework === 'vite') {
      assets.set('web/index.html', asset('<!doctype html><title>Bay</title><script type="module" src="/app.ts"></script>'))
      assets.set('web/app.ts', asset('const fare: number = 432; document.title = "Cost " + fare'))
    } else {
      assets.set('web/pages/index.jsx', asset([
        'export default function Page({amount}) {return <h1>Ticket {amount}</h1>}',
        'export async function getServerSideProps() {',
        '  const url = process.env.API_ORIGIN + "/api/fare"',
        '  const payload = await (await fetch(url)).json()',
        '  return {props:{amount:payload.price}}',
        '}',
      ].join('\n')))
    }
  }
  return { entry: frameworkEntry(stack), stack, digest: '1'.repeat(64), assets, current: async () => true, frameworkRoot: root }
}

const deps = process.env.OPENODE_FRAMEWORK_DEPS
const launch = it.runIf(!!deps)
function installed() {
  symlinkSync(path.resolve(deps!), path.join(root, 'node_modules'), 'junction')
}

describe('disposable framework services', () => {
  it('fails closed for changed sources, wrong framework, an unapproved app, or a blocked network', async () => {
    await expect(startFrameworkStack(snapshot(vite), next)).rejects.toThrow()
    await expect(startFrameworkStack(snapshot(api), { ...api, app: 'unknown' })).rejects.toThrow()
    await expect(startFrameworkStack({ ...snapshot(api), current: async () => false }, api)).rejects.toThrow()
    await expect(startFrameworkStack(snapshot(api), api, undefined, { mode: 'read-only', network: false, writableRoots: [] })).rejects.toThrow()
    await expect(startFrameworkStack(snapshot(api), api, AbortSignal.abort())).rejects.toThrow()
  })

  it('requires installed dependencies and ignores package scripts', async () => {
    for (const stack of [next, vite]) {
      await expect(startFrameworkStack(snapshot(stack), stack)).rejects.toThrow()
      expect(readdirSync(root)).toEqual([])
    }
  })

  it('rejects traversal and hidden files before executing any framework code', async () => {
    for (const path of ['../main.py', 'web/.env', 'web/node_modules/other/index.js', 'C:\\test.txt', 'web/.ode-server.mjs']) {
      const source = snapshot(api)
      source.assets.set(path, asset('ignored'))
      await expect(startFrameworkStack(source, api)).rejects.toThrow()
    }
  })

  launch('uses independent authenticated loopback services and removes their folders on abort and close', async () => {
    const stop = new AbortController()
    const services = await Promise.all([stop.signal, undefined].map(signal => startFrameworkStack(snapshot(api), api, signal)))
    const dirs: string[] = []
    try {
      const ports = new Set<number>()
      for (const pair of services) {
        const reply = await pair.read('/api/fare')
        const data = JSON.parse(reply!.bytes.toString())
        expect(data).toMatchObject({ price: 432, inherited: false, has_path: false, internal_header: false })
        ports.add(data.port)
        dirs.push(data.cwd)
        expect(existsSync(data.cwd)).toBe(true)
        const response = await fetch('http://127.0.0.1:' + data.port + '/api/fare')
        expect(response.status).toBe(403)
        for (const name of ['/api/go', '//test', '/%2e%2e', '/service/main.py', '/package.json', '/node_modules/vite']) {
          expect(await pair.read(name)).toBeUndefined()
        }
        expect(JSON.parse((await pair.read('/'))!.bytes.toString()).paths['/api/fare']).toBeDefined()
      }
      expect(ports.size).toBe(2)
      expect(new Set(dirs).size).toBe(2)
      stop.abort()
      expect(services[0].alive()).toBe(false)
      expect(services[1].alive()).toBe(true)
    } finally { await Promise.all(services.map(pair => pair.close())) }
    for (const dir of dirs) expect(existsSync(dir)).toBe(false)
  })

  launch('supports a root JSON service that disabled OpenAPI', async () => {
    const code = 'from fastapi import FastAPI\napp = FastAPI(openapi_url=None)\n@app.get("/")\ndef index(): return {"city":"Osaka"}'
    const pair = await startFrameworkStack(snapshot(api, code), api)
    try {
      expect(JSON.parse((await pair.read('/'))!.bytes.toString())).toEqual({ city: 'Osaka' })
    } finally { await pair.close() }
  })

  launch('builds Vite TypeScript and serves the bundled asset without HMR', async () => {
    installed()
    const pair = await startFrameworkStack(snapshot(vite), vite)
    try {
      const html = (await pair.read('/'))!.bytes.toString()
      expect(html).not.toContain('/@vite')
      const src = /src="([^"]+\.js)"/.exec(html)![1]
      expect((await pair.read(src))!.bytes.toString()).toContain('Cost')
      expect(JSON.parse((await pair.read('/api/fare'))!.bytes.toString()).price).toBe(432)
    } finally { await pair.close() }
    expect(readdirSync(root)).toEqual(['node_modules'])
  }, 95_000)

  launch('serves a compiled Next page with a server-side FastAPI request and real hydration chunks', async () => {
    installed()
    const pair = await startFrameworkStack(snapshot(next), next)
    try {
      const html = (await pair.read('/'))!.bytes.toString()
      expect(html).toContain('Ticket')
      expect(html).toContain('432')
      const chunks = Array.from(html.matchAll(/src="(\/_next\/static\/chunks\/[^"]+\.js)"/g), m => m[1])
      expect(chunks.length).toBeGreaterThan(1)
      for (const name of chunks) expect((await pair.read(name))?.mime).toMatch(/javascript/)
    } finally { await pair.close() }
    expect(readdirSync(root)).toEqual(['node_modules'])
  }, 110_000)
})
