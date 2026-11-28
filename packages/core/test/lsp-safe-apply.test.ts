import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyPlannedFiles, simulateFileOps } from '../src'

// RenameSymbol / MoveFile write every file the language server's edit touches. The disk fills up (or the app is
// killed) while one of them is being written: no file may end up cut off or empty.
let dir: string
const p = (n: string) => path.join(dir, n)
const r = (n: string) => fs.readFileSync(p(n), 'utf8')
const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null)
const e = (line: number, ch: number, len: number, newText: string) => ({ range: { start: { line, character: ch }, end: { line, character: ch + len } }, newText })
const enospc = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
const leftovers = () => fs.readdirSync(dir, { recursive: true }).map(String).filter((n) => n.endsWith('.tmp'))
const A = 'export const total = 1\n'.repeat(40)
const B = 'import { total } from "./a"\nconsole.log(total)\n'.repeat(40)

/** every write to a file whose name contains `name` gets only its first bytes, then fails like a full disk */
function diskFullFor(name: string) {
  const realWrite = fsp.writeFile.bind(fsp)
  vi.spyOn(fsp, 'writeFile').mockImplementation(async (f: any, data: any, ...rest: any[]) => {
    if (!String(f).includes(name)) return (realWrite as any)(f, data, ...rest)
    await realWrite(f, String(data).slice(0, 10))
    throw enospc()
  })
  const realOpen = fsp.open.bind(fsp)
  vi.spyOn(fsp, 'open').mockImplementation(async (...a: any[]) => {
    const fh = await (realOpen as any)(...a)
    if (!String(a[0]).includes(name)) return fh
    const realFhWrite = fh.writeFile.bind(fh)
    fh.writeFile = async (data: any) => {
      await realFhWrite(String(data).slice(0, 10))
      throw enospc()
    }
    return fh
  })
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-lsp-apply-'))
  fs.writeFileSync(p('a.ts'), A)
  fs.writeFileSync(p('b.ts'), B)
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

const renameTotal = () =>
  simulateFileOps([
    { kind: 'edit', file: p('a.ts'), edits: [e(0, 13, 5, 'sum')] },
    { kind: 'edit', file: p('b.ts'), edits: [e(0, 9, 5, 'sum'), e(1, 12, 5, 'sum')] },
  ], read) as any

describe('applying a language-server edit when the disk is full', () => {
  it('leaves every file whole when the second file runs out of space', async () => {
    const sim = renameTotal()
    diskFullFor('b.ts')
    const res = await applyPlannedFiles(sim.files, fsp)
    expect(res?.error).toMatch(/no space left.*put back/)
    vi.restoreAllMocks()
    expect(r('a.ts')).toBe(A)
    expect(r('b.ts')).toBe(B)
    expect(leftovers()).toEqual([])
  })

  it('never empties the edited file itself, even when putting it back would also fail', async () => {
    const sim = renameTotal()
    diskFullFor('.ts')
    expect((await applyPlannedFiles(sim.files, fsp))?.error).toMatch(/no space left/)
    vi.restoreAllMocks()
    expect(r('a.ts')).toBe(A)
    expect(r('b.ts')).toBe(B)
    expect(leftovers()).toEqual([])
  })

  it('a moved file that runs out of space: the source stays, nothing half-written at the new place', async () => {
    const sim = simulateFileOps([{ kind: 'rename', from: p('a.ts'), to: p('lib/sum.ts') }], read) as any
    diskFullFor('sum.ts')
    expect((await applyPlannedFiles(sim.files, fsp))?.error).toMatch(/no space left/)
    vi.restoreAllMocks()
    expect(r('a.ts')).toBe(A)
    expect(fs.existsSync(p('lib/sum.ts'))).toBe(false)
    expect(leftovers()).toEqual([])
  })
})

describe('applying a language-server edit normally', () => {
  it('keeps \\r\\n breaks, the BOM, permissions and symlinks of the edited files', async () => {
    fs.writeFileSync(p('w.ts'), '\uFEFFexport const total = 1\r\nuse(total)\r\n')
    fs.chmodSync(p('w.ts'), 0o640)
    fs.symlinkSync(p('b.ts'), p('link.ts'))
    const sim = simulateFileOps([
      { kind: 'edit', file: p('w.ts'), edits: [e(0, 14, 5, 'sum'), e(1, 4, 5, 'sum')] },
      { kind: 'edit', file: p('link.ts'), edits: [e(0, 9, 5, 'sum')] },
    ], read) as any
    expect(await applyPlannedFiles(sim.files, fsp)).toBeUndefined()
    expect(r('w.ts')).toBe('\uFEFFexport const sum = 1\r\nuse(sum)\r\n')
    expect(fs.statSync(p('w.ts')).mode & 0o777).toBe(0o640)
    expect(fs.lstatSync(p('link.ts')).isSymbolicLink()).toBe(true)
    expect(r('b.ts').startsWith('import { sum } from')).toBe(true)
    expect(leftovers()).toEqual([])
  })
})
