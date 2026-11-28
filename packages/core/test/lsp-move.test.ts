// BL-072d: file operations in workspace edits (create/rename/delete) and the MoveFile tool
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  applyPlannedFiles,
  createSession,
  LspPool,
  moveFileTool,
  moveTarget,
  plannedPaths,
  renameSymbolTool,
  ScriptedMockModel,
  sharedLspPool,
  simulateFileOps,
  toUri,
  workspaceEditOps,
  type LspServerSpec,
  type ToolContext,
} from '../src'

const SERVER = path.join(__dirname, 'fixtures', 'fake-lsp', 'server.mjs')
const spec = (o: Partial<LspServerSpec> = {}): LspServerSpec => ({
  id: 'typescript', name: 'fake-lsp', extensions: ['.ts'], commands: [{ command: process.execPath, args: [SERVER] }], install: 'npm i -g fake-lsp', fallback: 'npx tsc --noEmit', ...o,
})

let dir: string
let pools: LspPool[] = []
const w = (n: string, s: string) => { fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true }); fs.writeFileSync(path.join(dir, n), s) }
const r = (n: string) => fs.readFileSync(path.join(dir, n), 'utf8')
const has = (n: string) => fs.existsSync(path.join(dir, n))
function ctxWith(o: { mode?: string; specs?: LspServerSpec[]; log?: string } = {}, extra: Partial<ToolContext> = {}): ToolContext {
  const pool = new LspPool({ specs: o.specs ?? [spec()], env: { ...process.env, FAKE_LSP_MODE: o.mode ?? '', FAKE_LSP_ROOT: '', FAKE_LSP_LOG: o.log ?? '' } })
  pools.push(pool)
  return { cwd: dir, readFiles: new Set(), lsp: pool, ...extra }
}

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lsp-move-')))
  w('src/price.ts', 'export function applyDiscount(total: number) {\n  return total * 0.9\n}\n')
  w('src/cart.ts', "import { applyDiscount } from './price'\nexport const t = applyDiscount(10)\n")
  w('src/util/fmt.ts', "import { t } from '../cart'\nexport const s = String(t)\n")
})
afterEach(async () => {
  await Promise.all(pools.map((p) => p.dispose()))
  pools = []
})

describe('workspace edit file operations', () => {
  const e = (l: number, c: number, len: number, t: string) => ({ range: { start: { line: l, character: c }, end: { line: l, character: c + len } }, newText: t })
  const reader = (files: Record<string, string>) => (p: string) => (p in files ? files[p]! : p.endsWith('/dir') ? ({ dir: true } as const) : null)

  it('reads documentChanges as ordered operations, unknown kinds reported', () => {
    const { ops, unknown } = workspaceEditOps({ documentChanges: [
      { textDocument: { uri: toUri('/p/a.ts'), version: 1 }, edits: [e(0, 0, 1, 'x')] },
      { kind: 'rename', oldUri: toUri('/p/a.ts'), newUri: toUri('/p/b.ts'), options: { overwrite: true } },
      { kind: 'create', uri: toUri('/p/c.ts') },
      { kind: 'delete', uri: toUri('/p/d.ts'), options: { ignoreIfNotExists: true } },
      { kind: 'weird' },
    ] } as any)
    expect(ops.map((o) => o.kind)).toEqual(['edit', 'rename', 'create', 'delete'])
    expect(ops[1]).toMatchObject({ from: '/p/a.ts', to: '/p/b.ts', overwrite: true })
    expect(ops[3]).toMatchObject({ ignoreIfNotExists: true })
    expect(unknown).toEqual(['weird'])
  })

  it('simulates edits, moves, creates and deletes in order', () => {
    const files = { '/p/a.ts': 'a\n', '/p/d.ts': 'd\n', '/p/e.ts': 'e\n' }
    const sim = simulateFileOps([
      { kind: 'edit', file: '/p/a.ts', edits: [e(0, 0, 1, 'A')] },
      { kind: 'rename', from: '/p/a.ts', to: '/p/sub/b.ts' },
      { kind: 'edit', file: '/p/sub/b.ts', edits: [e(0, 1, 0, '!')] },
      { kind: 'create', file: '/p/c.ts' },
      { kind: 'delete', file: '/p/d.ts' },
      { kind: 'delete', file: '/p/gone.ts', ignoreIfNotExists: true },
    ], reader(files))
    if ('error' in sim) throw new Error(sim.error)
    expect(sim.files).toEqual([
      { abs: '/p/sub/b.ts', before: null, after: 'A!\n', edits: 2, from: '/p/a.ts', base: 'a\n' },
      { abs: '/p/c.ts', before: null, after: '', edits: 0 },
      { abs: '/p/d.ts', before: 'd\n', after: null, edits: 0 },
    ])
    expect(plannedPaths(sim.files).sort()).toEqual(['/p/a.ts', '/p/c.ts', '/p/d.ts', '/p/sub/b.ts'])
  })

  it('fails the whole plan on spec failures and folders; honours overwrite / ignoreIfExists', () => {
    const files = { '/p/a.ts': 'a', '/p/b.ts': 'b' }
    const err = (ops: any[]) => (simulateFileOps(ops, reader(files)) as any).error
    expect(err([{ kind: 'create', file: '/p/a.ts' }])).toMatch(/create \/p\/a\.ts, which already exists/)
    expect(err([{ kind: 'rename', from: '/p/x.ts', to: '/p/y.ts' }])).toMatch(/move \/p\/x\.ts, which doesn't exist/)
    expect(err([{ kind: 'rename', from: '/p/a.ts', to: '/p/b.ts' }])).toMatch(/onto \/p\/b\.ts, which already exists/)
    expect(err([{ kind: 'delete', file: '/p/x.ts' }])).toMatch(/delete \/p\/x\.ts/)
    expect(err([{ kind: 'rename', from: '/p/dir', to: '/p/dir2' }])).toMatch(/is a folder/)
    expect(err([{ kind: 'edit', file: '/p/x.ts', edits: [] }])).toMatch(/doesn't exist/)
    expect(simulateFileOps([{ kind: 'create', file: '/p/a.ts', ignoreIfExists: true }], reader(files))).toEqual({ files: [] })
    const over = simulateFileOps([{ kind: 'rename', from: '/p/a.ts', to: '/p/b.ts', overwrite: true }], reader(files)) as any
    expect(over.files).toEqual([{ abs: '/p/b.ts', before: 'b', after: 'a', edits: 0, from: '/p/a.ts', base: 'a', replaces: true }])
  })

  it('applies a plan (mode kept) and refuses when files changed since planning', async () => {
    w('a.sh', '#!/bin/sh\n')
    fs.chmodSync(path.join(dir, 'a.sh'), 0o755)
    const read = (p: string) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null)
    const sim = simulateFileOps([{ kind: 'rename', from: path.join(dir, 'a.sh'), to: path.join(dir, 'bin/b.sh') }], read) as any
    w('src/price.ts', 'changed')
    const stale = simulateFileOps([{ kind: 'delete', file: path.join(dir, 'src/cart.ts') }], read) as any
    w('src/cart.ts', 'changed meanwhile')
    expect(await applyPlannedFiles(stale.files, fsp)).toMatchObject({ error: expect.stringMatching(/changed while planning/) })
    expect(r('src/cart.ts')).toBe('changed meanwhile')
    expect(await applyPlannedFiles(sim.files, fsp)).toBeUndefined()
    expect(has('a.sh')).toBe(false)
    expect(r('bin/b.sh')).toBe('#!/bin/sh\n')
    expect(fs.statSync(path.join(dir, 'bin/b.sh')).mode & 0o777).toBe(0o755)
  })

  it('puts back what it wrote when a write fails', async () => {
    const read = (p: string) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null)
    const sim = simulateFileOps([
      { kind: 'edit', file: path.join(dir, 'src/cart.ts'), edits: [e(0, 0, 0, '// x\n')] },
      { kind: 'rename', from: path.join(dir, 'src/price.ts'), to: path.join(dir, 'src/z.ts') },
    ], read) as any
    const before = r('src/cart.ts')
    const broken = async (p: string, d: string) => (p.endsWith('z.ts') ? Promise.reject(new Error('disk full')) : fsp.writeFile(p, d))
    expect(await applyPlannedFiles(sim.files, fsp, undefined, broken)).toMatchObject({ error: expect.stringMatching(/disk full.*put back/) })
    expect(r('src/cart.ts')).toBe(before)
    expect(has('src/price.ts')).toBe(true)
    expect(has('src/z.ts')).toBe(false)
  })
})

describe('RenameSymbol with file operations', () => {
  it('renames the symbol and moves/creates/deletes files the server asks for', async () => {
    w('src/obsolete.ts', 'old\n')
    const log = path.join(dir, '..', path.basename(dir) + '.log')
    const ctx = ctxWith({ mode: 'fileops', log })
    const pre = await renameSymbolTool.preview!({ path: 'src/price.ts', symbol: 'applyDiscount', new_name: 'cut' }, ctx)
    expect(pre).toMatch(/Rename applyDiscount → cut: 3 edits in 2 files; also moved 1 file · created 1 file · deleted 1 file/)
    expect(has('src/cut.ts')).toBe(false)
    const res = await renameSymbolTool.execute({ path: 'src/price.ts', symbol: 'applyDiscount', new_name: 'cut' }, ctx)
    expect(res.isError).toBeFalsy()
    expect(res.output).toMatch(/^Renamed applyDiscount → cut: 3 edits in 2 files \(fake-lsp\); also moved 1 file · created 1 file · deleted 1 file/)
    expect(res.output).toMatch(/src\/price\.ts → src\/cut\.ts/)
    expect(has('src/price.ts')).toBe(false)
    expect(r('src/cut.ts')).toContain('function cut(')
    expect(r('src/cart.ts')).toContain('cut(10)')
    expect(r('src/cut.md')).toBe('')
    expect(has('src/obsolete.ts')).toBe(false)
    expect(ctx.readFiles.has(path.join(dir, 'src/cut.ts'))).toBe(true)
    await new Promise((ok) => setTimeout(ok, 150))
    expect(fs.readFileSync(log, 'utf8')).toMatch(/workspace\/didRenameFiles/)
    fs.rmSync(log, { force: true })
  })

  it('refuses folder operations and moves onto existing files, writing nothing', async () => {
    const before = r('src/cart.ts')
    const d = await renameSymbolTool.execute({ path: 'src/price.ts', symbol: 'applyDiscount', new_name: 'cut' }, ctxWith({ mode: 'fileops-dir' }))
    expect(d).toMatchObject({ isError: true, output: expect.stringMatching(/folder/) })
    const x = await renameSymbolTool.execute({ path: 'src/price.ts', symbol: 'applyDiscount', new_name: 'cut' }, ctxWith({ mode: 'fileops-exists' }))
    expect(x).toMatchObject({ isError: true, output: expect.stringMatching(/already exists/) })
    expect(r('src/cart.ts')).toBe(before)
    expect(has('src/price.ts')).toBe(true)
  })
})

describe('MoveFile', () => {
  it('works out the target: new path, into an existing folder, trailing slash', () => {
    fs.mkdirSync(path.join(dir, 'lib'))
    expect(moveTarget(dir, path.join(dir, 'src/price.ts'), 'src/cost.ts')).toBe(path.join(dir, 'src/cost.ts'))
    expect(moveTarget(dir, path.join(dir, 'src/price.ts'), 'lib')).toBe(path.join(dir, 'lib/price.ts'))
    expect(moveTarget(dir, path.join(dir, 'src/price.ts'), 'new/')).toBe(path.join(dir, 'new/price.ts'))
  })

  it('moves a file and updates the imports that point at it (and its own)', async () => {
    const ctx = ctxWith()
    const pre = await moveFileTool.preview!({ from: 'src/cart.ts', to: 'src/shop/cart.ts' }, ctx)
    expect(pre).toMatch(/^Move src\/cart\.ts → src\/shop\/cart\.ts; updates 2 import edits in 2 files \(fake-lsp\)/)
    expect(has('src/shop/cart.ts')).toBe(false)
    const res = await moveFileTool.execute({ from: 'src/cart.ts', to: 'src/shop/cart.ts' }, ctx)
    expect(res.output).toMatch(/^Moved src\/cart\.ts → src\/shop\/cart\.ts; updated 2 import edits in 2 files \(fake-lsp\)/)
    expect(has('src/cart.ts')).toBe(false)
    expect(r('src/shop/cart.ts')).toMatch(/from '\.\.\/price'/)
    expect(r('src/util/fmt.ts')).toMatch(/from '\.\.\/shop\/cart'/)
  })

  it('moves into a folder, and moves whole folders', async () => {
    fs.mkdirSync(path.join(dir, 'src/lib'))
    const one = await moveFileTool.execute({ from: 'src/price.ts', to: 'src/lib' }, ctxWith())
    expect(one.output).toMatch(/^Moved src\/price\.ts → src\/lib\/price\.ts; updated 1 import edit in 1 file/)
    expect(r('src/cart.ts')).toMatch(/from '\.\/lib\/price'/)
    fs.mkdirSync(path.join(dir, 'src/util/empty'))
    w('src/main.ts', "import { s } from './util/fmt'\nconsole.log(s)\n")
    const all = await moveFileTool.execute({ from: 'src/util', to: 'src/tools' }, ctxWith())
    expect(all.output).toMatch(/^Moved src\/util → src\/tools \(folder, 1 file\); updated 1 import edit in 1 file/)
    expect(has('src/util')).toBe(false)
    expect(r('src/tools/fmt.ts')).toMatch(/from '\.\.\/cart'/)
    expect(r('src/main.ts')).toMatch(/from '\.\/tools\/fmt'/)
    expect(all.output).not.toMatch(/\n\n\n/)
    expect(fs.statSync(path.join(dir, 'src/tools/empty')).isDirectory()).toBe(true)
  })

  it('refuses to overwrite, moving into itself, missing files, outside the workspace and denied paths', async () => {
    const ctx = ctxWith()
    expect(await moveFileTool.execute({ from: 'src/price.ts', to: 'src/cart.ts' }, ctx)).toMatchObject({ isError: true, output: expect.stringMatching(/already exists/) })
    expect(await moveFileTool.execute({ from: 'src/nope.ts', to: 'src/x.ts' }, ctx)).toMatchObject({ isError: true, output: expect.stringMatching(/doesn't exist/) })
    expect(await moveFileTool.execute({ from: 'src', to: 'src/inner/' }, ctx)).toMatchObject({ isError: true, output: expect.stringMatching(/into itself/) })
    expect(await moveFileTool.execute({ from: 'src/price.ts', to: '../escaped.ts' }, ctx)).toMatchObject({ isError: true, output: expect.stringMatching(/outside the workspace/) })
    const denied = ctxWith({}, { editDenied: (p) => (p.endsWith('fmt.ts') ? 'denied by rule Edit(src/util/**)' : undefined) })
    expect(await moveFileTool.execute({ from: 'src/cart.ts', to: 'src/c2.ts' }, denied)).toMatchObject({ isError: true, output: expect.stringMatching(/fmt\.ts.*denied/) })
    expect(has('src/price.ts') && has('src/cart.ts') && !has('src/c2.ts')).toBe(true)
  })

  it('still moves without a server (or when asked not to) and says imports were not updated', async () => {
    const none = await moveFileTool.execute({ from: 'src/price.ts', to: 'src/p.ts' }, ctxWith({ specs: [spec({ commands: [{ command: 'no-such-ls-xyz', args: [] }] })] }))
    expect(none.output).toMatch(/^Moved src\/price\.ts → src\/p\.ts; imports not updated: [\s\S]*Grep for the old path/)
    expect(has('src/p.ts')).toBe(true)
    const off = await moveFileTool.execute({ from: 'src/p.ts', to: 'src/q.ts', update_imports: false }, ctxWith())
    expect(off.output).toMatch(/imports not updated: not asked to/)
    const nomove = await moveFileTool.execute({ from: 'src/q.ts', to: 'src/r.ts' }, ctxWith({ mode: 'nomove' }))
    expect(nomove.output).toMatch(/fake-lsp can't update imports for moved files/)
    const txt = await moveFileTool.execute({ from: 'src/r.ts', to: 'notes/r.ts' }, ctxWith({ specs: [spec({ extensions: ['.py'] })] }))
    expect(txt.output).toMatch(/no language server handles these files/)
    expect(r('src/cart.ts')).toMatch(/from '\.\/price'/)
  })

  it('names both paths for permission checks', () => {
    expect(moveFileTool.subject!({ from: 'src/price.ts', to: 'lib/' }, { cwd: dir } as ToolContext)).toEqual({ tool: 'MoveFile', kind: 'edit', paths: [path.join(dir, 'src/price.ts'), path.join(dir, 'lib/price.ts')] })
  })
})

describe('MoveFile in a session', () => {
  const saved = process.env.ODE_LSP_TYPESCRIPT
  afterAll(async () => {
    if (saved === undefined) delete process.env.ODE_LSP_TYPESCRIPT
    else process.env.ODE_LSP_TYPESCRIPT = saved
    await sharedLspPool().dispose()
  })

  it('checkpoints the move so a rewind puts the file and imports back; Edit deny rules apply', async () => {
    process.env.ODE_LSP_TYPESCRIPT = `"${process.execPath}" "${SERVER}"`
    const before = { cart: r('src/cart.ts'), fmt: r('src/util/fmt.ts') }
    const model = new ScriptedMockModel({ turns: [[{ toolCalls: [{ name: 'MoveFile', input: { from: 'src/cart.ts', to: 'src/shop/cart.ts' } }] }, { text: 'Moved.' }]] })
    const s = createSession({ model, cwd: dir, skillDirs: [], mode: 'auto' })
    const events: any[] = []
    for await (const e of s.send('move it')) events.push(e)
    expect(JSON.stringify(events.filter((e) => e.type === 'tool.result'))).toMatch(/Moved src\/cart\.ts/)
    expect(has('src/cart.ts')).toBe(false)
    const users = s.messages().flatMap((m, i) => (m.role === 'user' ? [i] : []))
    expect(s.rewindPreview(users[0]!).files.map((f) => path.relative(dir, f.path)).sort()).toEqual(['src/cart.ts', 'src/shop/cart.ts', 'src/util/fmt.ts'])
    s.rewind(users[0]!, { code: true, conversation: true })
    expect({ cart: r('src/cart.ts'), fmt: r('src/util/fmt.ts') }).toEqual(before)
    expect(has('src/shop/cart.ts')).toBe(false)

    const denied = createSession({ model: new ScriptedMockModel({ turns: [[{ toolCalls: [{ name: 'MoveFile', input: { from: 'src/price.ts', to: 'src/p.ts' } }] }, { text: 'ok' }]] }), cwd: dir, skillDirs: [], mode: 'auto', rules: { deny: ['Edit(src/p.ts)'] } })
    const ev2: any[] = []
    for await (const e of denied.send('move')) ev2.push(e)
    expect(JSON.stringify(ev2.filter((e) => e.type === 'tool.result'))).toMatch(/not allowed|denied/)
    expect(has('src/price.ts')).toBe(true)
  })
})
