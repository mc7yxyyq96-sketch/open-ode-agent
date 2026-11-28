import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  autoDiagnosticsLevel,
  autoDiagnosticsLevelFromEnv,
  LSP_SERVERS,
  createSession,
  diagnosticsAfterEdit,
  loadSettings,
  LspPool,
  ScriptedMockModel,
  type LspServerSpec,
  type ToolContext,
} from '../src'

// BL-072e: warnings level, per-step batching, per-server wait budgets
const SERVER = path.join(__dirname, 'fixtures', 'fake-lsp', 'server.mjs')
const spec = (o: Partial<LspServerSpec> = {}): LspServerSpec => ({
  id: 'typescript', name: 'fake-lsp', extensions: ['.ts'], commands: [{ command: process.execPath, args: [SERVER] }], install: 'npm i -g fake-lsp', fallback: 'npx tsc --noEmit', ...o,
})
let dir: string
let pools: LspPool[] = []
const w = (n: string, s: string) => { fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true }); fs.writeFileSync(path.join(dir, n), s) }
const r = (n: string) => fs.readFileSync(path.join(dir, n), 'utf8')
function poolWith(o: { mode?: string; specs?: LspServerSpec[] } = {}) {
  const pool = new LspPool({ specs: o.specs ?? [spec()], env: { ...process.env, FAKE_LSP_MODE: o.mode ?? '', FAKE_LSP_ROOT: '' } })
  pools.push(pool)
  return pool
}
const ctxWith = (o: { mode?: string; specs?: LspServerSpec[] } = {}): ToolContext => ({ cwd: dir, readFiles: new Set(), lsp: poolWith(o) })

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-diaglevel-')))
  w('src/price.ts', 'export function applyDiscount(total: number) {\n  return total * 0.9\n}\n')
  w('src/cart.ts', "import { applyDiscount } from './price'\nexport const t = applyDiscount(10)\n")
})
afterEach(async () => {
  await Promise.all(pools.map((p) => p.dispose()))
  pools = []
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('warnings level (BL-072e)', () => {
  it('errors only by default; warnings level lists new warnings after the errors', async () => {
    const cart = path.join(dir, 'src/cart.ts')
    const ctx = ctxWith()
    expect(await diagnosticsAfterEdit(ctx, [cart], { level: 'warnings' })).toBeUndefined()
    w('src/cart.ts', r('src/cart.ts') + 'const a = 1 // WARN: a is never used\n')
    expect(await diagnosticsAfterEdit(ctx, [cart])).toBeUndefined()
    // the next look at warnings level still knows the unused warning was already there
    w('src/cart.ts', r('src/cart.ts') + 'const b = 2 // WARN: b is never used\nconst c: number = 1 // ERROR: boom\n')
    const out = await diagnosticsAfterEdit(ctx, [cart], { level: 'warnings' })
    expect(out).toMatch(/^\[Diagnostics after this edit \(fake-lsp\): 1 new error, 1 new warning \(1 more was already there before\)\]\nsrc\/cart\.ts\n/)
    const rows = out!.split('\n').filter((l) => /^ {2}\d+:\d+ {2}/.test(l))
    expect(rows[0]).toMatch(/^ {2}5:\d+ {2}error 1234 {2}boom/)
    expect(rows[1]).toMatch(/^ {2}4:\d+ {2}warning 1234 {2}b is never used/)
    expect(out).not.toContain('a is never used')
  })
  it('reports a warnings-only edit and caps the list per file', async () => {
    const cart = path.join(dir, 'src/cart.ts')
    const ctx = ctxWith()
    await diagnosticsAfterEdit(ctx, [cart], { level: 'warnings' })
    w('src/cart.ts', r('src/cart.ts') + Array.from({ length: 9 }, (_, i) => `const v${i} = ${i} // WARN: v${i} is never used\n`).join(''))
    const out = await diagnosticsAfterEdit(ctx, [cart], { level: 'warnings' })
    expect(out).toMatch(/^\[Diagnostics after this edit \(fake-lsp\): 9 new warnings\]/)
    expect(out!.match(/ warning 1234 /g)).toHaveLength(6)
    expect(out).toContain('… 3 more warnings (run Diagnostics)')
  })
  it('names the batch in the header', async () => {
    const cart = path.join(dir, 'src/cart.ts')
    const ctx = ctxWith()
    await diagnosticsAfterEdit(ctx, [cart])
    w('src/cart.ts', r('src/cart.ts') + 'const c: number = 1 // ERROR: boom\n')
    expect(await diagnosticsAfterEdit(ctx, [cart], { earlier: 1 })).toMatch(/^\[Diagnostics after this edit and the one before it in this step \(fake-lsp\): 1 new error\]/)
    w('src/cart.ts', r('src/cart.ts') + 'const d: number = 1 // ERROR: boom2\n')
    expect(await diagnosticsAfterEdit(ctx, [cart], { earlier: 3 })).toMatch(/^\[Diagnostics after this edit and the 3 before it in this step \(fake-lsp\): 1 new error \(1 more was already there before\)\]/)
    w('src/cart.ts', r('src/cart.ts') + 'const e: number = 1 // ERROR: boom3\n')
    expect(await diagnosticsAfterEdit(ctx, [cart], { earlier: 1, earlierOnly: true })).toMatch(/^\[Diagnostics after the earlier edit in this step \(fake-lsp\)/)
    w('src/cart.ts', r('src/cart.ts') + 'const f: number = 1 // ERROR: boom4\n')
    expect(await diagnosticsAfterEdit(ctx, [cart], { earlier: 2, earlierOnly: true })).toMatch(/^\[Diagnostics after the 2 earlier edits in this step \(fake-lsp\)/)
  })
  it('uses the server\'s own wait budget', async () => {
    const cart = path.join(dir, 'src/cart.ts')
    const ctx = ctxWith({ mode: 'silent', specs: [spec({ diagnosticsWaitMs: { first: 150, next: 50 } })] })
    w('src/cart.ts', r('src/cart.ts') + 'const c: number = 1 // ERROR: boom\n')
    const t0 = Date.now()
    expect(await diagnosticsAfterEdit(ctx, [cart])).toBeUndefined()
    expect(Date.now() - t0).toBeLessThan(4000)
    const budgets = Object.fromEntries(LSP_SERVERS.map((s) => [s.id, s.diagnosticsWaitMs]))
    expect(budgets.typescript).toEqual({ first: 15_000, next: 5_000 })
    expect(budgets.rust!.first).toBeGreaterThan(budgets.typescript!.first)
  })
  it('is chosen by ODE_AUTO_DIAGNOSTICS_LEVEL, then settings', () => {
    expect(autoDiagnosticsLevelFromEnv({})).toBeUndefined()
    expect(autoDiagnosticsLevelFromEnv({ ODE_AUTO_DIAGNOSTICS_LEVEL: 'Warnings' })).toBe('warnings')
    expect(autoDiagnosticsLevelFromEnv({ ODE_AUTO_DIAGNOSTICS_LEVEL: 'all' })).toBe('warnings')
    expect(autoDiagnosticsLevelFromEnv({ ODE_AUTO_DIAGNOSTICS_LEVEL: 'error' })).toBe('errors')
    expect(autoDiagnosticsLevelFromEnv({ ODE_AUTO_DIAGNOSTICS_LEVEL: 'loud' })).toBeUndefined()
    expect(autoDiagnosticsLevel({}, {})).toBe('errors')
    expect(autoDiagnosticsLevel({ autoDiagnosticsLevel: 'warnings' }, {})).toBe('warnings')
    expect(autoDiagnosticsLevel({ autoDiagnosticsLevel: 'warnings' }, { ODE_AUTO_DIAGNOSTICS_LEVEL: 'errors' })).toBe('errors')
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-diaglevel-home-'))
    w('.ode/settings.json', JSON.stringify({ autoDiagnosticsLevel: 'warnings' }))
    expect(loadSettings(dir, home).autoDiagnosticsLevel).toBe('warnings')
    fs.rmSync(home, { recursive: true, force: true })
  })
})

describe('per-step batching (BL-072e)', () => {
  const run = async (step: any[], o: { level?: 'errors' | 'warnings' } = {}) => {
    const model = new ScriptedMockModel({ turns: [[
      { toolCalls: [{ name: 'Read', input: { file_path: 'src/cart.ts' } }, { name: 'Read', input: { file_path: 'src/price.ts' } }] },
      { toolCalls: step },
      { text: 'done' },
    ]] })
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto', lsp: poolWith(), autoDiagnostics: true, autoDiagnosticsLevel: o.level })
    const events: any[] = []
    for await (const e of s.send('edit it')) events.push(e)
    return events.filter((e) => e.type === 'tool.result').slice(2).map((e) => ({ out: String(e.output), err: !!e.isError }))
  }
  const breakCart = { name: 'Edit', input: { file_path: 'src/cart.ts', old_string: 'applyDiscount(10)', new_string: "applyDiscount('10') // ERROR: Argument of type 'string'" } }
  const breakPrice = { name: 'Edit', input: { file_path: 'src/price.ts', old_string: 'return total * 0.9', new_string: 'return totl * 0.9 // ERROR: Cannot find name totl' } }
  it('checks several edits in one step together, after the last one', async () => {
    const [a, b] = await run([breakCart, breakPrice])
    expect(a!.out).not.toContain('[Diagnostics after')
    expect(b!.out).toMatch(/\n\n\[Diagnostics after this edit and the one before it in this step \(fake-lsp\): 2 errors\]/)
    expect(b!.out).toContain('src/cart.ts')
    expect(b!.out).toContain('src/price.ts')
  })
  it('stays silent when a later edit in the step fixes the earlier one', async () => {
    const fix = { name: 'Edit', input: { file_path: 'src/cart.ts', old_string: "applyDiscount('10') // ERROR: Argument of type 'string'", new_string: 'applyDiscount(20)' } }
    const res = await run([breakCart, fix])
    expect(res.map((x) => x.err)).toEqual([false, false])
    expect(res.every((x) => !x.out.includes('[Diagnostics after'))).toBe(true)
  })
  it('puts the earlier edits\' problems on the last result when the last edit fails', async () => {
    const bad = { name: 'Edit', input: { file_path: 'src/price.ts', old_string: 'no such text', new_string: 'x' } }
    const [a, b] = await run([breakCart, bad])
    expect(a!.out).not.toContain('[Diagnostics after')
    expect(b!.err).toBe(true)
    expect(b!.out).toMatch(/\n\n\[Diagnostics after the earlier edit in this step \(fake-lsp\): 1 error\]\nsrc\/cart\.ts/)
  })
  it('passes the level through to the session', async () => {
    const warn = { name: 'Edit', input: { file_path: 'src/cart.ts', old_string: 'applyDiscount(10)', new_string: 'applyDiscount(10) // WARN: deprecated call' } }
    expect((await run([warn]))[0]!.out).not.toContain('[Diagnostics after')
    w('src/cart.ts', "import { applyDiscount } from './price'\nexport const t = applyDiscount(10)\n")
    expect((await run([warn], { level: 'warnings' }))[0]!.out).toMatch(/\[Diagnostics after this edit \(fake-lsp\): 1 warning\]\nsrc\/cart\.ts\n {2}2:\d+ {2}warning 1234 {2}deprecated call/)
  })
})
