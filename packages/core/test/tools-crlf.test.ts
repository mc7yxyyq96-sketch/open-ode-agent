import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { editTool, readTool, writeTool, type ToolContext } from '../src'

// A file saved on Windows breaks lines with \r\n; the model sees Read's text and answers with plain \n.
let dir: string
let ctx: ToolContext
const file = () => path.join(dir, 'app.cs')
const bytes = () => fs.readFileSync(file(), 'utf8')
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-crlf-'))
  ctx = { cwd: dir, readFiles: new Set() }
  fs.writeFileSync(file(), 'class A {\r\n  int x = 1;\r\n  int y = 2;\r\n}\r\n')
})

describe('agent Edit / Write / Read on a \\r\\n file', () => {
  it('Read shows the lines without the \\r (and without a BOM)', async () => {
    fs.writeFileSync(file(), '\uFEFFclass A {\r\n  int x = 1;\r\n}\r\n')
    const r = await readTool.execute({ file_path: 'app.cs' }, ctx)
    expect(r.output).toBe('     1\tclass A {\n     2\t  int x = 1;\n     3\t}')
    expect(r.output).not.toContain('\r')
  })

  it('a multi-line Edit with \\n breaks matches, and the file keeps \\r\\n everywhere', async () => {
    await readTool.execute({ file_path: 'app.cs' }, ctx)
    const r = await editTool.execute({ file_path: 'app.cs', old_string: '  int x = 1;\n  int y = 2;', new_string: '  int x = 10;\n  int y = 20;\n  int z = 30;' }, ctx)
    expect(r.isError).toBeFalsy()
    expect(bytes()).toBe('class A {\r\n  int x = 10;\r\n  int y = 20;\r\n  int z = 30;\r\n}\r\n')
  })

  it('a one-line Edit that adds lines does not leave bare \\n breaks', async () => {
    await readTool.execute({ file_path: 'app.cs' }, ctx)
    const r = await editTool.execute({ file_path: 'app.cs', old_string: '  int y = 2;', new_string: '  int y = 2;\n  int z = 3;' }, ctx)
    expect(r.isError).toBeFalsy()
    expect(bytes()).toBe('class A {\r\n  int x = 1;\r\n  int y = 2;\r\n  int z = 3;\r\n}\r\n')
  })

  it('replace_all and the approval preview use the same \\r\\n match', async () => {
    fs.writeFileSync(file(), 'a\r\nb\r\na\r\nb\r\n')
    await readTool.execute({ file_path: 'app.cs' }, ctx)
    const input = { file_path: 'app.cs', old_string: 'a\nb', new_string: 'c\nd', replace_all: true }
    const preview = await editTool.preview!(input, ctx)
    expect(preview).toContain('+ c')
    expect(preview).not.toContain('+ c\nd')
    const r = await editTool.execute(input, ctx)
    expect(r.output).toContain('2 replacements')
    expect(bytes()).toBe('c\r\nd\r\nc\r\nd\r\n')
  })

  it('Write over a \\r\\n file with a BOM keeps both; a new file and a \\n file are written as given', async () => {
    fs.writeFileSync(file(), '\uFEFFold\r\nfile\r\n')
    await readTool.execute({ file_path: 'app.cs' }, ctx)
    expect((await writeTool.execute({ file_path: 'app.cs', content: 'new\ntext\n' }, ctx)).isError).toBeFalsy()
    expect(bytes()).toBe('\uFEFFnew\r\ntext\r\n')
    await writeTool.execute({ file_path: 'fresh.txt', content: 'a\nb\n' }, ctx)
    expect(fs.readFileSync(path.join(dir, 'fresh.txt'), 'utf8')).toBe('a\nb\n')
    fs.writeFileSync(path.join(dir, 'lf.txt'), 'x\ny\n')
    await readTool.execute({ file_path: 'lf.txt' }, ctx)
    await writeTool.execute({ file_path: 'lf.txt', content: 'p\nq\n' }, ctx)
    expect(fs.readFileSync(path.join(dir, 'lf.txt'), 'utf8')).toBe('p\nq\n')
  })

  it('\\n files and text the model sent with \\r\\n itself are not changed', async () => {
    fs.writeFileSync(path.join(dir, 'lf.txt'), 'one\ntwo\n')
    await readTool.execute({ file_path: 'lf.txt' }, ctx)
    await editTool.execute({ file_path: 'lf.txt', old_string: 'one\ntwo', new_string: 'uno\ndos' }, ctx)
    expect(fs.readFileSync(path.join(dir, 'lf.txt'), 'utf8')).toBe('uno\ndos\n')
    await readTool.execute({ file_path: 'app.cs' }, ctx)
    const r = await editTool.execute({ file_path: 'app.cs', old_string: '{\r\n  int x', new_string: '{\r\n  long x' }, ctx)
    expect(r.isError).toBeFalsy()
    expect(bytes()).toBe('class A {\r\n  long x = 1;\r\n  int y = 2;\r\n}\r\n')
  })
})
