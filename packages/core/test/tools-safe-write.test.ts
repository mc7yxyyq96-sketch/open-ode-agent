import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { editTool, readTool, writeTool, type ToolContext } from '../src'

// The disk fills up half-way through the agent's Edit / Write: whatever file the bytes go to gets only half of them.
let dir: string
let ctx: ToolContext
const file = () => path.join(dir, 'notes.md')
const ORIGINAL = 'line one\nline two\nline three\n'.repeat(50)
function enospc() {
  return Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
}
function fillDiskHalfWay() {
  const realWrite = fsp.writeFile.bind(fsp)
  vi.spyOn(fsp, 'writeFile').mockImplementation(async (p: any, data: any) => {
    await realWrite(p, String(data).slice(0, 10))
    throw enospc()
  })
  const realOpen = fsp.open.bind(fsp)
  vi.spyOn(fsp, 'open').mockImplementation(async (...a: any[]) => {
    const fh = await (realOpen as any)(...a)
    const realFhWrite = fh.writeFile.bind(fh)
    fh.writeFile = async (data: any) => {
      await realFhWrite(String(data).slice(0, 10))
      throw enospc()
    }
    return fh
  })
}
const leftovers = () => fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-safe-write-'))
  ctx = { cwd: dir, readFiles: new Set() }
  fs.writeFileSync(file(), ORIGINAL)
  await readTool.execute({ file_path: 'notes.md' }, ctx)
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('agent Edit / Write when the write fails half-way', () => {
  it('Edit on a full disk says so and leaves the file whole (no temp file left behind)', async () => {
    fillDiskHalfWay()
    const r = await editTool.execute({ file_path: 'notes.md', old_string: 'line one', new_string: 'line 1', replace_all: true }, ctx)
    expect(r.isError).toBe(true)
    expect(r.output).toContain('disk is full')
    vi.restoreAllMocks()
    expect(fs.readFileSync(file(), 'utf8')).toBe(ORIGINAL)
    expect(leftovers()).toEqual([])
  })

  it('Write over an existing file on a full disk leaves the old file whole', async () => {
    fillDiskHalfWay()
    const r = await writeTool.execute({ file_path: 'notes.md', content: 'brand new text\n'.repeat(40) }, ctx)
    expect(r.isError).toBe(true)
    vi.restoreAllMocks()
    expect(fs.readFileSync(file(), 'utf8')).toBe(ORIGINAL)
    expect(leftovers()).toEqual([])
  })

  it('a new file that could not be written completely is not left behind half-written', async () => {
    fillDiskHalfWay()
    const r = await writeTool.execute({ file_path: 'sub/new.md', content: 'x'.repeat(100) }, ctx)
    expect(r.isError).toBe(true)
    vi.restoreAllMocks()
    expect(fs.existsSync(path.join(dir, 'sub', 'new.md'))).toBe(false)
  })
})

describe.skipIf(process.platform === 'win32')('agent Edit / Write keep what the file is', () => {
  it('keeps the permission bits (an executable script stays executable, a 600 file stays 600)', async () => {
    const sh = path.join(dir, 'run.sh')
    fs.writeFileSync(sh, '#!/bin/sh\necho hi\n')
    fs.chmodSync(sh, 0o755)
    fs.chmodSync(file(), 0o600)
    await readTool.execute({ file_path: 'run.sh' }, ctx)
    expect((await editTool.execute({ file_path: 'run.sh', old_string: 'hi', new_string: 'hello' }, ctx)).isError).toBeFalsy()
    expect((await writeTool.execute({ file_path: 'notes.md', content: 'short\n' }, ctx)).isError).toBeFalsy()
    expect(fs.statSync(sh).mode & 0o777).toBe(0o755)
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600)
    expect(fs.readFileSync(sh, 'utf8')).toBe('#!/bin/sh\necho hello\n')
  })

  it('writes through a symlink to the file it points at; the link stays a link', async () => {
    const real = path.join(dir, 'real.txt')
    fs.writeFileSync(real, 'alpha\n')
    fs.symlinkSync('real.txt', path.join(dir, 'link.txt'))
    await readTool.execute({ file_path: 'link.txt' }, ctx)
    expect((await editTool.execute({ file_path: 'link.txt', old_string: 'alpha', new_string: 'beta' }, ctx)).isError).toBeFalsy()
    expect(fs.lstatSync(path.join(dir, 'link.txt')).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(real, 'utf8')).toBe('beta\n')
    // a link to a file that does not exist yet: Write creates that file, as before
    fs.symlinkSync('later.txt', path.join(dir, 'dangling.txt'))
    expect((await writeTool.execute({ file_path: 'dangling.txt', content: 'made\n' }, ctx)).isError).toBeFalsy()
    expect(fs.lstatSync(path.join(dir, 'dangling.txt')).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(path.join(dir, 'later.txt'), 'utf8')).toBe('made\n')
  })

  it('a file with another hard link is changed for both names', async () => {
    const other = path.join(dir, 'other-name.md')
    fs.linkSync(file(), other)
    const r = await editTool.execute({ file_path: 'notes.md', old_string: 'line two', new_string: 'line 2', replace_all: true }, ctx)
    expect(r.isError).toBeFalsy()
    expect(fs.readFileSync(other, 'utf8')).toBe(fs.readFileSync(file(), 'utf8'))
    expect(fs.statSync(file()).ino).toBe(fs.statSync(other).ino)
    expect(fs.readFileSync(other, 'utf8')).not.toContain('line two')
  })

  it('a writable file in a folder the app may not create files in is still edited (in place, as before)', async () => {
    if (process.getuid?.() === 0) return // root may create files anywhere
    fs.chmodSync(dir, 0o555)
    try {
      const r = await editTool.execute({ file_path: 'notes.md', old_string: 'line three', new_string: 'line 3', replace_all: true }, ctx)
      expect(r.isError).toBeFalsy()
      expect(fs.readFileSync(file(), 'utf8')).not.toContain('line three')
    } finally {
      fs.chmodSync(dir, 0o755)
    }
  })
})
