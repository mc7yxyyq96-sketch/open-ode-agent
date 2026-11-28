import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  autoDiagnosticsState,
  autoDiagnosticsOn,
  loadSettings,
  LspPool,
  lspFoundFrom,
  lspStatus,
  saveAutoDiagnostics,
  saveAutoDiagnosticsLevel,
  type LspServerSpec,
} from '../src'

// BL-072c: the Language servers page's data — pool start/stop/restart/details, lspStatus, auto-diagnostics switch

const SERVER = path.join(__dirname, 'fixtures', 'fake-lsp', 'server.mjs')
const spec = (o: Partial<LspServerSpec> = {}): LspServerSpec => ({
  id: 'typescript',
  name: 'fake-lsp',
  extensions: ['.ts'],
  commands: [{ command: process.execPath, args: [SERVER] }],
  install: 'npm i -g fake-lsp',
  fallback: 'npx tsc --noEmit',
  ...o,
})
const missing = spec({
  id: 'rust',
  name: 'rust-analyzer',
  extensions: ['.rs'],
  commands: [{ command: 'definitely-not-installed-xyz', args: [] }],
  install: 'rustup component add rust-analyzer',
})

const pools: LspPool[] = []
const dirs: string[] = []
const tmp = (p: string) => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)))
  dirs.push(d)
  return d
}
const pool = (env: NodeJS.ProcessEnv = {}, specs = [spec(), missing]) => {
  const p = new LspPool({ specs, env: { ...process.env, FAKE_LSP_MODE: '', ...env } })
  pools.push(p)
  return p
}
afterEach(async () => {
  await Promise.all(pools.splice(0).map((p) => p.dispose()))
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('LspPool controls (BL-072c)', () => {
  it('start → details → restart (new pid) → stop', async () => {
    const dir = tmp('lsps-a-')
    const p = pool()
    expect(p.details().running).toEqual([])
    const h = await p.start('typescript', dir)
    expect('client' in h).toBe(true)
    const d1 = p.details()
    expect(d1.running).toHaveLength(1)
    expect(d1.running[0]).toMatchObject({ id: 'typescript', name: 'fake-lsp', root: dir, openFiles: 0, errors: 0, warnings: 0 })
    expect(d1.running[0]!.pid).toBeGreaterThan(0)
    expect(d1.idleMs).toBe(10 * 60_000)
    const pid1 = d1.running[0]!.pid
    // the same server is reused
    const again = await p.start('typescript', dir)
    expect('client' in again && 'client' in h && again.client === h.client).toBe(true)
    await p.restart('typescript', dir)
    const d2 = p.details()
    expect(d2.running).toHaveLength(1)
    expect(d2.running[0]!.pid).not.toBe(pid1)
    expect(await p.stop({ id: 'typescript', root: dir })).toBe(1)
    expect(p.details().running).toEqual([])
    expect(await p.stop()).toBe(0)
  })

  it('stop by folder leaves other folders running; stop() stops all', async () => {
    const a = tmp('lsps-b1-')
    const b = tmp('lsps-b2-')
    const p = pool()
    await p.start('typescript', a)
    await p.start('typescript', b)
    expect(p.details().running).toHaveLength(2)
    expect(await p.stop({ root: a })).toBe(1)
    expect(p.details().running.map((r) => r.root)).toEqual([b])
    expect(await p.stop()).toBe(1)
  })

  it('a failed start shows under failed, and Start retries it', async () => {
    const dir = tmp('lsps-c-')
    const p = pool({ FAKE_LSP_MODE: 'crash' })
    // not installed isn't a failure (the page shows it as Not installed)
    const m = await p.start('rust', dir)
    expect('missing' in m && m.missing).toBe(true)
    expect(p.details().failed).toEqual([])
    const h = await p.start('typescript', dir)
    expect('error' in h).toBe(true)
    const f = p.details().failed
    expect(f).toHaveLength(1)
    expect(f[0]).toMatchObject({ id: 'typescript', root: dir })
    expect(f[0]!.error).toMatch(/failed to start/)
    // a minute later it is no longer listed
    expect(p.details(Date.now() + 61_000).failed).toEqual([])
    expect('error' in (await p.start('nope', dir))).toBe(true)
    // stop forgets failures
    await p.stop({ root: dir })
    expect(p.details().failed).toEqual([])
  })

  it('counts errors and warnings from published diagnostics', async () => {
    const dir = tmp('lsps-d-')
    fs.writeFileSync(path.join(dir, 'a.ts'), "const x: number = 'a' // ERROR: bad\nconst y = 1 // WARN: unused\n")
    const p = pool()
    const h = await p.forFile(path.join(dir, 'a.ts'), dir)
    if (!('client' in h)) throw new Error(h.error)
    await h.client.diagnostics([path.join(dir, 'a.ts')])
    const r = p.details().running[0]!
    expect(r.openFiles).toBe(1)
    expect(r.errors).toBe(1)
    expect(r.warnings).toBe(1)
  })
})

describe('lspStatus (BL-072c)', () => {
  it('lists found / missing / off servers and where a binary came from', () => {
    const dir = tmp('lsps-e-')
    const home = tmp('lsps-e-home-')
    const p = pool()
    const s = lspStatus({ pool: p, cwd: dir, home, env: { PATH: process.env.PATH } })
    expect(s.cwd).toBe(dir)
    expect(s.servers.find((x) => x.id === 'typescript')).toMatchObject({ state: 'found', command: process.execPath, from: 'path' })
    expect(s.servers.find((x) => x.id === 'rust')).toMatchObject({ state: 'missing', install: 'rustup component add rust-analyzer' })
    expect(s.allOff).toBe(false)
    expect(s.autoDiagnostics).toEqual({ on: true, source: 'default', level: 'errors', levelSource: 'default' })
    const off = lspStatus({ pool: p, cwd: dir, home, env: { PATH: process.env.PATH, ODE_LSP: 'off' } })
    expect(off.allOff).toBe(true)
    expect(off.servers.every((x) => x.state === 'off')).toBe(true)
    const one = lspStatus({ pool: p, cwd: dir, home, env: { PATH: process.env.PATH, ODE_LSP_RUST: `${process.execPath} ${SERVER}` } })
    expect(one.servers.find((x) => x.id === 'rust')).toMatchObject({ state: 'found', from: 'override' })
    expect(lspFoundFrom(spec(), '/x/node_modules/.bin/tsserver', {})).toBe('project')
  })

  it('puts this folder first among running servers', async () => {
    const a = tmp('lsps-f1-')
    const b = tmp('lsps-f2-')
    const p = pool()
    await p.start('typescript', a)
    await new Promise((r) => setTimeout(r, 5))
    await p.start('typescript', b)
    expect(lspStatus({ pool: p, cwd: b, home: a }).running.map((r) => r.root)).toEqual([b, a])
    expect(lspStatus({ pool: p, cwd: a, home: a }).running.map((r) => r.root)).toEqual([a, b])
    const r = lspStatus({ pool: p, cwd: a, home: a }).running[0]!
    expect(new Date(r.startedAt).getTime()).toBeGreaterThan(0)
  })
})

describe('auto-diagnostics switch (BL-072c)', () => {
  it('env beats project beats user; the switch saves to the user file and keeps other keys', () => {
    const home = tmp('lsps-g-home-')
    const dir = tmp('lsps-g-')
    fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ model: 'x' }))
    expect(autoDiagnosticsState(dir, home, {})).toEqual({ on: true, source: 'default', level: 'errors', levelSource: 'default' })
    saveAutoDiagnostics(home, false)
    expect(autoDiagnosticsState(dir, home, {})).toMatchObject({ on: false, source: 'user', user: false })
    expect(autoDiagnosticsOn(loadSettings(dir, home), {})).toBe(false)
    saveAutoDiagnostics(home, true)
    const saved = JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))
    expect(saved).toEqual({ model: 'x', autoDiagnostics: true })
    expect(autoDiagnosticsState(dir, home, {})).toMatchObject({ on: true, source: 'user', user: true })
    // matches what sessions actually use
    expect(autoDiagnosticsOn(loadSettings(dir, home), {})).toBe(true)
    fs.mkdirSync(path.join(dir, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.ode', 'settings.json'), JSON.stringify({ autoDiagnostics: false }))
    expect(autoDiagnosticsState(dir, home, {})).toMatchObject({
      on: false,
      source: 'project',
      user: true,
      file: path.join(dir, '.ode', 'settings.json'),
    })
    expect(autoDiagnosticsOn(loadSettings(dir, home), {})).toBe(false)
    fs.writeFileSync(path.join(dir, '.ode', 'settings.local.json'), JSON.stringify({ autoDiagnostics: true }))
    expect(autoDiagnosticsState(dir, home, {})).toMatchObject({
      on: true,
      source: 'project',
      file: path.join(dir, '.ode', 'settings.local.json'),
    })
    expect(autoDiagnosticsState(dir, home, { ODE_AUTO_DIAGNOSTICS: '0' })).toMatchObject({ on: false, source: 'env', user: true })
    // home as the folder: the user file isn't counted as a project file
    expect(autoDiagnosticsState(home, home, {})).toMatchObject({ on: true, source: 'user', user: true })
  })

  it('refuses a settings file that is not an object', () => {
    const home = tmp('lsps-h-home-')
    fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), '[1]')
    expect(() => saveAutoDiagnostics(home, true)).toThrow(/not a JSON object/)
    expect(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8')).toBe('[1]')
  })
})

describe('auto-diagnostics level (BL-072e)', () => {
  it('env beats project beats user; saving keeps other keys', () => {
    const home = tmp('lsps-l-home-')
    const dir = tmp('lsps-l-')
    fs.mkdirSync(path.join(home, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(home, '.ode', 'settings.json'), JSON.stringify({ autoDiagnostics: true }))
    expect(autoDiagnosticsState(dir, home, {})).toMatchObject({ level: 'errors', levelSource: 'default' })
    saveAutoDiagnosticsLevel(home, 'warnings')
    expect(JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))).toEqual({ autoDiagnostics: true, autoDiagnosticsLevel: 'warnings' })
    expect(autoDiagnosticsState(dir, home, {})).toMatchObject({ on: true, level: 'warnings', levelSource: 'user', userLevel: 'warnings' })
    fs.mkdirSync(path.join(dir, '.ode'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.ode', 'settings.json'), JSON.stringify({ autoDiagnosticsLevel: 'errors' }))
    expect(autoDiagnosticsState(dir, home, {})).toMatchObject({
      level: 'errors',
      levelSource: 'project',
      userLevel: 'warnings',
      levelFile: path.join(dir, '.ode', 'settings.json'),
    })
    expect(autoDiagnosticsState(dir, home, { ODE_AUTO_DIAGNOSTICS_LEVEL: 'warnings' })).toMatchObject({ level: 'warnings', levelSource: 'env' })
    // a level saved while auto-diagnostics is off is kept and shown
    expect(autoDiagnosticsState(dir, home, { ODE_AUTO_DIAGNOSTICS: '0' })).toMatchObject({ on: false, level: 'errors', levelSource: 'project' })
  })
})
