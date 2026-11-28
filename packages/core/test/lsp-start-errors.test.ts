import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LspPool, lspStatus, lspStderrLog, lspStderrSummary, type LspServerSpec } from '../src'

// BL-256: a failed language server start says why in one line (not the runtime footer) and keeps its stderr for "Show output"

const NODE_MISSING = `node:internal/modules/cjs/loader:1228
  throw err;
  ^

Error: Cannot find module '/home/u/missing-pyright.mjs'
    at Module._resolveFilename (node:internal/modules/cjs/loader:1225:15)
    at Module._load (node:internal/modules/cjs/loader:1051:27)
    at node:internal/main/run_main_module:28:49 {
  code: 'MODULE_NOT_FOUND',
  requireStack: []
}

Node.js v24.22.1
`
const PY_TRACE = `Traceback (most recent call last):
  File "/usr/bin/pylsp", line 5, in <module>
    from pylsp.__main__ import main
  File "/usr/lib/python3/pylsp/__main__.py", line 12, in <module>
    import ujson as json
ModuleNotFoundError: No module named 'ujson'
`

describe('lspStderrSummary (BL-256)', () => {
  it('picks the Node error line, not "Node.js v24" or "}"', () => {
    expect(lspStderrSummary(NODE_MISSING)).toBe("Error: Cannot find module '/home/u/missing-pyright.mjs'")
  })
  it('picks the last line of a Python traceback', () => {
    expect(lspStderrSummary(PY_TRACE)).toBe("ModuleNotFoundError: No module named 'ujson'")
  })
  it('falls back to the last meaningful lines and caps the length', () => {
    expect(lspStderrSummary('starting up\nloading config\nbye\n')).toBe('starting up loading config bye')
    expect(lspStderrSummary('')).toBe('')
    expect(lspStderrSummary('}\n\nNode.js v22.1.0\n')).toBe('')
    const long = lspStderrSummary('error: ' + 'x'.repeat(500))
    expect(long.length).toBe(300)
    expect(long.endsWith('…')).toBe(true)
  })
  it('keeps the last 40 lines for the log', () => {
    const many = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n') + '\n\n'
    const log = lspStderrLog(many)
    expect(log.split('\n')).toHaveLength(40)
    expect(log.startsWith('line 21')).toBe(true)
    expect(log.endsWith('line 60')).toBe(true)
    expect(lspStderrLog('\n\n')).toBe('')
  })
})

const dirs: string[] = []
const pools: LspPool[] = []
afterEach(async () => {
  await Promise.all(pools.splice(0).map((p) => p.dispose()))
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('failed starts keep their stderr (BL-256)', () => {
  it('a server that dies on start: one-line reason, log in details() and lspStatus, args listed', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-err-')))
    dirs.push(dir)
    const missing = path.join(dir, 'missing-server.mjs')
    const spec: LspServerSpec = {
      id: 'python',
      name: 'pyright',
      extensions: ['.py'],
      commands: [{ command: process.execPath, args: [missing, '--stdio'] }],
      install: 'npm i -g pyright',
    }
    const p = new LspPool({ specs: [spec], env: { ...process.env } })
    pools.push(p)
    const h = await p.start('python', dir)
    expect('error' in h && h.error).toMatch(/^pyright failed to start: pyright exited \(1\): Error: Cannot find module '.*missing-server\.mjs'$/)
    const f = p.details().failed[0]!
    expect(f.log).toContain('Cannot find module')
    expect(f.log).toContain('Node.js v')
    const s = lspStatus({ pool: p, cwd: dir, home: dir, env: { PATH: process.env.PATH } })
    expect(s.failed[0]!.log).toBe(f.log)
    expect(s.servers[0]).toMatchObject({ state: 'found', command: process.execPath, args: [missing, '--stdio'] })
  })

  it('a command that cannot be spawned has no log', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-err2-')))
    dirs.push(dir)
    const bad = path.join(dir, 'not-executable')
    fs.writeFileSync(bad, 'nothing')
    const spec: LspServerSpec = { id: 'go', name: 'gopls', extensions: ['.go'], commands: [{ command: bad, args: [] }], install: 'go install gopls' }
    const p = new LspPool({ specs: [spec], env: { ...process.env, ODE_LSP_GO: bad } })
    pools.push(p)
    const h = await p.start('go', dir)
    expect('error' in h).toBe(true)
    const f = p.details().failed[0]!
    expect(f.error).toMatch(/gopls failed to start/)
    expect(f.log).toBeUndefined()
  })
})
