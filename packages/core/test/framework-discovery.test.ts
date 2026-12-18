import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { LiveAsset, LiveStack } from '../src/live-types'
import { discoverLiveFrameworks, frameworkEntry, matchesFrameworkSource, validFrameworkStack } from '../src/tools/framework-discovery'

let cwd: string
const put = (file: string, source: string) => {
  const target = path.join(cwd, file)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, source)
}
beforeEach(() => { cwd = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'ode-discovery-'))) })
afterEach(() => rmSync(cwd, { recursive: true, force: true }))
const allow = () => true
const manifest = (name: string) => JSON.stringify({ dependencies: { [name]: '^3.0.0' } })
const asgi = 'from fastapi import FastAPI\napp = FastAPI()'
const front = { framework: 'vite', frontend: 'web/package.json', backend: '' } as const
const back = { framework: 'fastapi', frontend: '', backend: 'api/src/main.py', app: 'app' } as const
const paired = { ...front, backend: back.backend, app: back.app }
const describeStack = (stack: LiveStack) => ({ entry: frameworkEntry(stack), stack })

describe('read-only stack suggestions', () => {
  it('offers a combined project first, as well as independent app roots, without executing project code', async () => {
    put(front.frontend, JSON.stringify({ devDependencies: { vite: '8' }, scripts: { dev: 'exit 1' } }))
    put('web/index.html', '<script type="module" src="/src/main.ts"></script>')
    put(back.backend, 'raise Exception("not imported")\n' + asgi)
    expect(await discoverLiveFrameworks(cwd, allow)).toEqual([
      { entry: 'web/index.html', stack: paired }, describeStack(front), { entry: back.backend, stack: back },
    ])
  })

  it.each(['app/page.tsx', 'pages/index.js', 'src/app/(home)/page.jsx', 'src/pages/index.tsx'])('handles Next route %s', async route => {
    put('package.json', manifest('next'))
    put(route, 'export default function Page(){return null}')
    expect(await discoverLiveFrameworks(cwd, allow)).toEqual([{
      entry: 'package.json', stack: { framework: 'next', frontend: 'package.json', backend: '' },
    }])
    expect(await discoverLiveFrameworks(cwd, absolute => absolute !== path.join(cwd, route))).toEqual([])
  })

  it('matches top-level ASGI instances, import aliases and multiple apps, skipping comments, strings and local variables', async () => {
    put('应用/backend/api.py', [
      'from fastapi import (', '    HTTPException, FastAPI as Site,', ')',
      'import fastapi as fa', 'main: fa.FastAPI = Site(', '  title="## main",', ')',
      'api = fa.FastAPI()', 'def new_site():', '    local = Site()', '    return local',
      '# comment = Site()', '"""', 'example = Site()', '"""', 'message = "name = Site()"',
    ].join('\n'))
    put('misc.py', 'from other import FastAPI\napp = FastAPI() # fastapi')
    put('tests/test_main.py', asgi)
    put('api/service.py', 'import fastapi\nservice = fastapi.FastAPI()')
    const results = await discoverLiveFrameworks(cwd, allow)
    expect(results.map(x => x.stack.app)).toEqual(['main', 'api', 'service'])
    expect(results[1]!.entry).toBe('应用/backend/api.py')
  })

  it('prefers a nearby service, allowing semicolon imports without treating local variables as apps', async () => {
    put('site/ui/package.json', manifest('vite'))
    put('site/ui/index.html', '<main/>')
    put('elsewhere/api.py', asgi)
    put('site/api.py', 'from fastapi import FastAPI; instance = FastAPI()\nif DEBUG: log(); debug = FastAPI()')
    const results = await discoverLiveFrameworks(cwd, allow)
    expect(results[0]!.stack).toMatchObject({ frontend: 'site/ui/package.json', backend: 'site/api.py', app: 'instance' })
    expect(results.map(x => x.stack.app)).not.toContain('debug')
  })

  it('requires a dependency and a landing page in the same project, ignoring build output and malformed files', async () => {
    put('package.json', '{"scripts":{"dev":"vite && next dev"}}')
    put('index.html', '<main/>')
    put('ui/package.json', manifest('vite'))
    put('ui/dist/index.html', '<main/>')
    put('dashboard/package.json', manifest('next'))
    put('frontend/app/page.jsx', 'export default 0')
    put('oops/package.json', '{ invalid')
    put('apps/server.py', '# from fastapi import FastAPI\napp = FastAPI()')
    for (const ignored of ['node_modules/a', '.next', '.git', '.venv', 'venv', 'dist', 'build', 'out', '__pycache__', 'secrets', 'private'])
      put(ignored + '/app.py', asgi)
    expect(await discoverLiveFrameworks(cwd, allow)).toEqual([])
  })

  it('does not follow aliases, linked files, inaccessible directories or sensitive paths', async () => {
    put('blocked/api.py', asgi)
    put('private/app.py', asgi)
    put('credentials.py', asgi)
    put('api.py', asgi)
    linkSync(path.join(cwd, 'api.py'), path.join(cwd, 'linked.py'))
    if (process.platform !== 'win32') {
      symlinkSync('private', path.join(cwd, 'api'))
      symlinkSync('private/app.py', path.join(cwd, 'service.py'))
    }
    expect(await discoverLiveFrameworks(cwd, abs => abs !== path.join(cwd, 'blocked'))).toEqual([])
  })

  it('reads only pinned, permitted regular blobs, with no checkout fallback', async () => {
    put('disk.py', asgi)
    const files = new Map([[front.frontend, manifest('vite')], ['web/index.html', '<main/>'], [back.backend, asgi],
      ['private/main.py', asgi], ['../outside.py', asgi], ['blocked/api.py', asgi], ['data.json', '1']])
    const reads: string[] = []
    const read = async (f: string) => { reads.push(f); return Buffer.from(files.get(f)!) }
    expect(await discoverLiveFrameworks(cwd, abs => abs !== path.join(cwd, 'blocked'), files.keys(), read))
      .toEqual([paired, front, back].map(describeStack))
    expect(reads.sort()).toEqual([back.backend, 'web/index.html', front.frontend])
    expect(await discoverLiveFrameworks(cwd, allow, files.keys())).toEqual([])
    expect(await discoverLiveFrameworks(cwd, allow, undefined, read)).toEqual([])
  })

  it('rechecks authorization after a blob read and bounds the number of combinations', async () => {
    let revoked = false
    expect(await discoverLiveFrameworks(cwd, () => !revoked, ['app.py'], async () => {
      revoked = true
      return Buffer.from(asgi)
    })).toEqual([])
    for (let i = 0; i < 20; i++) {
      put('web' + i + '/package.json', manifest('vite'))
      put('web' + i + '/index.html', '<main/>')
      put('api' + i + '/app.py', asgi)
    }
    const result = await discoverLiveFrameworks(cwd, allow)
    expect(result).toHaveLength(24)
    expect(result.every(x => validFrameworkStack(x.stack))).toBe(true)
    expect(result).toEqual(await discoverLiveFrameworks(cwd, allow))
  })
})

describe('framework bindings', () => {
  it('rejects command syntax, untrusted directories, extra fields and incomplete pairs', () => {
    for (const stack of [back, front, paired]) expect(validFrameworkStack(stack)).toBe(true)
    for (const bad of [null, {}, [], { ...front, framework: 'shell' }, { ...front, files: [] }, { ...front, command: 'vite' },
      { ...back, app: 'foo()' }, { ...back, app: 'a:b' }, { ...back, app: undefined }, { ...front, app: 'app' },
      { ...back, frontend: 'package.json' }, { ...paired, backend: '' }, { ...paired, backend: 'app;cmd.py' },
      { ...paired, backend: 'api/../app.py' }, { ...paired, backend: '/app.py' }, { ...paired, backend: 'NUL/app.py' },
      { ...front, frontend: 'a/.cache/package.json' }, { ...front, frontend: 'package.json --help' },
      { ...front, frontend: 'node_modules/x/package.json' }, { ...front, frontend: '-script/package.json' },
      { ...front, frontend: './package.json' }, { ...front, frontend: 'web\\package.json' },
      { ...front, frontend: 'dist/package.json' }, { ...front, frontend: 'otherpackage.json' }])
      expect(validFrameworkStack(bad)).toBe(false)
  })

  it('checks the actual approved bytes, rejecting stale manifests, forged app names and missing pages', () => {
    const assets = new Map<string, LiveAsset>()
    const add = (key: string, bytes: string) => assets.set(key, { mime: 'application/octet-stream', bytes: Buffer.from(bytes) })
    add(front.frontend, manifest('vite'))
    add('web/index.html', '<main/>')
    add(back.backend, asgi)
    expect(matchesFrameworkSource(paired, assets)).toBe(true)
    expect(matchesFrameworkSource({ ...paired, app: 'other' }, assets)).toBe(false)
    add(front.frontend, manifest('next'))
    expect(matchesFrameworkSource(paired, assets)).toBe(false)
    const next = { ...paired, framework: 'next' } as const
    expect(matchesFrameworkSource(next, assets)).toBe(false)
    add('web/src/app/page.jsx', 'export default 0')
    expect(matchesFrameworkSource(next, assets)).toBe(true)
    add(back.backend, '# ' + asgi)
    expect(matchesFrameworkSource(next, assets)).toBe(false)
  })
})
