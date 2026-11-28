import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { bashTool, editTool, globTool, grepTool, readTool, writeTool, type ToolContext } from '../src'

let dir: string
let ctx: ToolContext
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-tools-'))
  ctx = { cwd: dir, readFiles: new Set() }
  fs.mkdirSync(path.join(dir, 'src'))
  fs.writeFileSync(path.join(dir, 'src/a.ts'), 'const x = 1\nconst y = 2\nconst x2 = 1\n')
  fs.writeFileSync(path.join(dir, 'src/b.js'), 'console.log("hello")\n')
  fs.mkdirSync(path.join(dir, 'dist'))
  fs.writeFileSync(path.join(dir, 'dist/out.ts'), 'const x = 1\n')
  fs.writeFileSync(path.join(dir, '.gitignore'), 'dist/\n')
})

describe('Read', () => {
  it('returns numbered lines and records the read', async () => {
    const r = await readTool.execute({ file_path: 'src/a.ts' }, ctx)
    expect(r.output).toBe('     1\tconst x = 1\n     2\tconst y = 2\n     3\tconst x2 = 1')
    expect(ctx.readFiles.has(path.join(dir, 'src/a.ts'))).toBe(true)
  })
  it('supports offset/limit and caps at 2000 lines', async () => {
    fs.writeFileSync(path.join(dir, 'big.txt'), Array.from({ length: 2500 }, (_, i) => `l${i + 1}`).join('\n'))
    const r = await readTool.execute({ file_path: 'big.txt' }, ctx)
    expect(r.output.split('\n').filter((l) => /^\s+\d+\t/.test(l))).toHaveLength(2000)
    expect(r.output).toContain('500 more lines')
    const r2 = await readTool.execute({ file_path: 'big.txt', offset: 2499, limit: 5 }, ctx)
    expect(r2.output).toBe('  2499\tl2499\n  2500\tl2500')
  })
  it('errors on missing files', async () => {
    expect((await readTool.execute({ file_path: 'nope' }, ctx)).isError).toBe(true)
  })
})

describe('Write', () => {
  it('creates new files (and parent dirs)', async () => {
    const r = await writeTool.execute({ file_path: 'new/c.ts', content: 'x' }, ctx)
    expect(r.isError).toBeFalsy()
    expect(fs.readFileSync(path.join(dir, 'new/c.ts'), 'utf8')).toBe('x')
  })
  it('refuses to overwrite a file that was not read', async () => {
    const r = await writeTool.execute({ file_path: 'src/a.ts', content: 'x' }, ctx)
    expect(r.isError).toBe(true)
    await readTool.execute({ file_path: 'src/a.ts' }, ctx)
    expect((await writeTool.execute({ file_path: 'src/a.ts', content: 'x' }, ctx)).isError).toBeFalsy()
  })
})

describe('Edit', () => {
  it('requires a prior read', async () => {
    const r = await editTool.execute({ file_path: 'src/a.ts', old_string: 'const y', new_string: 'let y' }, ctx)
    expect(r.isError).toBe(true)
  })
  it('replaces a unique string and returns a diff', async () => {
    await readTool.execute({ file_path: 'src/a.ts' }, ctx)
    const r = await editTool.execute({ file_path: 'src/a.ts', old_string: 'const y = 2', new_string: 'const y = 3' }, ctx)
    expect(r.isError).toBeFalsy()
    expect(r.output).toContain('-')
    expect(fs.readFileSync(path.join(dir, 'src/a.ts'), 'utf8')).toContain('const y = 3')
  })
  it('rejects non-unique old_string unless replace_all', async () => {
    await readTool.execute({ file_path: 'src/a.ts' }, ctx)
    const r = await editTool.execute({ file_path: 'src/a.ts', old_string: '= 1', new_string: '= 9' }, ctx)
    expect(r.isError).toBe(true)
    expect(r.output).toContain('2 times')
    const r2 = await editTool.execute({ file_path: 'src/a.ts', old_string: '= 1', new_string: '= 9', replace_all: true }, ctx)
    expect(r2.isError).toBeFalsy()
    expect(fs.readFileSync(path.join(dir, 'src/a.ts'), 'utf8')).toBe('const x = 9\nconst y = 2\nconst x2 = 9\n')
  })
  it('errors when old_string is missing', async () => {
    await readTool.execute({ file_path: 'src/a.ts' }, ctx)
    expect((await editTool.execute({ file_path: 'src/a.ts', old_string: 'zzz', new_string: 'y' }, ctx)).isError).toBe(true)
  })
  it('does not interpret $ patterns in new_string', async () => {
    await readTool.execute({ file_path: 'src/a.ts' }, ctx)
    await editTool.execute({ file_path: 'src/a.ts', old_string: 'const y = 2', new_string: "const y = '$&$1'" }, ctx)
    expect(fs.readFileSync(path.join(dir, 'src/a.ts'), 'utf8')).toContain("const y = '$&$1'")
  })
})

describe('Bash', () => {
  it('runs in the workspace and returns combined output', async () => {
    const r = await bashTool.execute({ command: 'pwd && echo err >&2' }, ctx)
    expect(r.output).toContain(fs.realpathSync(dir))
    expect(r.output).toContain('err')
    expect(r.isError).toBe(false)
  })
  it('reports non-zero exit codes', async () => {
    const r = await bashTool.execute({ command: 'exit 3' }, ctx)
    expect(r.isError).toBe(true)
    expect(r.output).toContain('exit code 3')
  })
  it('times out', async () => {
    const r = await bashTool.execute({ command: 'sleep 5', timeout: 200 }, ctx)
    expect(r.isError).toBe(true)
    expect(r.output).toContain('timed out')
  })
  it('truncates large output to ~30KB', async () => {
    const r = await bashTool.execute({ command: 'head -c 100000 /dev/zero | tr "\\0" a' }, ctx)
    expect(r.output.length).toBeLessThan(31_000)
    expect(r.output).toContain('characters truncated')
  })
})

describe('Glob / Grep', () => {
  it('glob finds files and respects .gitignore', async () => {
    const r = await globTool.execute({ pattern: '**/*.ts' }, ctx)
    expect(r.output.split('\n')).toEqual(['src/a.ts'])
    expect((await globTool.execute({ pattern: '*.js' }, ctx)).output).toBe('src/b.js')
  })
  it('grep lists matching files, respecting .gitignore', async () => {
    const r = await grepTool.execute({ pattern: 'const x' }, ctx)
    expect(r.output).toBe('src/a.ts')
  })
  it('grep content mode returns line numbers', async () => {
    const r = await grepTool.execute({ pattern: 'hello', output_mode: 'content' }, ctx)
    expect(r.output).toBe('src/b.js:1:console.log("hello")')
  })
  it('grep with no matches', async () => {
    expect((await grepTool.execute({ pattern: 'nothing-here' }, ctx)).output).toBe('No matches found')
  })
})

describe('simpleDiff for new files', () => {
  it('shows only additions when the old content is empty', async () => {
    const { simpleDiff } = await import('../src/tools/util')
    const d = simpleDiff('', 'a\nb\n')
    expect(d.split('\n')).toEqual(['   1 + a', '   2 + b'])
  })
})
