import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { editTool, globTool, grepTool, readTool, writeTool, type ToolContext } from '../src'
import { fileErrorText } from '../src/tools/fs-errors'

// chmod does not stop root, and Windows has no POSIX modes
const posixUser = process.platform !== 'win32' && process.getuid?.() !== 0
let dir: string
let ctx: ToolContext
const p = (f: string) => path.join(dir, f)
const out = async (t: { execute: (i: never, c: ToolContext) => Promise<{ output: string; isError?: boolean }> }, i: object) => {
  const r = await t.execute(i as never, ctx)
  expect(r.isError).toBe(true)
  return r.output
}
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-fserr-'))
  ctx = { cwd: dir, readFiles: new Set() }
  fs.writeFileSync(p('notes.txt'), 'hello\n')
  fs.mkdirSync(p('src'))
})
afterEach(() => {
  vi.restoreAllMocks()
  for (const f of ['locked', 'secret.txt', 'ro.txt']) fs.existsSync(p(f)) && fs.chmodSync(p(f), 0o755)
})

describe.runIf(posixUser)('file tools on a file this app may not read or write', () => {
  it('Read of an unreadable file says permission denied, not "File not found" (and Write does not loop)', async () => {
    fs.writeFileSync(p('secret.txt'), 'x')
    fs.chmodSync(p('secret.txt'), 0)
    const read = await out(readTool, { file_path: 'secret.txt' })
    expect(read).toBe('Permission denied: cannot read secret.txt. This app is not allowed to read it; check its permissions and owner. Do not assume it is missing.')
    expect(read).not.toContain('not found')
    ctx.readFiles.add(p('secret.txt'))
    expect(await out(editTool, { file_path: 'secret.txt', old_string: 'x', new_string: 'y' })).toMatch(/^Permission denied: cannot read secret\.txt/)
  })

  it('Edit / Write on a read-only file return a clear error instead of throwing, and the file is unchanged', async () => {
    fs.writeFileSync(p('ro.txt'), 'hello')
    fs.chmodSync(p('ro.txt'), 0o444)
    await readTool.execute({ file_path: 'ro.txt' }, ctx)
    expect(await out(editTool, { file_path: 'ro.txt', old_string: 'hello', new_string: 'bye' })).toMatch(/^Permission denied: cannot write ro\.txt\./)
    expect(await out(writeTool, { file_path: 'ro.txt', content: 'bye' })).toMatch(/^Permission denied: cannot write ro\.txt\./)
    expect(fs.readFileSync(p('ro.txt'), 'utf8')).toBe('hello')
  })

  it('a folder this app may not open: Read, Write, Glob and Grep say permission denied', async () => {
    fs.mkdirSync(p('locked'))
    fs.writeFileSync(p('locked/a.txt'), 'x')
    fs.chmodSync(p('locked'), 0)
    expect(await out(readTool, { file_path: 'locked/a.txt' })).toMatch(/^Permission denied: cannot read locked\/a\.txt/)
    expect(await out(writeTool, { file_path: 'locked/b.txt', content: 'x' })).toMatch(/^Permission denied: cannot write locked\/b\.txt/)
    expect(await out(globTool, { pattern: '*', path: 'locked' })).toMatch(/^Permission denied: cannot list locked\./)
    expect(await out(grepTool, { pattern: 'x', path: 'locked' })).toContain('Permission denied')
  })
})

describe('file tools when the path is a folder, goes through a file, or is missing', () => {
  it('Write to a folder says it is a folder (not "already exists, Read it first"), read or not', async () => {
    expect(await out(writeTool, { file_path: 'src', content: 'x' })).toBe('src is a directory, not a file. Write to a file path inside it.')
    ctx.readFiles.add(p('src'))
    expect(await out(writeTool, { file_path: 'src', content: 'x' })).toBe('src is a directory, not a file. Write to a file path inside it.')
    expect(fs.statSync(p('src')).isDirectory()).toBe(true)
  })

  it('Edit of a folder says it is a folder; a path through a file says so', async () => {
    ctx.readFiles.add(p('src'))
    expect(await out(editTool, { file_path: 'src', old_string: 'a', new_string: 'b' })).toBe('src is a directory. Use Glob to list files.')
    expect(await out(readTool, { file_path: 'notes.txt/x.md' })).toBe('Cannot read notes.txt/x.md: part of the path is a file, not a folder.')
    expect(await out(writeTool, { file_path: 'notes.txt/x.md', content: 'x' })).toBe('Cannot write notes.txt/x.md: part of the path is a file, not a folder.')
    expect(fs.readFileSync(p('notes.txt'), 'utf8')).toBe('hello\n')
  })

  it('Read of a missing file still says File not found', async () => {
    expect(await out(readTool, { file_path: 'nope.txt' })).toBe('File not found: nope.txt')
  })

  it('Glob in a missing folder or on a file says so, not "spawn …/rg ENOENT"', async () => {
    expect(await out(globTool, { pattern: '*', path: 'nope' })).toBe('Folder not found: nope')
    expect(await out(globTool, { pattern: '*', path: 'notes.txt' })).toBe('notes.txt is a file, not a folder. Use Read to read it.')
  })

  it('Glob / Grep after the workspace folder was moved or deleted say the folder is gone', async () => {
    const gone = p('was-here')
    ctx = { cwd: gone, readFiles: new Set() }
    expect(await out(globTool, { pattern: '*' })).toBe(`Folder not found: ${gone}`)
    expect(await out(grepTool, { pattern: 'x' })).toBe(`Folder not found: ${gone}`)
  })
})

describe('locked files and full disks', () => {
  const fail = (code: string) => Object.assign(new Error(`${code}: boom`), { code })

  it('Edit of a file another program holds locked says so and leaves it as it was', async () => {
    await readTool.execute({ file_path: 'notes.txt' }, ctx)
    // (Edit replaces the file by renaming a temp file over it; a locked file refuses both that and a write in place)
    vi.spyOn(fsp, 'rename').mockRejectedValueOnce(fail('EBUSY'))
    vi.spyOn(fsp, 'writeFile').mockRejectedValueOnce(fail('EBUSY'))
    expect(await out(editTool, { file_path: 'notes.txt', old_string: 'hello', new_string: 'bye' })).toBe(
      'notes.txt is in use by another program, so it cannot be changed now. Close that program (or wait for it to finish) and try again.',
    )
    expect(fs.readFileSync(p('notes.txt'), 'utf8')).toBe('hello\n')
  })

  it('Write on a full disk says the disk is full', async () => {
    vi.spyOn(fsp, 'open').mockRejectedValueOnce(fail('ENOSPC'))
    expect(await out(writeTool, { file_path: 'new.txt', content: 'x' })).toBe('Cannot write new.txt: the disk is full. Free some space and try again.')
  })

  it('each error code gets its own words; an unknown one keeps Node\'s message', () => {
    expect(fileErrorText(fail('EPERM'), 'a.txt', 'write')).toMatch(/another program has it locked/)
    expect(fileErrorText(fail('EBUSY'), 'a.txt', 'read')).toMatch(/cannot be read now/)
    expect(fileErrorText(fail('EROFS'), 'a.txt', 'write')).toBe('Cannot write a.txt: the disk or folder is read-only.')
    expect(fileErrorText(fail('EMFILE'), 'a.txt', 'read')).toBe('Cannot read a.txt: EMFILE: boom')
  })
})
