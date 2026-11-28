import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  autoDiagnosticsOn,
  builtinTools,
  createSession,
  declarationAt,
  diagnosticsAfterEdit,
  goToDefinitionTool,
  hoverText,
  loadSettings,
  LspPool,
  normalizeLocations,
  ScriptedMockModel,
  typeInfoTool,
  type LspServerSpec,
  type ToolContext,
} from '../src'

const SERVER = path.join(__dirname, 'fixtures', 'fake-lsp', 'server.mjs')
const spec = (o: Partial<LspServerSpec> = {}): LspServerSpec => ({
  id: 'typescript', name: 'fake-lsp', extensions: ['.ts'], commands: [{ command: process.execPath, args: [SERVER] }], install: 'npm i -g fake-lsp', fallback: 'npx tsc --noEmit', ...o,
})
const NONE = [spec({ commands: [{ command: 'no-such-ls-xyz', args: [] }] })]

let dir: string
let pools: LspPool[] = []
const w = (n: string, s: string) => { fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true }); fs.writeFileSync(path.join(dir, n), s) }
const r = (n: string) => fs.readFileSync(path.join(dir, n), 'utf8')
function poolWith(o: { mode?: string; specs?: LspServerSpec[] } = {}) {
  const pool = new LspPool({ specs: o.specs ?? [spec()], env: { ...process.env, FAKE_LSP_MODE: o.mode ?? '', FAKE_LSP_ROOT: '' } })
  pools.push(pool)
  return pool
}
const ctxWith = (o: { mode?: string; specs?: LspServerSpec[] } = {}, extra: Partial<ToolContext> = {}): ToolContext => ({ cwd: dir, readFiles: new Set(), lsp: poolWith(o), ...extra })

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lspnav-')))
  w('src/price.ts', 'export interface Money {\n  amount: number\n}\nexport function applyDiscount(total: number) {\n  return total * 0.9\n}\n')
  w('src/cart.ts', "import { applyDiscount } from './price'\nexport const wallet: Money = { amount: 1 }\nexport const t = applyDiscount(10)\n")
})
afterEach(async () => {
  await Promise.all(pools.map((p) => p.dispose()))
  pools = []
})

describe('LSP result shapes', () => {
  it('normalizes Location, Location[] and LocationLink[]', () => {
    const range = { start: { line: 1, character: 2 }, end: { line: 1, character: 5 } }
    expect(normalizeLocations(null)).toEqual([])
    expect(normalizeLocations({ uri: 'file:///a.ts', range })).toEqual([{ uri: 'file:///a.ts', range }])
    const sel = { start: { line: 3, character: 4 }, end: { line: 3, character: 9 } }
    expect(normalizeLocations([{ targetUri: 'file:///b.ts', targetRange: range, targetSelectionRange: sel }])).toEqual([{ uri: 'file:///b.ts', range: sel }])
  })
  it('flattens hover contents', () => {
    expect(hoverText(undefined)).toBe('')
    expect(hoverText({ kind: 'markdown', value: '```ts\nconst a: number\n```' })).toBe('```ts\nconst a: number\n```')
    expect(hoverText([{ language: 'ts', value: 'let b: string' }, 'docs here'])).toBe('```ts\nlet b: string\n```\n\ndocs here')
    expect(hoverText('plain')).toBe('plain')
  })
  it('finds the declaration on a line', () => {
    const text = r('src/price.ts')
    expect(declarationAt(text, 'x.ts', 4)).toMatchObject({ name: 'applyDiscount', kind: 'function' })
    expect(declarationAt(text, 'x.ts', 1)).toMatchObject({ name: 'Money' })
    expect(declarationAt(text, 'x.txt', 1)).toBeUndefined()
  })
})

describe('GoToDefinition', () => {
  it('follows a use to its definition in another file, with the code', async () => {
    const res = await goToDefinitionTool.execute({ path: 'src/cart.ts', line: 3, symbol: 'applyDiscount' }, ctxWith())
    expect(res.isError).toBeFalsy()
    expect(res.output).toMatch(/^Definition of applyDiscount \(src\/cart\.ts:3:18\): 1 location \(fake-lsp\)\n/)
    expect(res.output).toContain('src/price.ts:4:17 · function · ')
    expect(res.output).toContain('return total * 0.9')
  })
  it('handles LocationLinks, the type target, and the declaration itself', async () => {
    const links = await goToDefinitionTool.execute({ path: 'src/cart.ts', line: 3, symbol: 'applyDiscount' }, ctxWith({ mode: 'links' }))
    expect(links.output).toContain('src/price.ts:4:17')
    const type = await goToDefinitionTool.execute({ path: 'src/cart.ts', line: 2, symbol: 'wallet', target: 'type' }, ctxWith())
    expect(type.output).toMatch(/^Type definition of wallet .*: 1 location/)
    expect(type.output).toContain('src/price.ts:1:18 · interface')
    const self = await goToDefinitionTool.execute({ path: 'src/price.ts', symbol: 'applyDiscount' }, ctxWith())
    expect(self.output).toMatch(/this is the declaration itself; use FindReferences/)
    const none = await goToDefinitionTool.execute({ path: 'src/cart.ts', line: 1, symbol: 'import' }, ctxWith())
    expect(none.output).toMatch(/none found by fake-lsp/)
  })
  it('hides denied files and falls back to the code index without a server', async () => {
    const hidden = await goToDefinitionTool.execute({ path: 'src/cart.ts', line: 3, symbol: 'applyDiscount' }, ctxWith({}, { readDenied: (p) => p.endsWith('price.ts') }))
    expect(hidden.output).toContain('src/price.ts:4:17 (hidden by a deny rule)')
    expect(hidden.output).not.toContain('0.9')
    const fb = await goToDefinitionTool.execute({ path: 'src/cart.ts', line: 3, symbol: 'applyDiscount' }, ctxWith({ specs: NONE }))
    expect(fb.isError).toBeFalsy()
    expect(fb.output).toMatch(/^No language server \(.*\) — 1 declaration named "applyDiscount" from the code index/)
    expect(fb.output).toContain('src/price.ts:4 · function')
  })
})

describe('TypeInfo', () => {
  it('shows the hover, or says there is none', async () => {
    const res = await typeInfoTool.execute({ path: 'src/cart.ts', line: 3, symbol: 'applyDiscount' }, ctxWith())
    expect(res.output).toBe('applyDiscount at src/cart.ts:3:18 (fake-lsp):\n```typescript\nexport function applyDiscount(total: number)\n```\nDeclared in the fake project.')
    expect((await typeInfoTool.execute({ path: 'src/cart.ts', line: 1, symbol: 'import' }, ctxWith())).output).toMatch(/^No type information for import/)
  })
  it('falls back to the declared signature without a server', async () => {
    const res = await typeInfoTool.execute({ path: 'src/price.ts', symbol: 'applyDiscount' }, ctxWith({ specs: NONE }))
    expect(res.isError).toBeFalsy()
    expect(res.output).toMatch(/^No language server \(.*\) — declared signature of applyDiscount in src\/price\.ts:4 \(no inferred types\):\n.*applyDiscount\(total: number\)/)
  })
  it('both are read tools in the builtin set', () => {
    const names = builtinTools().map((t) => t.name)
    expect(names).toEqual(expect.arrayContaining(['GoToDefinition', 'TypeInfo']))
    expect(builtinTools().filter((t) => t.name === 'GoToDefinition' || t.name === 'TypeInfo').map((t) => t.kind)).toEqual(['read', 'read'])
  })
})

describe('diagnostics after an edit', () => {
  it('reports only errors the edit added once the file is open, and stays silent when clean', async () => {
    const ctx = ctxWith()
    const cart = path.join(dir, 'src/cart.ts')
    expect(await diagnosticsAfterEdit(ctx, [cart])).toBeUndefined()
    w('src/cart.ts', r('src/cart.ts') + "const x: number = 'a' // ERROR: Type 'string' is not assignable to type 'number'.\n")
    const first = await diagnosticsAfterEdit(ctx, [cart])
    expect(first).toMatch(/^\[Diagnostics after this edit \(fake-lsp\): 1 new error\]\nsrc\/cart\.ts\n {2}4:26 {2}error 1234 {2}Type 'string'/)
    expect(first).toContain("     4│ const x: number = 'a'")
    w('src/cart.ts', r('src/cart.ts') + 'const y = 1 // ERROR: second\nconst z = 2 // WARN: only a warning\n')
    const second = await diagnosticsAfterEdit(ctx, [cart])
    expect(second).toMatch(/: 1 new error \(1 more was already there before\)\]/)
    expect(second).toContain('second')
    expect(second).not.toContain('not assignable')
    expect(second).not.toContain('only a warning')
  })
  it('skips files with no server, denied files, files outside the workspace and node_modules', async () => {
    w('notes.md', 'ERROR: not code\n')
    w('node_modules/x/index.ts', 'ERROR: lib\n')
    w('src/bad.ts', 'ERROR: denied\n')
    const out = os.tmpdir() + '/agent-lspnav-outside.ts'
    const ctx = ctxWith({}, { readDenied: (p) => p.endsWith('bad.ts') })
    expect(await diagnosticsAfterEdit(ctx, [path.join(dir, 'notes.md'), path.join(dir, 'node_modules/x/index.ts'), path.join(dir, 'src/bad.ts'), out])).toBeUndefined()
    expect(await diagnosticsAfterEdit(ctxWith({ specs: NONE }), [path.join(dir, 'src/cart.ts')])).toBeUndefined()
  })
})

describe('auto-diagnostics in a session', () => {
  const run = async (autoDiagnostics: boolean) => {
    const model = new ScriptedMockModel({ turns: [[
      { toolCalls: [{ name: 'Read', input: { file_path: 'src/cart.ts' } }] },
      { toolCalls: [{ name: 'Edit', input: { file_path: 'src/cart.ts', old_string: 'export const t = applyDiscount(10)', new_string: "export const t = applyDiscount('10') // ERROR: Argument of type 'string' is not assignable" } }] },
      { text: 'done' },
    ]] })
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto', lsp: poolWith(), autoDiagnostics })
    const events: any[] = []
    for await (const e of s.send('edit it')) events.push(e)
    return events.filter((e) => e.type === 'tool.result').map((e) => String(e.output))
  }
  it('appends the errors an edit introduced to the Edit result when on', async () => {
    const [, edit] = await run(true)
    expect(edit).toMatch(/\n\n\[Diagnostics after this edit \(fake-lsp\): 1 error\]\nsrc\/cart\.ts\n {2}3:\d+ {2}error 1234 {2}Argument of type 'string'/)
  })
  it('leaves the result alone when off (the default)', async () => {
    const [, edit] = await run(false)
    expect(edit).not.toContain('Diagnostics after this edit')
  })
  it('is switched by settings and ODE_AUTO_DIAGNOSTICS (on by default)', () => {
    expect(autoDiagnosticsOn({}, {})).toBe(true)
    expect(autoDiagnosticsOn({ autoDiagnostics: false }, {})).toBe(false)
    expect(autoDiagnosticsOn({ autoDiagnostics: true }, {})).toBe(true)
    expect(autoDiagnosticsOn({ autoDiagnostics: true }, { ODE_AUTO_DIAGNOSTICS: '0' })).toBe(false)
    expect(autoDiagnosticsOn({ autoDiagnostics: false }, { ODE_AUTO_DIAGNOSTICS: '1' })).toBe(true)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lspnav-home-'))
    w('.ode/settings.json', JSON.stringify({ autoDiagnostics: true }))
    expect(loadSettings(dir, home).autoDiagnostics).toBe(true)
    fs.rmSync(home, { recursive: true, force: true })
  })
})
