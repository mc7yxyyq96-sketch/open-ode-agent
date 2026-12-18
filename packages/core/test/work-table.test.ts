import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { registerSecret, unregisterSecret } from '../src/secrets/redact'
import type { ToolContext } from '../src/tools/types'
import { createWorkTable, type TableReceipt } from '../src/tools/work-table'

describe('AnalyzeTable', () => {
  let ctx: ToolContext
  let receipts: TableReceipt[]
  const tool = createWorkTable(r => receipts.push(r))
  const file = (name: string) => path.join(ctx.cwd, name)
  const write = (s: string | Buffer, name = 'sales.csv') => fs.writeFileSync(file(name), s)
  const run = (q: object) => tool.execute({ file_path: 'sales.csv', ...q }, ctx)
  const analyze = async (q: object) => {
    const before = receipts.length
    const result = await run(q)
    expect(result.isError, result.output).toBeFalsy()
    expect(result.output.length).toBeLessThan(30_000)
    expect(receipts).toHaveLength(before + 1)
    expect(JSON.parse(result.output)).toEqual(receipts[before])
    return receipts[before]!
  }
  const reject = async (q: object, pattern?: RegExp) => {
    const before = receipts.length
    const result = await run(q)
    expect(result.isError).toBe(true)
    if (pattern) expect(result.output).toMatch(pattern)
    expect(receipts).toHaveLength(before)
  }
  beforeEach(() => {
    ctx = { cwd: fs.mkdtempSync(path.join(os.tmpdir(), 'work-table-')), readFiles: new Set() }
    receipts = []
  })
  afterEach(() => fs.rmSync(ctx.cwd, { force: true, recursive: true }))

  it('binds the result to the original bytes and sums every matching record before ranking', async () => {
    const content = '\uFEFF供应商,总价,状态\r\n甲,0.1,有效\r\n乙,0.29,有效\r\n丙,99,失效\r\n甲,.2,有效\r\n'
    write(content)
    const r = await analyze({ groupBy: '供应商', value: '总价', operation: 'sum',
      filter: { column: '状态', op: 'eq', value: '有效' }, sort: 'desc', limit: 1 })
    expect(r).toMatchObject({
      path: 'sales.csv', digest: createHash('sha256').update(content).digest('hex'),
      rows: 4, columns: ['供应商', 'sum(总价)'], values: [['甲', 0.3]],
    })
    expect(r.summary).toMatch(/状态 eq "有效".*原始 4 行，筛选后 3 行.*截断 1\/2/)
    expect(ctx.readFiles.size).toBe(0)
    expect(fs.readFileSync(file('sales.csv'), 'utf8')).toBe(content)
  })

  it('preserves text, quotation marks, escaped delimiters, newlines, IDs and inert formulas in a preview', async () => {
    write('\nid,note,text\r\n001,"a,""b""\r\nc",=1+2\r\n\r\n002,,$(echo hi)\r\n003,"",')
    const r = await analyze({})
    expect(r.columns).toEqual(['id', 'note', 'text'])
    expect(r.values).toEqual([['001', 'a,"b"\r\nc', '=1+2'], ['002', null, '$(echo hi)'], ['003', null, null]])
    expect(r.summary).toContain('Empty cells 3')
    expect((await analyze({ filter: { column: 'id', op: 'eq', value: '1' } })).values).toEqual([])
    expect((await analyze({ filter: { column: 'id', op: 'eq', value: 1 } })).values).toEqual(r.values.slice(0, 1))
  })

  it('reads a nested TSV with quoted tabs and filters ordered decimals exactly', async () => {
    fs.mkdirSync(file('data'))
    const file_path = 'data/Sales.TSV'
    write('code\tamount\n"ab\tcd"\t9007199254740993.01\nxy\t9007199254740993\nzz\t\nbb\toops', file_path)
    const r = await analyze({ file_path, operation: 'max', value: 'amount',
      filter: { column: 'amount', op: 'gt', value: '9007199254740993' } })
    expect(r.values).toEqual([['9007199254740993.01']])
    expect(r.summary).toMatch(/1 of 4 rows.*Empty filter cells 1.*Invalid decimals excluded 1.*records 5/)
    expect((await analyze({ file_path, filter: { column: 'code', op: 'contains', value: 'cd' } })).values)
      .toEqual([['ab\tcd', '9007199254740993.01']])
    await reject({ file_path, filter: { column: 'amount', op: 'lte', value: 1e19 } }, /decimal string/)
  })

  it('keeps null groups last, reports bad records and distinguishes empty amounts from a real zero', async () => {
    write('g,n\na,0\nb, \nc,=2+3\na,-1\n,2\nb,1.0000000000001\n')
    const q = { groupBy: 'g', value: 'n', operation: 'sum', sort: 'asc' }
    const r = await analyze(q)
    expect(r.values).toEqual([['a', -1], [null, 2], ['b', null], ['c', null]])
    expect(r.summary).toMatch(/Empty cells 1.*Invalid decimals excluded 2.*records 4, 7/)
    expect((await analyze({ ...q, operation: 'max' })).values[0]).toEqual(['a', 0])
    expect((await analyze({ ...q, operation: 'min' })).values[0]).toEqual(['a', -1])
    expect((await analyze({ ...q, operation: 'mean' })).values[0]).toEqual(['a', -0.5])
    expect((await analyze({ ...q, operation: 'count', sort: 'desc' })).values)
      .toEqual([['a', 2], ['b', 1], ['c', 1], [null, 1]])
    expect((await analyze({ operation: 'count' })).values).toEqual([[6]])
  })

  it('rounds signed means only after aggregating and handles no matches', async () => {
    write('n\n-0.000000000001\n0')
    expect((await analyze({ operation: 'mean', value: 'n' })).values).toEqual([[-0.000000000001]])
    const filter = { column: 'n', op: 'gte', value: 1 }
    expect((await analyze({ operation: 'count', filter })).values).toEqual([[0]])
    expect((await analyze({ operation: 'mean', value: 'n', filter })).values).toEqual([[null]])
    expect((await analyze({ operation: 'sum', value: 'n', groupBy: 'n', filter })).values).toEqual([])
    write('n\n')
    expect((await analyze({})).rows).toBe(0)
    expect((await analyze({ operation: 'sum', value: 'n' })).values).toEqual([[null]])
  })

  it('reports bounded previews, with a separate cap on output size', async () => {
    write('n\n' + ('1\n').repeat(201))
    expect((await analyze({})).summary).toContain('Truncated 20/201')
    expect((await analyze({ limit: 200 })).values).toHaveLength(200)
    write('n\n' + ('a'.repeat(2000) + '\n').repeat(20))
    const r = await analyze({})
    expect(r.values).toHaveLength(11)
    expect(r.summary).toContain('Truncated 11/20')
    write('n\n' + 'a'.repeat(2049))
    await reject({}, /cell exceeds/)
    write('n\n' + '1\n'.repeat(50_001))
    await reject({}, /50,000/)
    write(Buffer.alloc(4 * 1024 * 1024 + 1))
    await reject({}, /4 MiB/)
  })

  it('fails closed on malformed input and unsupported queries', async () => {
    for (const s of ['', '\0', Buffer.from([0xff]), 'name, name', 'a,', 'a,b\nr', 'a\n"hello',
      'a\n"hi"extra', 'a\nb"c', 'a,b\nx,y,z', 'a,'.repeat(64) + 'b']) {
      write(s)
      await reject({})
    }
    write('n\n1')
    for (const q of [{ operation: 'sum' }, { groupBy: 'n' }, { value: 'n' }, { sort: 'desc' },
      { operation: 'eval' }, { limit: 201 }, { filter: { column: 'n', op: 'lt', value: 'NaN' } },
      { filter: { column: 'n', op: 'exec', value: '1' } }, { operation: 'max', value: 'x' }, { query: 'ignored' }])
      await reject(q)
  })

  it('applies Read and AnalyzeTable deny rules, including a denial after opening the file', async () => {
    write('n\n1')
    expect(tool.subject({ file_path: 'sales.csv' }, ctx)).toEqual({ tool: 'Read', kind: 'read', paths: [file('sales.csv')] })
    for (const name of ['Read', 'AnalyzeTable']) {
      ctx.readDenied = (p, t) => p === file('sales.csv') && t === name
      await reject({}, /read rule/)
    }
    let checks = 0
    ctx.readDenied = (_p, t) => t === 'Read' && ++checks > 1
    await reject({}, /read rule/)
    ctx.signal = AbortSignal.abort()
    await reject({}, /cancelled/)
  })

  it('rejects hidden, sensitive, external, absolute and linked paths without publishing receipts', async () => {
    write('n\n1')
    for (const file_path of ['../sales.csv', '/sales.csv', file('sales.csv'), 'C:\\sales.csv', 'data/../sales.csv',
      'data//sales.csv', 'a.csv:stream.csv', '.env.csv', '.hidden/table.csv', 'credentials.csv',
      'auth/token.csv', 'my_passwords.csv', 'sales.key.csv', 'data.txt'])
      await reject({ file_path }, /inside the workspace/)
    fs.mkdirSync(file('sub'))
    write('n\n1', 'sub/s.csv')
    fs.symlinkSync(file('sub'), file('dir'), 'junction')
    await reject({ file_path: 'dir/s.csv' }, /Linked directories/)
    if (process.platform !== 'win32') {
      fs.symlinkSync(file('sales.csv'), file('copy.csv'))
      await reject({ file_path: 'copy.csv' }, /regular workspace/)
    }
    fs.linkSync(file('sales.csv'), file('alias.csv'))
    await reject({}, /regular workspace/)
    fs.mkdirSync(file('folder.csv'))
    await reject({ file_path: 'folder.csv' }, /regular workspace/)
  })

  it('rejects credential columns and redacts recognized secrets from both the model and receipt', async () => {
    for (const header of ['api key', 'TOKEN', '密码', 'privateKey']) {
      write(header + '\nvalue')
      await reject({}, /sensitive headers/)
    }
    const secret = 'registered-test-secret-value'
    registerSecret(secret)
    try {
      write('note\n' + secret)
      const r = await analyze({ filter: { column: 'note', op: 'eq', value: secret } })
      expect(r.values).toEqual([['[REDACTED]']])
      expect(r.summary).toContain('Cells redacted 1')
      expect(JSON.stringify(r)).not.toContain(secret)
    } finally { unregisterSecret(secret) }
  })

  it('tracks only computed results and rechecks table permissions and file changes at export time', async () => {
    const checks: (() => Promise<boolean>)[] = []
    const tracked = createWorkTable(r => {
      expect(checks).toHaveLength(1)
      receipts.push(r)
    }, check => checks.push(check))
    write('n\n1')
    const q = { file_path: 'sales.csv', operation: 'sum', value: 'n' }
    expect((await tracked.execute({ ...q, value: 'missing' }, ctx)).isError).toBe(true)
    expect(checks).toHaveLength(0)
    expect((await tracked.execute(q, ctx)).isError).toBeFalsy()
    expect(receipts[0]!.values).toEqual([[1]])
    const valid = checks[0]!
    ctx.signal = AbortSignal.abort()
    expect(await valid()).toBe(true)
    ctx.readDenied = (_p, name) => name === 'AnalyzeTable'
    expect(await valid()).toBe(false)
    ctx.readDenied = undefined
    write('n\n2')
    fs.utimesSync(file('sales.csv'), new Date(0), new Date(0))
    expect(await valid()).toBe(false)
  })
})
