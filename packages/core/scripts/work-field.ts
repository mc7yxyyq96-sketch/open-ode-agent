/** Optional, billable model check. Uses fresh synthetic data and an isolated
 * home. No model prompt, URL, key, personal document or response body in logs. */
import { createHash, randomInt } from 'node:crypto'
import { strict as assert } from 'node:assert'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { BUILTIN_ROLES, createSession, isTeamReader, MemorySessionStore, readTool, writeTool } from '../src'
import { documentText } from '../src/tools/work-document'
import { excelSheet } from '../src/tools/work-document-sheet'
import { endpoint } from './work-model-check'

export function generateStock() {
  const names = ['冲压', '焊接', '装配']
  const totals = names.map((_, i) => 310 + 60 * i + randomInt(0, 29))
  const stock = ['工区,类别,数量,状态']
  const offset = randomInt(names.length)
  const valid = names.map((name, i) => {
    const qty = totals[(offset + i) % names.length]!
    const returned = randomInt(8, 46)
    stock.push(name + ',领料,' + (qty + returned) + ',过账', name + ',退料,-' + returned + ',过账')
    return [name, qty] as const
  })
  const winner = valid.find(r => r[1] === Math.max(...totals))!
  stock.push(winner[0] + ',退料,-200,撤销')
  const files = {
    '出入库.csv': stock.join('\n'),
    '盘点.md': '本次核算对象是镀锌板。数量单位为张。每个工区的净领用上限为 400 张。',
    '口径.html': '<!doctype html><meta charset="utf-8"><h1>账务说明</h1><details><summary>净领用口径</summary>只计入过账记录。退料已是负数，直接与领料数量求和。撤销单据全部剔除。</details>',
  }
  return { files, valid, winner, excess: winner[1] - 400 }
}

export const fieldTask = '帮仓库核对出入库.csv。请查盘点.md，并用本地浏览器展开口径.html 的折叠说明。按工区核算净领用量，指出哪个工区超限、用了多少张、超了多少张。生成 Excel 明细和 PowerPoint 演示文稿。'

/** A fresh second ledger lives in a specific expandable section. The
 * inactive row would reverse the decision if incorrectly included. */
export function generateQuotaCheck() {
  const data = generateStock()
  const caps = data.valid.map(([group]) => [group, randomInt(400, 422)] as const)
  const body = caps.map(([group, value]) =>
    '<tr><td>' + group + '</td><td>360</td><td>生效</td></tr>' +
    '<tr><td>' + group + '</td><td>' + (value - 360) + '</td><td>生效</td></tr>').join('')
  data.files['盘点.md'] = '本次核算对象为镀锌板，单位为张。净领用只计算过账记录，退料按原负数相加。每个工区的限额为本期生效额度之和，失效额度须剔除。'
  data.files['口径.html'] = '<!doctype html><meta charset="utf-8"><h1>额度登记</h1><details><summary>上期额度</summary>历史限额一律为 600 张。</details>' +
    '<details><summary>本期额度</summary><table><tr><th>工区</th><th>额度</th><th>状态</th></tr>' + body +
    '<tr><td>' + data.winner[0] + '</td><td>210</td><td>失效</td></tr></table></details>'
  const excess = data.winner[1] - caps.find(([name]) => name === data.winner[0])![1]
  return { ...data, caps, excess }
}

const quotaTask = '核对镀锌板净领用。读盘点.md 确认口径，用本地浏览器只展开口径.html 的“本期额度”，在网页可见表中按工区合计生效额度。按工区核算出入库.csv 中过账记录的净领用量，指出哪个工区超限、领用了多少张、超了多少张。导出带柱状图的 Excel 工作簿和 PowerPoint 演示文稿，包含两组汇总。'

/** Verify pairs in a real data table. Numbers scattered in prose are insufficient. */
export async function verifyStockFile(file: string, bytes: Buffer, valid: ReturnType<typeof generateStock>['valid'], chart = false) {
  const matches = (rows: string[][]) => valid.every(([group, qty]) =>
    rows.some(row => row[0] === group && row[1] === String(qty)))
  if (file.endsWith('.xlsx')) {
    const { names } = excelSheet(bytes)
    return names.slice(1).some((name, index) => matches(excelSheet(bytes, name).rows) &&
      (!chart || bytes.includes('xl/charts/chart' + (index + 1) + '.xml')))
  }
  const { text } = await documentText(file, bytes)
  return text.split('[PPTX · ').some(page => matches(page.split('\n').map(line => line.split('\t'))))
}

type FieldOptions = { root?: string; timeout?: number; canvas?: boolean }
export async function runField(env: Record<string, string | undefined>, opts: FieldOptions = {}) {
  const { ODE_WORK_BASE_URL: url, ODE_WORK_MODEL: model, ODE_WORK_API_KEY: key } = env
  if (!url || !model || !key) return { status: 'skipped' as const }
  let stage = 'configuration', count = 0
  const approvals: string[] = []
  const tools: string[] = []
  let cwd: string | undefined
  try {
    const cfg = endpoint(model, key, url)
    const provider = createOpenAICompatible({
      name: 'field', baseURL: cfg.url, apiKey: cfg.key,
      fetch: (input, init) => {
        assert.equal(input instanceof Request ? input.url : String(input), cfg.url + '/chat/completions')
        assert.equal(init?.method, 'POST')
        assert(++count <= 30)
        return fetch(input, { ...init, redirect: 'error' })
      },
    })
    const quota = opts.canvas ? generateQuotaCheck() : undefined
    const data = quota ?? generateStock()
    stage = 'fixtures'
    cwd = await fs.realpath(await fs.mkdtemp(path.join(opts.root ?? os.tmpdir(), 'stock-')))
    for (const [name, content] of Object.entries(data.files)) await fs.writeFile(path.join(cwd, name), content, { flag: 'wx' })
    let expanded = false, readNote = false
    const session = createSession({
      model: provider.chatModel(cfg.model), cwd, home: cwd, agents: BUILTIN_ROLES.filter(isTeamReader),
      tools: [readTool, writeTool], store: new MemorySessionStore(), mode: 'default', skillDirs: [],
      experience: false, memory: false, disableAllHooks: true, askUser: false, skillTool: false,
      maxSteps: 7, stream: { maxRetries: 0, resumeTries: 0, headerTimeoutMs: opts.timeout ?? 90000 },
      toolGuard(name, input) {
        if (['Task', 'WorkTeam', 'OfficeExport', 'OfficeSlides'].includes(name)) return
        const { file_path: file, expand, expandTitle } = input as Record<string, unknown>
        if (name === 'Read' && file === '盘点.md') readNote = true
        if (name === 'BrowserInspect' && file === '口径.html' && (quota ? expandTitle === '本期额度' : expand === true)) expanded = true
        if (name === 'BrowserInspect' && file === '口径.html') return
        if (name === 'AnalyzeTable' && file === '出入库.csv') return
        if (name === 'Read' && (file === '盘点.md' || file === '出入库.csv')) return
        return 'Unavailable in the stock check.'
      },
    })
    stage = 'assignment'
    let receipt, success = false
    for await (const event of session.send(quota ? quotaTask : fieldTask, { team: 'work', signal: AbortSignal.timeout(opts.timeout ?? 300_000) })) {
      if (event.type === 'subagent.start') stage = event.role
      if (event.type === 'permission.request') {
        const args = event.input as Record<string, unknown>
        const allowed = (event.name === 'BrowserInspect' && args.file_path === '口径.html' && (!quota || !args.expand)) ||
          (event.name === 'OfficeExport' && args.format === 'xlsx') || event.name === 'OfficeSlides'
        if (allowed) approvals.push(event.name)
        session.respond(event.requestId, allowed ? 'approve' : 'deny')
      }
      if (event.type === 'tool.result' && !event.isError) {
        tools.push(event.name)
        if (event.name === 'WorkTeam') receipt = JSON.parse(event.output)
      }
      if (event.type === 'done') success = event.reason === 'stop'
    }
    stage = 'verified delivery'
    assert(success && receipt?.status === 'done' && readNote && expanded)
    assert(['BrowserInspect', 'OfficeExport', 'OfficeSlides'].every(name => approvals.includes(name)))
    assert(['BrowserInspect', 'AnalyzeTable', 'Read', 'OfficeExport', 'OfficeSlides'].every(name => tools.includes(name)))
    assert(receipt.tasks.at(-1)?.workKind === 'review' && receipt.tasks.at(-1).status === 'done')
    assert.deepEqual(receipt.files.map((f: { format: string }) => f.format), ['xlsx', 'pptx'])
    stage = 'answer'
    const has = (s: string, n: number) => new RegExp('(^|[^0-9])' + n + '(?![0-9])').test(s)
    assert(receipt.summary.includes(data.winner[0]) && has(receipt.summary, data.winner[1]) && has(receipt.summary, data.excess))
    for (const file of receipt.files) {
      stage = 'read back ' + file.format
      assert.equal(path.basename(file.path), file.path)
      const bytes: Buffer = await fs.readFile(path.join(cwd, file.path))
      assert.equal(createHash('sha256').update(bytes).digest('hex'), file.digest)
      assert(await verifyStockFile(file.path, bytes, data.valid, !!quota))
      if (quota) assert(await verifyStockFile(file.path, bytes, quota.caps, true))
    }
    return { status: 'passed' as const, calls: count, approvals, tools, tasks: receipt.tasks.length,
      planningRetries: receipt.planningRetries ?? 0, totals: data.valid, caps: quota?.caps, excess: data.excess, verified: ['xlsx', 'pptx'] }
  } catch {
    return { status: 'failed' as const, stage, calls: count, tools, approvals }
  } finally {
    if (cwd && !opts.root) await fs.rm(cwd, { recursive: true, force: true })
  }
}
