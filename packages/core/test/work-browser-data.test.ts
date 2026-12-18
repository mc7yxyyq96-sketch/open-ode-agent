import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import type { ClientRequest, IncomingMessage } from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSession, MemorySessionStore, ScriptedMockModel } from '../src'
import { MAX_OUTPUT_CHARS, type ToolContext } from '../src/tools/types'
import { createWorkBrowser } from '../src/tools/work-browser'
import { excelSheet } from '../src/tools/work-document-sheet'
import { createWorkOnline } from '../src/tools/work-online'
import { createWorkTable } from '../src/tools/work-table'

const file_path = '交付条件.html'
const url = 'https://guide.example.com/policy'
const query = { expandTitle: '整批物流', table: 1, operation: 'sum', value: '费用', groupBy: '厂商',
  filter: { column: '状态', op: 'eq', value: '有效' }, sort: 'asc' }
const header = '<thead><tr><th>厂商</th><th>费用</th><th>状态</th></tr></thead>'
const content = [
  '<details><summary>历史条款</summary><a href="outdated">已失效</a>',
  '<table><tr><th>旧金额</th></tr><tr><td>8888</td></tr></table></details>',
  '<details><summary onclick="alert(1)"><b>整批物流</b></summary>',
  '<a href="more">费用说明</a>',
  '<table><caption>整批运费</caption>', header,
  '<tr><td>甲</td><td>3.65</td><td>有效</td></tr>',
  '<tr><td>乙</td><td>9.9</td><td>有效</td></tr>',
  '<tr><td>甲</td><td>-0.35</td><td>有效</td></tr>',
  '<tr><td>甲</td><td>810</td><td>作废</td></tr>',
  '<tr hidden><td>乙</td><td>770</td><td>有效</td></tr></table></details>',
  '<script>document.body.innerHTML = "overwritten"</script>',
].join('')
const expected = { rows: 4, columns: ['厂商', 'sum(费用)'], values: [['甲', 3.3], ['乙', 9.9]] }
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const real = it.runIf(!!process.env.OPENODE_CHROMIUM_PATH)
let ctx: ToolContext
const put = (body: string) => writeFileSync(path.join(ctx.cwd, file_path), body)
const receipt = vi.fn()
const check = vi.fn()
const browser = createWorkBrowser(receipt, check)
const inspect = (opts: object) => browser.execute({ file_path, ...opts }, ctx)

function wire() {
  return vi.spyOn(https, 'get').mockImplementation(((target: string, _opts: https.RequestOptions, respond: (res: IncomingMessage) => void) => {
    const html = target === url ? content : '<a href="policy">查看政策</a>'
    const stream = Readable.from([Buffer.from(html)])
    queueMicrotask(() => respond(Object.assign(stream, {
      statusCode: 200, complete: true, headers: { 'content-type': 'text/html' },
    }) as unknown as IncomingMessage))
    return new EventEmitter() as ClientRequest
  }) as typeof https.get)
}

beforeEach(() => {
  ctx = { cwd: realpathSync(mkdtempSync(path.join(os.tmpdir(), 'ode-browser-data-'))), readFiles: new Set() }
  receipt.mockReset()
  check.mockReset()
  put(content)
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(ctx.cwd, { recursive: true, force: true })
})

describe('browser table selection', () => {
  it('rejects invalid combinations and sensitive data before any navigation', async () => {
    const request = wire()
    const [open] = createWorkOnline([url], receipt)
    for (const args of [
      { expandTitle: '' }, { expandTitle: 'a\nb' }, { expandTitle: '整批物流', expand: true },
      { table: 11 }, { table: -1 }, { table: 1.5 }, { table: '1' }, { where: '1=1' },
      { operation: 'count' }, { table: 1, operation: 'sum' }, { table: 1, groupBy: '厂商' },
      { filter: query.filter }, { table: 1, sort: 'desc' }, { limit: 2 },
      { ...query, value: '价格\n覆盖文件' }, { ...query, groupBy: '厂\u202e商' },
      { ...query, filter: { ...query.filter, value: 'DEPLOY_TOKEN=sensitive-test-value' } },
    ]) {
      expect(browser.inputSchema.safeParse({ file_path, ...args }).success, JSON.stringify(args)).toBe(false)
      expect((await open!.execute({ url, ...args }, ctx)).isError).toBe(true)
    }
    expect(request).not.toHaveBeenCalled()
    expect(receipt).not.toHaveBeenCalled()
  })

  it('describes the selected section, table, and computation in the approval prompt', async () => {
    const [open] = createWorkOnline([url], receipt)
    const local = await browser.preview!({ file_path, ...query }, ctx)
    const remote = await open!.preview!({ url, ...query }, ctx)
    expect(remote?.split('\n')[0]).toBe(url)
    for (const preview of [local, remote]) {
      for (const phrase of ['只展开 “整批物流”', '表 1', 'sum(费用)', '厂商', '有效']) expect(preview).toContain(phrase)
    }
  })

  it('honors the table capability and file rules independently of browser authorization', async () => {
    const request = wire()
    const [open] = createWorkOnline([url], receipt, false, () => false)
    expect((await open!.execute({ url, ...query }, ctx)).isError).toBe(true)
    expect(request).not.toHaveBeenCalled()
    const local = createWorkBrowser(receipt, check, true, () => false)
    expect((await local.execute({ file_path, ...query }, ctx)).isError).toBe(true)
    ctx.readDenied = (_, tool) => tool === 'AnalyzeTable'
    expect((await inspect(query)).isError).toBe(true)
    expect(receipt).not.toHaveBeenCalled()
    expect(check).not.toHaveBeenCalled()
  })

  real('extracts only visible tables after an exact title click and checks the original bytes again', async () => {
    const closed = await inspect({})
    expect(JSON.parse(closed.output).tables).toEqual([])
    expect(closed.output).not.toMatch(/8888|3\.65/)
    const result = await inspect({ ...query, find: '费用说明' })
    expect(result.isError, result.output).toBeFalsy()
    expect(result.output).not.toMatch(/已失效|8888|770|overwritten|alert/)
    const data = JSON.parse(result.output)
    expect(data).toMatchObject({
      opened: 1, lines: ['费用说明'],
      tables: [{ table: 1, caption: '整批运费', columns: ['厂商', '费用', '状态'], rows: 4 }],
      calculation: { path: file_path, digest: hash(content), ...expected },
    })
    expect(data.calculation.summary).toContain('筛选后 3 行')
    expect(receipt.mock.calls[1]![0].calculation).toEqual(data.calculation)
    const fresh = check.mock.calls[1]![0]
    expect(await fresh()).toBe(true)
    ctx.readDenied = (_, name) => name === 'AnalyzeTable'
    expect(await fresh()).toBe(false)
    ctx.readDenied = undefined
    put('<p>changed</p>')
    expect(await fresh()).toBe(false)
  }, 25_000)

  real('distinguishes visible indexes, leaves an already open section open and treats the title as literal data', async () => {
    const title = '供应商 "A" + [3]'
    put(content.replace('整批物流', title).replace('<details><summary onclick', '<details open><summary onclick'))
    const one = await inspect({ expandTitle: title, table: 1, limit: 1 })
    expect(one.isError, one.output).toBeFalsy()
    expect(JSON.parse(one.output)).toMatchObject({ opened: 0, calculation: { values: [['甲', '3.65', '有效']] } })
    const all = await inspect({ ...query, expandTitle: undefined, expand: true, table: 2 })
    expect(all.isError, all.output).toBeFalsy()
    expect(JSON.parse(all.output)).toMatchObject({ opened: 1, tables: [{ table: 1 }, { table: 2 }], calculation: expected })
  }, 25_000)

  real('does not issue receipts for hidden or ambiguous selections, malformed grids or sensitive headers', async () => {
    const row = '<tr><td>甲</td><td>3</td><td>有效</td></tr>'
    for (const [html, input] of [
      [content, { table: 1 }],
      [content, { expandTitle: '整批' }],
      ['<details><summary>外层</summary>' + content + '</details>', query],
      [content.replace('历史条款', '整批物流'), query],
      [content, { ...query, value: '运费' }],
      ['<table>' + header + row.replace('<td>', '<td colspan="2">') + '</table>', { table: 1 }],
      ['<table>' + header + row.replace('甲', '<table>' + row + '</table>') + '</table>', { table: 1 }],
      ['<table>' + header.replace('</thead>', row + '</thead>') + row + '</table>', { table: 1 }],
      ['<table>' + header + '<tr><td>错位</td></tr></table>', { table: 1 }],
      ['<table>' + header + row + '<tfoot>' + row + '</tfoot></table>', { table: 1 }],
      ['<table>' + header.replace('费用', '密码') + row + '</table>', { table: 1 }],
    ] as const) {
      put(html)
      expect((await inspect(input)).isError, html.slice(-125)).toBe(true)
    }
    expect(receipt).not.toHaveBeenCalled()
    expect(check).not.toHaveBeenCalled()
  }, 50_000)

  real('computes beyond text and preview limits, without emitting partial JSON', async () => {
    const row = '<tr><td>甲</td><td>0.1</td><td>' + '公开'.repeat(30) + '</td></tr>'
    put('<table>' + header + row.repeat(300) + '</table>')
    const result = await inspect({ table: 1, operation: 'sum', value: '费用' })
    expect(JSON.parse(result.output)).toMatchObject({ truncated: true, calculation: { rows: 300, values: [[30]] } })
    const preview = await inspect({ table: 1, limit: 200 })
    expect(preview.output.length).toBeLessThanOrEqual(MAX_OUTPUT_CHARS)
    expect(JSON.parse(preview.output).calculation.values).toHaveLength(200)
  }, 25_000)

  real('runs on approved public document copies with mock transport and real Chromium', async () => {
    const request = wire()
    const start = 'https://guide.example.com/'
    const [open, follow] = createWorkOnline([start, url], receipt)
    const direct = await open!.execute({ url, ...query }, ctx)
    expect(direct.isError, direct.output).toBeFalsy()
    expect(JSON.parse(direct.output).links).toEqual([{ link: 1, label: '费用说明', url: start + 'more' }])
    const { pageId } = JSON.parse((await open!.execute({ url: start }, ctx)).output)
    const input = { pageId, link: 1, ...query }
    expect(await follow!.preview!(input, ctx)).toContain(url + '\n只展开')
    const result = await follow!.execute(input, ctx)
    expect(result.isError, result.output).toBeFalsy()
    expect(JSON.parse(result.output).calculation).toMatchObject({ path: url, digest: hash(content), ...expected })
    expect(receipt.mock.calls[0]![0].calculation).toEqual(receipt.mock.calls[2]![0].calculation)
    expect(request.mock.calls.map(call => call[0])).toEqual([url, start, url])
  }, 35_000)
})

it('exposes a tracked unknown-column aggregate without passing failed data as a receipt', async () => {
  const onUnknown = vi.fn()
  const tool = createWorkTable(receipt, check, onUnknown)
  const file = path.join(ctx.cwd, 'source.csv')
  writeFileSync(file, 'label,qty\nA,3')
  const input = { file_path: 'source.csv', operation: 'sum', value: 'wrong' }
  expect((await tool.execute(input, ctx)).output).toBe('Unknown column. Preview the table to inspect its header.')
  expect(onUnknown).toHaveBeenCalledWith(input)
  expect(await check.mock.calls[0]![0]()).toBe(true)
  writeFileSync(file, 'label,qty\nA,4')
  expect(await check.mock.calls[0]![0]()).toBe(false)
  await tool.execute({ file_path: 'source.csv', filter: query.filter }, ctx)
  await tool.execute({ ...input, value: undefined }, ctx)
  expect(onUnknown).toHaveBeenCalledTimes(1)
  expect(receipt).not.toHaveBeenCalled()
})

real('delivers an independently readable spreadsheet from the browser receipt, with no CSV tool', async () => {
  const call = (name: string, input: Record<string, unknown>) => ({ toolCalls: [{ name, input }] })
  const job = { kind: 'browser', description: '查整批运费', prompt: '核对物流明细并计入有效费用' }
  const model = new ScriptedMockModel({
    turns: [],
    byPrompt: [
      { match: '"phase":"PlanWork"', steps: [call('PlanWork', { tasks: [job] })] },
      { match: '"phase":"ReviewWork"', steps: [call('ReviewWork', { decision: '核对费用', tasks: [] })] },
      { match: '"phase":"DeliverWork"', steps: [call('DeliverWork', { name: '物流费用', title: '整批费用', summary: '甲 3.3，乙 9.9', sections: [], format: 'xlsx' })] },
    ],
    subagents: [
      { match: '[Work review]', steps: [{ text: '已核实有效费用' }] },
      { match: job.prompt, steps: [call('BrowserInspect', { file_path, ...query }), { text: '有效费用已计算' }] },
    ],
  })
  const session = createSession({ cwd: ctx.cwd, home: ctx.cwd, model, mode: 'auto', store: new MemorySessionStore(), skillDirs: [], autoReview: () => true })
  const approvals: string[] = []
  let row
  for await (const event of session.send('浏览器查看交付条件.html，展开整批物流，按厂商合计有效费用，导出 Excel', { team: 'work' })) {
    if (event.type === 'permission.request') {
      approvals.push(event.name)
      session.respond(event.requestId, 'approve')
    }
    if (event.type === 'tool.result' && event.name === 'WorkTeam') row = JSON.parse(event.output)
  }
  expect(row?.status, row?.error).toBe('done')
  expect(row.tables).toHaveLength(1)
  expect(row.tables[0]).toMatchObject({ path: file_path, ...expected })
  expect(approvals).toEqual(['BrowserInspect', 'OfficeExport'])
  expect(excelSheet(readFileSync(path.join(ctx.cwd, '物流费用.xlsx')), '数据表 1').rows)
    .toEqual([expected.columns, ['甲', '3.3'], ['乙', '9.9']])
}, 25_000)
