import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  applyTextEdits,
  createSession,
  diagnosticsTool,
  editsByFile,
  encodeMessage,
  findExecutable,
  findReferencesTool,
  LspPool,
  MessageReader,
  renameSymbolTool,
  resolveServer,
  ScriptedMockModel,
  sharedLspPool,
  splitCommand,
  toUri,
  type LspServerSpec,
  type ToolContext,
} from '../src'
import { locate, renameDiff } from '../src/tools/lsp'

const SERVER = path.join(__dirname, 'fixtures', 'fake-lsp', 'server.mjs')
const spec = (o: Partial<LspServerSpec> = {}): LspServerSpec => ({
  id: 'typescript', name: 'fake-lsp', extensions: ['.ts'], commands: [{ command: process.execPath, args: [SERVER] }], install: 'npm i -g fake-lsp', fallback: 'npx tsc --noEmit', ...o,
})

let dir: string
let pools: LspPool[] = []
const w = (n: string, s: string) => { fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true }); fs.writeFileSync(path.join(dir, n), s) }
const r = (n: string) => fs.readFileSync(path.join(dir, n), 'utf8')
function ctxWith(o: { mode?: string; specs?: LspServerSpec[]; root?: string } = {}, extra: Partial<ToolContext> = {}): ToolContext {
  const pool = new LspPool({ specs: o.specs ?? [spec()], env: { ...process.env, FAKE_LSP_MODE: o.mode ?? '', FAKE_LSP_ROOT: o.root ?? '' } })
  pools.push(pool)
  return { cwd: dir, readFiles: new Set(), lsp: pool, ...extra }
}

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lsp-')))
  w('src/price.ts', 'export function applyDiscount(total: number) {\n  return total * 0.9\n}\n')
  w('src/cart.ts', "import { applyDiscount } from './price'\n// applyDiscount in a comment\nexport const t = applyDiscount(10)\nconst x: number = 'a' // ERROR: Type 'string' is not assignable to type 'number'.\n")
  w('src/clean.ts', 'export const ok = 1 // HINT: could be inlined\n')
})
afterEach(async () => {
  await Promise.all(pools.map((p) => p.dispose()))
  pools = []
})

describe('LSP plumbing', () => {
  it('frames messages by bytes, across chunk boundaries and multibyte text', () => {
    const got: any[] = []
    const reader = new MessageReader((m) => got.push(m))
    const bytes = Buffer.concat([encodeMessage({ id: 1, result: 'héllo — 日本' }), encodeMessage({ method: 'x', params: [1] })])
    for (let i = 0; i < bytes.length; i += 7) reader.push(bytes.subarray(i, i + 7))
    expect(got).toEqual([{ id: 1, result: 'héllo — 日本' }, { method: 'x', params: [1] }])
  })

  it('applies text edits bottom-up and reads changes or documentChanges', () => {
    const text = 'const a = 1\nuse(a, a)\n'
    const e = (l: number, c: number, len: number) => ({ range: { start: { line: l, character: c }, end: { line: l, character: c + len } }, newText: 'bb' })
    expect(applyTextEdits(text, [e(0, 6, 1), e(1, 4, 1), e(1, 7, 1)])).toBe('const bb = 1\nuse(bb, bb)\n')
    expect(() => applyTextEdits(text, [e(1, 4, 3), e(1, 5, 1)])).toThrow(/overlapping/)
    const a = path.join(dir, 'a.ts')
    expect([...editsByFile({ changes: { [toUri(a)]: [e(0, 6, 1)] } }).files.keys()]).toEqual([a])
    const dc = editsByFile({ documentChanges: [{ textDocument: { uri: toUri(a), version: 1 }, edits: [e(0, 6, 1)] }, { kind: 'rename', oldUri: 'x', newUri: 'y' }] })
    expect(dc.files.get(a)).toHaveLength(1)
    expect(dc.skipped).toEqual(['rename'])
    expect(renameDiff('a\nb\nc', 'a\nB\nc')).toEqual(['   2 - b', '   2 + B'])
  })

  it('locates a symbol by declaration, by line, by column', () => {
    const abs = path.join(dir, 'src/cart.ts')
    const text = r('src/cart.ts')
    expect(locate(text, abs, { path: abs, symbol: 'applyDiscount' })).toEqual({ pos: { line: 0, character: 9 }, name: 'applyDiscount' })
    expect(locate(text, abs, { path: abs, symbol: 'applyDiscount', line: 3 })).toEqual({ pos: { line: 2, character: 17 }, name: 'applyDiscount' })
    expect(locate(text, abs, { path: abs, line: 3, column: 20 })).toEqual({ pos: { line: 2, character: 19 }, name: 'applyDiscount' })
    expect(locate(r('src/price.ts'), path.join(dir, 'src/price.ts'), { path: '', symbol: 'price.applyDiscount' })).toMatchObject({ pos: { line: 0, character: 16 } })
    expect(locate(text, abs, { path: abs, symbol: 'nope', line: 1 })).toMatchObject({ error: expect.stringMatching(/not on line 1/) })
    expect(locate(text, abs, { path: abs, symbol: 'comment' })).toMatchObject({ error: expect.stringMatching(/does not appear/) })
  })

  it('finds servers: env override, off switch, node_modules/.bin, PATH', () => {
    const bin = path.join(dir, 'node_modules', '.bin')
    fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(path.join(bin, 'fake-ls'), '#!/bin/sh\n', { mode: 0o755 })
    const s = spec({ commands: [{ command: 'fake-ls', args: ['--stdio'] }] })
    expect(resolveServer(s, path.join(dir, 'src'), { PATH: '' })).toMatchObject({ command: path.join(bin, 'fake-ls'), args: ['--stdio'] })
    expect(findExecutable('fake-ls', os.tmpdir(), { PATH: bin })).toBe(path.join(bin, 'fake-ls'))
    expect(resolveServer(s, os.tmpdir(), { PATH: '' })).toMatchObject({ missing: true })
    expect(resolveServer(s, dir, { ODE_LSP_TYPESCRIPT: 'node "/x y/s.js" --stdio' })).toMatchObject({ command: 'node', args: ['/x y/s.js', '--stdio'] })
    expect(resolveServer(s, dir, { ODE_LSP: 'off' })).toMatchObject({ missing: true, disabled: true })
    expect(splitCommand('a  b "c d"')).toEqual(['a', 'b', 'c d'])
  })
})

describe('Diagnostics', () => {
  it('reports errors and warnings per file with the source line, then follows edits', async () => {
    const ctx = ctxWith()
    const out = (await diagnosticsTool.execute({ path: 'src' }, ctx)).output
    expect(out).toMatch(/^Diagnostics \(fake-lsp\): 1 error, 0 warnings in 1 of 3 files/)
    expect(out).toContain("src/cart.ts\n  4:26  error 1234  Type 'string' is not assignable to type 'number'.")
    expect(out).toMatch(/ {5}4│ const x: number = 'a'/)
    expect(out).not.toContain('could be inlined')
    w('src/cart.ts', r('src/cart.ts').replace(/const x.*\n/, 'const x = 1 // WARN: unused x\n'))
    const after = (await diagnosticsTool.execute({ path: 'src/cart.ts' }, ctx)).output
    expect(after).toMatch(/0 errors, 1 warning in 1 of 1 file/)
    w('src/cart.ts', 'export const fine = 1\n')
    expect((await diagnosticsTool.execute({ path: 'src/cart.ts', severity: 'errors' }, ctx)).output).toBe('No problems in 1 file (fake-lsp).')
    expect((await diagnosticsTool.execute({ path: 'src/clean.ts', severity: 'all' }, ctx)).output).toMatch(/hint 1234 {2}could be inlined/)
  })

  it('keeps the previous result when a server skips re-publishing an unchanged file', async () => {
    const ctx = ctxWith({ mode: 'dedupe' })
    expect((await diagnosticsTool.execute({ path: 'src/price.ts' }, ctx)).output).toBe('No problems in 1 file (fake-lsp).')
    w('src/price.ts', r('src/price.ts').replace('0.9', '0.8'))
    const t = Date.now()
    expect((await diagnosticsTool.execute({ path: 'src/price.ts' }, ctx)).output).toBe('No problems in 1 file (fake-lsp).')
    expect(Date.now() - t).toBeLessThan(5_000)
    w('src/price.ts', r('src/price.ts') + '// ERROR: new\n')
    expect((await diagnosticsTool.execute({ path: 'src/price.ts' }, ctx)).output).toMatch(/1 error, 0 warnings/)
  })

  it('defaults to files read in this session and skips denied files', async () => {
    const ctx = ctxWith({}, { readDenied: (p) => p.endsWith('cart.ts') })
    expect((await diagnosticsTool.execute({}, ctx))).toMatchObject({ isError: true, output: expect.stringMatching(/pass `path`/) })
    ctx.readFiles.add(path.join(dir, 'src/price.ts'))
    expect((await diagnosticsTool.execute({}, ctx)).output).toBe('No problems in 1 file (fake-lsp).')
    expect((await diagnosticsTool.execute({ path: 'src' }, ctx)).output).toMatch(/No problems in 2 files/)
  })

  it('explains a missing, crashing or silent server', async () => {
    const missing = await diagnosticsTool.execute({ path: 'src' }, ctxWith({ specs: [spec({ commands: [{ command: 'no-such-ls-xyz', args: [] }] })] }))
    expect(missing.isError).toBe(true)
    expect(missing.output).toMatch(/3 files not checked: No fake-lsp found .* Install it with: npm i -g fake-lsp\. Meanwhile check with Bash: `npx tsc --noEmit`/)
    expect((await diagnosticsTool.execute({ path: 'src/price.ts' }, ctxWith({ mode: 'crash' }))).output).toMatch(/fake-lsp failed to start: fake-lsp exited \(3\): fake-lsp: boom/)
    expect((await diagnosticsTool.execute({ path: 'README.md' }, ctxWith())).output).toMatch(/No such file/)
    w('README.md', '# hi\n')
    expect((await diagnosticsTool.execute({ path: 'README.md' }, ctxWith())).output).toMatch(/No language server is known for \.md/)
  })
})

describe('FindReferences', () => {
  it('lists references grouped by file, the asked file first, comments excluded', async () => {
    const out = (await findReferencesTool.execute({ path: 'src/price.ts', symbol: 'applyDiscount' }, ctxWith())).output
    expect(out).toMatch(/^References to applyDiscount \(src\/price\.ts:1:17\): 3 references in 2 files \(fake-lsp\)/)
    expect(out.indexOf('src/price.ts\n')).toBeLessThan(out.indexOf('src/cart.ts\n'))
    expect(out).toContain('← here')
    expect(out).toMatch(/3:18 +│ export const t = applyDiscount\(10\)/)
    expect(out).not.toMatch(/in a comment/)
  })

  it('falls back to whole-word text matches without a server', async () => {
    const out = (await findReferencesTool.execute({ path: 'src/price.ts', symbol: 'applyDiscount' }, ctxWith({ specs: [spec({ commands: [{ command: 'no-such-ls-xyz', args: [] }] })] }))).output
    expect(out).toMatch(/^No language server \(No fake-lsp found/)
    expect(out).toMatch(/src\/cart\.ts:2:\/\/ applyDiscount in a comment/)
  })
})

describe('RenameSymbol', () => {
  it('renames across files, shows changed lines, marks files read', async () => {
    const ctx = ctxWith()
    const preview = await renameSymbolTool.preview!({ path: 'src/price.ts', symbol: 'applyDiscount', new_name: 'applyCoupon' }, ctx)
    expect(preview).toMatch(/^Rename applyDiscount → applyCoupon: 3 edits in 2 files/)
    expect(r('src/price.ts')).toContain('applyDiscount')
    const res = await renameSymbolTool.execute({ path: 'src/price.ts', symbol: 'applyDiscount', new_name: 'applyCoupon' }, ctx)
    expect(res.output).toMatch(/^Renamed applyDiscount → applyCoupon: 3 edits in 2 files \(fake-lsp\)/)
    expect(res.output).toContain('   3 - export const t = applyDiscount(10)\n   3 + export const t = applyCoupon(10)')
    expect(r('src/price.ts')).toMatch(/^export function applyCoupon/)
    expect(r('src/cart.ts')).toContain("import { applyCoupon } from './price'\n// applyDiscount in a comment\n")
    expect([...ctx.readFiles].sort()).toEqual([path.join(dir, 'src/cart.ts'), path.join(dir, 'src/price.ts')])
    // the server saw the new text: references to the new name resolve
    expect((await findReferencesTool.execute({ path: 'src/cart.ts', symbol: 'applyCoupon', line: 3 }, ctx)).output).toMatch(/3 references in 2 files/)
  })

  it('waits for a just-opened file\'s project to load before asking (slow servers)', async () => {
    const ctx = ctxWith({ mode: 'slowload' })
    expect((await findReferencesTool.execute({ path: 'src/price.ts', symbol: 'applyDiscount' }, ctx)).output).toMatch(/3 references in 2 files/)
    const res = await renameSymbolTool.execute({ path: 'src/price.ts', symbol: 'applyDiscount', new_name: 'cut' }, ctxWith({ mode: 'slowload' }))
    expect(res.output).toMatch(/^Renamed applyDiscount → cut: 3 edits in 2 files/)
  })

  it('reports changes it does not know (documentChanges)', async () => {
    const res = await renameSymbolTool.execute({ path: 'src/price.ts', symbol: 'applyDiscount', new_name: 'cut' }, ctxWith({ mode: 'docchanges' }))
    expect(res.output).toMatch(/3 edits in 2 files[\s\S]*Not done: 1 unknown change \(mystery\)/)
  })

  it('refuses bad names, denied files, files outside the workspace, and no server', async () => {
    expect((await renameSymbolTool.execute({ path: 'src/price.ts', symbol: 'applyDiscount', new_name: 'a b' }, ctxWith())).output).toMatch(/not a valid identifier/)
    expect((await renameSymbolTool.execute({ path: 'src/price.ts', symbol: 'applyDiscount', new_name: 'applyDiscount' }, ctxWith())).output).toMatch(/already called/)
    const denied = await renameSymbolTool.execute({ path: 'src/price.ts', symbol: 'applyDiscount', new_name: 'x' }, ctxWith({}, { editDenied: (p) => (p.endsWith('cart.ts') ? 'denied by rule Edit(src/cart.ts)' : undefined) }))
    expect(denied).toMatchObject({ isError: true, output: expect.stringMatching(/editing src\/cart\.ts \(denied by rule Edit\(src\/cart\.ts\)\) is not allowed/) })
    expect(r('src/price.ts')).toContain('applyDiscount')
    // a server that sees more than the workspace (e.g. a monorepo root) must not get edits outside it
    const sub = ctxWith({ root: dir })
    const inner = { ...sub, cwd: path.join(dir, 'src', 'inner') }
    fs.mkdirSync(inner.cwd)
    fs.writeFileSync(path.join(inner.cwd, 'use.ts'), "import { applyDiscount } from '../price'\n")
    const out = await renameSymbolTool.execute({ path: 'use.ts', symbol: 'applyDiscount', new_name: 'x' }, inner)
    expect(out.output).toMatch(/outside the workspace/)
    const none = await renameSymbolTool.execute({ path: 'src/price.ts', symbol: 'applyDiscount', new_name: 'x' }, ctxWith({ specs: [spec({ commands: [{ command: 'no-such-ls-xyz', args: [] }] })] }))
    expect(none.output).toMatch(/use FindReferences \(text matches\) and Edit/)
    expect((await renameSymbolTool.execute({ path: 'src/price.ts', line: 2, column: 18, new_name: 'x' }, ctxWith())).output).toMatch(/can't rename here: You cannot rename this element/)
  })
})

describe('RenameSymbol in a session', () => {
  const saved = process.env.ODE_LSP_TYPESCRIPT
  afterAll(async () => {
    if (saved === undefined) delete process.env.ODE_LSP_TYPESCRIPT
    else process.env.ODE_LSP_TYPESCRIPT = saved
    await sharedLspPool().dispose()
  })

  it('checkpoints every renamed file so a rewind restores them all; Edit deny rules apply', async () => {
    process.env.ODE_LSP_TYPESCRIPT = `"${process.execPath}" "${SERVER}"`
    const before = { price: r('src/price.ts'), cart: r('src/cart.ts') }
    const model = new ScriptedMockModel({ turns: [[{ toolCalls: [{ name: 'RenameSymbol', input: { path: 'src/price.ts', symbol: 'applyDiscount', new_name: 'applyCoupon' } }] }, { text: 'Renamed.' }]] })
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto' })
    const events: any[] = []
    for await (const e of s.send('rename it')) events.push(e)
    expect(events.find((e) => e.type === 'tool.result')?.output ?? JSON.stringify(events.filter((e) => e.type === 'tool.result'))).toMatch(/3 edits in 2 files/)
    expect(r('src/cart.ts')).toContain('applyCoupon')
    const users = s.messages().flatMap((m, i) => (m.role === 'user' ? [i] : []))
    const plan = s.rewindPreview(users[0]!)
    expect(plan.files.map((f) => path.relative(dir, f.path)).sort()).toEqual(['src/cart.ts', 'src/price.ts'])
    s.rewind(users[0]!, { code: true, conversation: true })
    expect({ price: r('src/price.ts'), cart: r('src/cart.ts') }).toEqual(before)

    const denied = createSession({ model: new ScriptedMockModel({ turns: [[{ toolCalls: [{ name: 'RenameSymbol', input: { path: 'src/price.ts', symbol: 'applyDiscount', new_name: 'z' } }] }, { text: 'ok' }]] }), cwd: dir, skillDirs: [], mode: 'auto', rules: { deny: ['Edit(src/cart.ts)'] } })
    const ev2: any[] = []
    for await (const e of denied.send('rename')) ev2.push(e)
    expect(JSON.stringify(ev2.filter((e) => e.type === 'tool.result'))).toMatch(/is not allowed/)
    expect(r('src/cart.ts')).toEqual(before.cart)
  })
})
