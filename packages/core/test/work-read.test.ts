import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { registerSecret, unregisterSecret } from '../src/secrets/redact'
import { readTool } from '../src/tools/read'
import type { ToolContext } from '../src/tools/types'
import { createWorkRead } from '../src/tools/work-read'

describe('work profile Read', () => {
  let ctx: ToolContext
  let sources: { ref: string; label: string; digest: string }[]
  const tool = createWorkRead(source => sources.push(source))
  const file = (name: string) => path.join(ctx.cwd, name)
  const write = (value: string | Buffer, name = 'notes.txt') => fs.writeFileSync(file(name), value)
  const read = (q: object = {}) => tool.execute({ file_path: 'notes.txt', ...q }, ctx)
  const reject = async (q: object = {}, reason?: RegExp) => {
    const result = await read(q)
    expect(result.isError).toBe(true)
    if (reason) expect(result.output).toMatch(reason)
    expect(sources).toEqual([])
    expect(ctx.readFiles.size).toBe(0)
  }
  beforeEach(() => {
    ctx = { cwd: fs.mkdtempSync(path.join(os.tmpdir(), 'work-read-')), readFiles: new Set() }
    sources = []
  })
  afterEach(() => fs.rmSync(ctx.cwd, { force: true, recursive: true }))

  it('reuses the Read contract and cites the exact bytes behind a numbered excerpt', async () => {
    fs.mkdirSync(file('项目'))
    const file_path = '项目/报价说明.md'
    const content = '\uFEFF预算\r\n含税 13,000 元\r\n人工 150.00 元\r\n'
    write(content, file_path)
    const q = { file_path, offset: 2, limit: 1 }
    expect(tool.name).toBe('Read')
    expect(tool.kind).toBe('read')
    expect(tool.inputSchema.parse(q)).toEqual(readTool.inputSchema.parse(q))
    expect(tool.subject(q, ctx)).toEqual(readTool.subject(q, ctx))
    const result = await read(q)
    expect(result.isError).toBeFalsy()
    expect(result.output).toMatch(/^     2\t含税 13,000 元\n\n.*offset=3/)
    expect(sources).toEqual([{ label: '报价说明.md', ref: file_path, digest: createHash('sha256').update(content).digest('hex') }])
    expect(ctx.readFiles.has(file(file_path))).toBe(true)
    expect(fs.readFileSync(file(file_path), 'utf8')).toBe(content)
    expect((await read({ file_path, offset: 3 })).output).toBe('     3\t人工 150.00 元')
    expect(sources[0]).toEqual(sources[1])
  })

  it('preserves entire lines within the output budget and supplies the next offset', async () => {
    const line = '简报'.repeat(6000)
    write(line + '\n' + line + '\n' + line)
    const result = await read()
    expect(result.output).toContain('     2\t' + line)
    expect(result.output).toContain('offset=3')
    expect(result.output.length).toBeLessThan(30_000)
    expect((await read({ offset: 3 })).output).toBe('     3\t' + line)
  })

  it('does not publish empty, out-of-range, malformed, binary or oversized sources', async () => {
    write('one')
    await reject({ offset: 2 })
    await reject({ limit: 0 })
    await reject({ offset: 0 })
    for (const input of ['', Buffer.from([0xff]), 'a\0b', 'x'.repeat(16_001), '\n'.repeat(25_001),
      Buffer.alloc(1024 * 1024 + 1)]) {
      write(input)
      await reject()
    }
  })

  it('rejects sensitive material even outside the selected lines', async () => {
    const secret = 'fixture-has-a-secret'
    registerSecret(secret)
    try {
      for (const s of ['API_KEY=sample-private-value', '-----BEGIN PRIVATE KEY-----\nbody\n-----END PRIVATE KEY-----',
        '密码：测试密码', secret]) {
        write('safe first line\n' + s)
        await reject({ limit: 1 }, /Sensitive/)
      }
      write('name,"api key"\nA,123', 'input.csv')
      await reject({ file_path: 'input.csv' }, /Sensitive/)
    } finally { unregisterSecret(secret) }
  })

  it('rejects path aliases, sensitive paths and non-regular files', async () => {
    write('hello')
    for (const file_path of ['../notes.txt', file('notes.txt'), 'C:\\notes.txt', 'a//notes.txt',
      '.env', '.hidden/notes.md', 'id_rsa', 'credentials.json', 'access_token.txt'])
      await reject({ file_path }, /workspace/)
    fs.mkdirSync(file('folder'))
    write('hello', 'folder/notes.txt')
    fs.symlinkSync(file('folder'), file('alias'), 'junction')
    await reject({ file_path: 'alias/notes.txt' }, /Linked/)
    await reject({ file_path: 'folder' }, /regular/)
    if (process.platform !== 'win32') {
      fs.symlinkSync(file('notes.txt'), file('link'))
      await reject({ file_path: 'link' }, /regular/)
    }
    fs.linkSync(file('notes.txt'), file('alias.txt'))
    await reject({}, /regular/)
  })

  it('honors read denial, cancellation and file changes during snapshotting', async () => {
    write('first version')
    ctx.readDenied = (p, name) => name === 'Read' && p === file('notes.txt')
    await reject({}, /read rule/)
    let calls = 0
    ctx.readDenied = () => {
      if (++calls === 2) write('different size and version')
      return false
    }
    await reject({}, /changed/)
    ctx.signal = AbortSignal.abort()
    await reject({}, /cancelled/)
  })

  it('tracks a successful read before citing it, independently of worker shutdown', async () => {
    const checks: (() => Promise<boolean>)[] = []
    const order: string[] = []
    const tracked = createWorkRead(() => order.push('receipt'), check => {
      order.push('track')
      checks.push(check)
    })
    const controller = new AbortController()
    ctx.signal = controller.signal
    const q = { file_path: 'notes.txt' }
    write('')
    expect((await tracked.execute(q, ctx)).isError).toBe(true)
    expect(checks).toHaveLength(0)
    write('预算 13,000')
    expect((await tracked.execute(q, ctx)).isError).toBeFalsy()
    expect(order).toEqual(['track', 'receipt'])
    const valid = checks[0]!
    expect(await valid()).toBe(true)
    controller.abort()
    write('unrelated', 'adjacent.md')
    expect(await valid()).toBe(true)
    ctx.readDenied = (p, kind) => kind === 'Read' && p === file('notes.txt')
    expect(await valid()).toBe(false)
    ctx.readDenied = undefined
    expect(await valid()).toBe(true)
    fs.renameSync(file('notes.txt'), file('old.txt'))
    write('预算 13,000')
    expect(await valid()).toBe(false)
    fs.unlinkSync(file('notes.txt'))
    expect(await valid()).toBe(false)
  })

  it('detects later hardlinks, linked ancestors, and changed file permissions', async () => {
    fs.mkdirSync(file('docs'))
    let valid: () => Promise<boolean>
    const tracked = createWorkRead(() => {}, check => { valid = check })
    const file_path = 'docs/notes.md'
    write('quote', file_path)
    const snapshot = async () => {
      expect((await tracked.execute({ file_path }, ctx)).isError).toBeFalsy()
      expect(await valid()).toBe(true)
    }
    await snapshot()
    fs.linkSync(file(file_path), file('alias.md'))
    expect(await valid!()).toBe(false)
    fs.unlinkSync(file('alias.md'))
    if (process.platform !== 'win32') {
      await snapshot()
      fs.chmodSync(file(file_path), 0o400)
      expect(await valid!()).toBe(false)
    }
    await snapshot()
    fs.renameSync(file('docs'), file('saved'))
    fs.symlinkSync(file('saved'), file('docs'), 'junction')
    expect(await valid!()).toBe(false)
  })
})
