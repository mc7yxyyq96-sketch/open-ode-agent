import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LspPool, type LspServerSpec } from '@ode/core'
import { startServer, type RunningServer } from '@ode/server'
import { AgentClient, ApiError } from '../src'

// BL-072c: GET /api/lsp, POST /api/lsp/start|restart|stop, PUT /api/lsp/settings

const SERVER = path.resolve(__dirname, '../../core/test/fixtures/fake-lsp/server.mjs')
const spec: LspServerSpec = {
  id: 'typescript',
  name: 'fake-lsp',
  extensions: ['.ts'],
  commands: [{ command: process.execPath, args: [SERVER] }],
  install: 'npm i -g fake-lsp',
}
const servers: RunningServer[] = []
const pools: LspPool[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
  await Promise.all(pools.splice(0).map((p) => p.dispose()))
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})
const tmp = (p: string) => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)))
  dirs.push(d)
  return d
}
async function boot(home: string, env: NodeJS.ProcessEnv = {}) {
  const lspPool = new LspPool({ specs: [spec], env: { ...process.env, FAKE_LSP_MODE: '' } })
  pools.push(lspPool)
  const s = await startServer({
    home,
    lspPool,
    env: { ...process.env, ODE_AUTO_DIAGNOSTICS: '', ...env, ODE_MOCK_SCRIPT: 'inline' },
    modelOptions: { mockScript: { turns: [] } as any },
    heartbeatMs: 50,
  })
  servers.push(s)
  return new AgentClient(s.url, s.token)
}

describe('language servers over the API (BL-072c)', () => {
  it('status → start → restart → stop, and the auto-diagnostics switch', async () => {
    const home = tmp('lsp-api-home-')
    const dir = tmp('lsp-api-repo-')
    const c = await boot(home)
    const s0 = await c.lspStatus(dir)
    expect(s0.cwd).toBe(dir)
    expect(s0.servers).toEqual([expect.objectContaining({ id: 'typescript', state: 'found', from: 'path' })])
    expect(s0.running).toEqual([])
    expect(s0.autoDiagnostics).toEqual({ on: true, source: 'default', level: 'errors', levelSource: 'default' })

    const a = await c.lspAction('start', { id: 'typescript', root: dir })
    expect(a.ok).toBe(true)
    expect(a.status.running).toEqual([expect.objectContaining({ id: 'typescript', root: dir, openFiles: 0 })])
    const pid = a.status.running[0]!.pid
    const r = await c.lspAction('restart', { id: 'typescript', root: dir, cwd: dir })
    expect(r.ok).toBe(true)
    expect(r.status.running[0]!.pid).not.toBe(pid)
    const st = await c.lspAction('stop', { cwd: dir })
    expect(st).toMatchObject({ ok: true, stopped: 1 })
    expect(st.status.running).toEqual([])

    const on = await c.setAutoDiagnostics(true, dir)
    expect(on.autoDiagnostics).toMatchObject({ on: true, source: 'user', user: true })
    expect(JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8')).autoDiagnostics).toBe(true)
    const off = await c.setAutoDiagnostics(false)
    expect(off.autoDiagnostics).toMatchObject({ on: false, source: 'user', user: false })
    // BL-072e: errors only / errors and warnings
    const lv = await c.setAutoDiagnosticsLevel('warnings', dir)
    expect(lv.autoDiagnostics).toMatchObject({ on: false, level: 'warnings', levelSource: 'user', userLevel: 'warnings' })
    expect(JSON.parse(fs.readFileSync(path.join(home, '.ode', 'settings.json'), 'utf8'))).toMatchObject({ autoDiagnostics: false, autoDiagnosticsLevel: 'warnings' })
    await expect(c.setAutoDiagnosticsLevel('loud' as any)).rejects.toThrow(/'errors' or 'warnings'/)
  })

  it('rejects bad input', async () => {
    const home = tmp('lsp-api-home2-')
    const c = await boot(home, { ODE_AUTO_DIAGNOSTICS: '1' })
    await expect(c.lspStatus('relative/dir')).rejects.toBeInstanceOf(ApiError)
    await expect(c.lspAction('start', { id: 'cobol', root: home })).rejects.toThrow(/unknown language server/)
    await expect(c.lspAction('start', { id: 'typescript', root: path.join(home, 'nope') })).rejects.toThrow(/not a directory/)
    await expect(c.setAutoDiagnostics('yes' as any)).rejects.toThrow(/true or false/)
    // env decides; the page shows that
    expect((await c.lspStatus(home)).autoDiagnostics).toMatchObject({ on: true, source: 'env' })
  })
})
