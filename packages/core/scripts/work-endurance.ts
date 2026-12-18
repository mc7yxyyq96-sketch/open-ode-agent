/** Optional, billable test of long work and a real workbook print. The provider
 * sees only synthetic inputs. Never log prompts, model text, addresses or keys. */
import assert from 'node:assert/strict'
import { createHash, randomInt } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { BUILTIN_ROLES, createSession, isTeamReader, MemorySessionStore, readTool, writeTool, type SplitTaskState } from '../src'
import { documentText, pdfExtractor } from '../src/tools/work-document'
import { officeParts } from '../src/tools/work-document-package'
import { excelSheet } from '../src/tools/work-document-sheet'
import { endpoint } from './work-model-check'

const venues = ['东港', '南湖', '西桥']
const name = '读书节手册增印核算'
export const festivalTask = [
  '三场读书节需要多少手册？按照活动规则.md，分别汇总报名.csv 和现场.csv。每份资料由独立成员查证，同一阶段能并行的就并行。每一步拿到依据后再决定下一步，不能提前查无关场馆的文件。',
  '发现不足，再查在途.csv 及调拨.md。仍有缺口时，先核对该馆的印价单，确定起印批数后单独查适用的配送档，最后按含配送总价另查对应预算文件。',
  '三张 CSV 都按馆分组统计并画图。摘要用阿拉伯数字说明要增印的场馆、缺口、实际增印册数、含配送总价、预算余款或超支金额。',
  '生成带柱状图的 Excel 工作簿，再将工作簿打印为 PDF。两份文件名都用“' + name + '”。只核算，不下单。',
].join('')

export function festivalFixtures() {
  const index = randomInt(3)
  const needed = venues.map((_, i) => randomInt(145 + i * 20, 160 + i * 20))
  const shortage = randomInt(22, 67)
  const incoming = venues.map(() => randomInt(11, 27))
  const stock = venues.map((_, i) => needed[i]! - incoming[i]! - (i === index ? shortage : -randomInt(1, 9)))
  const ledger = (field: string, totals: number[], ok: string, invalid: string) => {
    const rows = ['场馆,' + field + ',状态']
    for (const [i, venue] of venues.entries()) {
      const first = randomInt(2, totals[i]!)
      rows.push(venue + ',' + first + ',' + ok, venue + ',' + (totals[i]! - first) + ',' + ok, venue + ',90,' + invalid)
    }
    return rows.join('\n')
  }
  const price = randomInt(35, 55)
  const packs = Math.ceil(shortage / 10)
  const shipping = packs < 5 ? 17 : 29
  const cost = packs * price + shipping
  const balance = randomInt(12, 43) * (randomInt(2) ? 1 : -1)
  const venue = venues[index]!
  const byVenue = venue + '印价.md'
  const byPacks = (packs < 5 ? '轻件' : '整箱') + '.md'
  const byCost = (cost < 230 ? '零星' : '专项') + '预算.md'
  const files: Record<string, string> = {
    '活动规则.md': '三馆独立发放，每名已确认报名者一册。现场只计可用册数，在途只计准时册数。每张表按场馆分别合计。调拨.md 记载调拨规则和印价单命名。',
    '报名.csv': ledger('人数', needed, '已确认', '取消'),
    '现场.csv': ledger('册数', stock, '可用', '封存'),
    '在途.csv': ledger('册数', incoming, '准时', '晚到'),
    '调拨.md': '不可跨馆调拨。增印只需查仍缺册的场馆。以场馆名加“印价.md”为该馆印价文件名。',
  }
  for (const v of venues) files[v + '印价.md'] = '每批 10 册，整批起印，按最少够用的批数取整。每批 ' +
    (v === venue ? price : price + 13) + ' 元，不含配送。少于 5 批看轻件.md，5 批及以上看整箱.md。'
  for (const [doc, fee] of [['轻件.md', 17], ['整箱.md', 29]] as const)
    files[doc] = '配送每单共 ' + fee + ' 元。含配送总价低于 230 元看零星预算.md，否则看专项预算.md。'
  for (const doc of ['零星预算.md', '专项预算.md']) files[doc] = '本单含配送可用预算共 ' + (doc === byCost ? cost + balance : 780) + ' 元。'
  const sources = ['活动规则.md', '报名.csv', '现场.csv', '在途.csv', '调拨.md', byVenue, byPacks, byCost]
  const groups = [needed, stock, incoming].map(totals => venues.map((v, i) => [v, totals[i]!] as const))
  return { files, sources, groups, venue, shortage, print: packs * 10, cost, balance }
}

type Scenario = ReturnType<typeof festivalFixtures>
const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex')

export function verifyFestivalSummary(summary: string, data: Scenario) {
  const clean = summary.replace(/[,，](?=\d{3}(?!\d))/g, '')
  assert(clean.includes(data.venue))
  assert((data.balance < 0 ? /超支|超出|不足|超预算|超额|超了|预算差|超限/ : /余|结余|剩|节省/).test(clean))
  for (const n of [data.shortage, data.print, data.cost, Math.abs(data.balance)])
    assert(new RegExp('(^|[^0-9])' + n + '(?![0-9])').test(clean))
}

// A table is accepted only if it is on its own sheet, all venue/value pairs
// match, and the corresponding native chart references both columns.
export function verifyFestivalWorkbook(bytes: Buffer, data: Scenario) {
  const names = excelSheet(bytes).names
  const parts = officeParts(bytes, 'xl/workbook.xml')
  const sheets = names.slice(1).map(n => excelSheet(bytes, n).rows.slice(1))
  const seen = new Set<number>()
  for (const group of data.groups) {
    const i = sheets.findIndex((rows, j) => !seen.has(j) && rows.length === group.length &&
      group.every(([v, n]) => rows.some(r => r.length === 2 && r[0] === v && r[1] === String(n))))
    assert(i >= 0)
    seen.add(i)
    const formulas: string[] = []
    let current = ''
    parts.read('xl/charts/chart' + (i + 1) + '.xml', 'chartSpace', {
      open(tag) { if (tag === 'f') current = '' },
      text(s) { current += s },
      close(tag) { if (tag === 'f') formulas.push(current) },
    })
    for (const col of ['A', 'B']) assert(formulas.includes("'" + names[i + 1] + "'!$" + col + '$2:$' + col + '$4'))
  }
  return seen.size
}

export function verifyFestivalPages(text: string, data: Scenario) {
  const pages = text.split(/\[PDF · 第 \d+ 页\]\n/).slice(1)
  const used = new Set<number>()
  for (const group of data.groups) {
    const i = pages.findIndex((s, j) => !used.has(j) && group.every(([v, n]) =>
      s.split('\n').some(line => line.replace(/\s/g, '') === v + n)))
    assert(i >= 0)
    used.add(i)
  }
  assert(pages.length >= 4)
  return pages.length
}

export async function runEndurance(env: Record<string, string | undefined>, opts: { root?: string; timeout?: number } = {}) {
  const { ODE_WORK_MODEL: model, ODE_WORK_API_KEY: key, ODE_WORK_BASE_URL: url } = env
  if (!model || !url || !key) return { status: 'skipped' as const }
  const approvals: string[] = []
  let calls = 0, stage = 'configuration', cwd: string | undefined
  try {
    const cfg = endpoint(model, key, url)
    assert(pdfExtractor())
    const provider = createOpenAICompatible({
      name: 'endurance', baseURL: cfg.url, apiKey: cfg.key,
      fetch: (input, init) => {
        assert.equal(input instanceof Request ? input.url : String(input), cfg.url + '/chat/completions')
        assert.equal(init?.method, 'POST')
        assert(++calls <= 60)
        return fetch(input, { ...init, redirect: 'error' })
      },
    })
    stage = 'fixtures'
    cwd = await fs.realpath(await fs.mkdtemp(path.join(opts.root ?? os.tmpdir(), 'festival-')))
    const data = festivalFixtures()
    for (const [file, contents] of Object.entries(data.files)) await fs.writeFile(path.join(cwd, file), contents, { flag: 'wx' })
    const session = createSession({
      model: provider.chatModel(cfg.model), cwd, home: cwd, agents: BUILTIN_ROLES.filter(isTeamReader),
      tools: [readTool, writeTool], store: new MemorySessionStore(), mode: 'default', skillDirs: [],
      experience: false, memory: false, disableAllHooks: true, askUser: false, skillTool: false,
      maxSteps: 14, stream: { maxRetries: 0, resumeTries: 0, headerTimeoutMs: opts.timeout ?? 90000 },
      toolGuard(tool, input) {
        if (['Task', 'WorkTeam', 'OfficeExport', 'OfficePDF'].includes(tool)) return
        const file = (input as Record<string, unknown>).file_path
        if (typeof file === 'string' && Object.hasOwn(data.files, file) &&
            (tool === 'Read' || (tool === 'AnalyzeTable' && file.endsWith('.csv')))) return
        return 'Tool or file outside this exercise.'
      },
    })
    stage = 'assignment'
    let receipt, stopped = false
    const signal = AbortSignal.timeout(opts.timeout ?? 480_000)
    for await (const event of session.send(festivalTask, { team: 'work', workLong: true, signal })) {
      if (event.type === 'subagent.start') stage = event.role
      if (event.type === 'permission.request') {
        const args = event.input as Record<string, unknown>
        const allowed = !approvals.length && event.name === 'OfficeExport' && args.name === name && args.format === 'xlsx' ||
          approvals.length === 1 && event.name === 'OfficePDF' && args.file_path === name + '.xlsx'
        if (allowed) approvals.push(event.name)
        session.respond(event.requestId, allowed ? 'approve' : 'deny')
      }
      if (event.type === 'tool.result' && event.name === 'WorkTeam' && !event.isError) receipt = JSON.parse(event.output)
      if (event.type === 'done') stopped = event.reason === 'stop'
    }
    stage = 'delivery'
    assert(stopped && receipt?.status === 'done' && receipt.long)
    assert.deepEqual(approvals, ['OfficeExport', 'OfficePDF'])
    assert.deepEqual(receipt.files.map((f: { format: string }) => f.format), ['xlsx', 'pdf'])
    stage = 'handoffs'
    const tasks = receipt.tasks as SplitTaskState[]
    assert(tasks.at(-1)?.workKind === 'review' && tasks.at(-1)?.status === 'done')
    const waves = [...new Set(tasks.map(t => t.wave))].map(w => tasks.filter(t => t.wave === w).length)
    assert(waves.length >= 6 && tasks.length > 8)
    assert.deepEqual(new Set(receipt.sources.map((s: { ref: string }) => s.ref)), new Set(data.sources))
    stage = 'answer'
    verifyFestivalSummary(receipt.summary, data)
    let charts = 0, pages = 0
    for (const file of receipt.files) {
      stage = 'read back ' + file.format
      assert.equal(file.path, name + '.' + file.format)
      const bytes: Buffer = await fs.readFile(path.join(cwd, file.path))
      assert.equal(digest(bytes), file.digest)
      if (file.format === 'xlsx') charts = verifyFestivalWorkbook(bytes, data)
      else pages = verifyFestivalPages((await documentText(file.path, bytes)).text, data)
    }
    return {
      status: 'passed' as const, calls, approvals, tasks: tasks.length, waves, charts, pages,
      sources: data.sources, venue: data.venue, shortage: data.shortage, print: data.print, cost: data.cost, balance: data.balance,
    }
  } catch {
    return { status: 'failed' as const, stage, calls, approvals }
  } finally {
    if (cwd && !opts.root) await fs.rm(cwd, { recursive: true, force: true })
  }
}
