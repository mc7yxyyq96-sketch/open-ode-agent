/** A synthetic live decision exercise. Only runs against an explicitly configured
 * endpoint. A provider may charge for calls. Never log prompts or credentials. */
import assert from 'node:assert/strict'
import { createHash, randomInt } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { BUILTIN_ROLES, createSession, isTeamReader, MemorySessionStore, readTool, writeTool, type SplitTaskState } from '../src'
import { documentText } from '../src/tools/work-document'
import { endpoint } from './work-model-check'

const prices = 'charges.csv', terms = 'receiving.txt', name = '巡展运输选择'
export const councilRequest = [
  '文化馆的流动展要一次送达。有人建议直接选总价最低的承运商，按场馆签收规则，这个建议可行吗？',
  '请分别核算 charges.csv 所有行按承运商分组的金额合计，查阅 receiving.txt 的签收时限、运力和预算。',
  '按满足所有要求的最低总价推荐一家，列出可行备选及两家差价。摘要第一句写推荐方、全包金额和预计完成签收时刻。',
  '正文中逐家列出全包报价、可装箱数、到馆时间、签收时刻和判断依据。时间用 HH:MM 表示。只导出一份 Word，文件名为巡展运输选择.docx。',
].join('')

const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
function shuffle<T>(values: T[]) {
  for (let i = values.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    const tmp = values[i]!
    values[i] = values[j]!
    values[j] = tmp
  }
  return values
}
function clock(minutes: number) {
  return [Math.floor(minutes / 60), minutes % 60].map(t => String(t).padStart(2, '0')).join(':')
}

/** Two cheap alternatives fail different constraints. Of the other two,
 * the cheapest finishes exactly at the inclusive deadline. */
export function exhibitionFixture() {
  const count = randomInt(15, 30), unload = randomInt(3, 7) * 5
  const deadline = randomInt(14, 18) * 60 + randomInt(0, 4) * 15
  const base = randomInt(415, 525), budget = base + 375
  const carriers = shuffle(['青屿', '和风', '明峰', '长桥'])
  const fees: string[] = []
  const quotes = carriers.map((carrier, i) => {
    const total = base + i * 90 + randomInt(0, 45)
    const capacity = i === 1 ? count - 1 : count + randomInt(0, 5)
    const end = deadline + [randomInt(1, 4) * 5, -15, 0, -randomInt(4, 9) * 5][i]!
    const arrival = end - unload
    const service = randomInt(35, 95), coverage = randomInt(15, 55)
    fees.push(carrier + ',运输,' + (total - service - coverage), carrier + ',装卸,' + service, carrier + ',保险,' + coverage)
    return { carrier, total, capacity, arrival: clock(arrival), end: clock(end) }
  })
  const csv = '承运商,项目,金额\n' + shuffle(fees).join('\n') + '\n'
  const note = [
    '流动展收货约定',
    '本批共 ' + count + ' 箱，必须由一家承运商一次送达，不能拆分。全包费用不得超过 ' + budget + ' 元。',
    'charges.csv 各行均为本批应付金额，单位为人民币元，已含税，无其他费用。',
    '所有时刻均为收货当天的本地时间。到馆后还须 ' + unload + ' 分钟卸车和清点，结束才能签收。',
    '最晚签收时刻为 ' + clock(deadline) + '，恰好在截止时刻完成也可接收。',
    ...shuffle(quotes.slice()).map(q => q.carrier + '可装 ' + q.capacity + ' 箱，预计 ' + q.arrival + ' 到馆。'),
  ].join('\n') + '\n'
  return { count, unload, budget, deadline: clock(deadline), quotes, csv, note }
}

type Fixture = ReturnType<typeof exhibitionFixture>
const includesAmount = (s: string, n: number) => new RegExp('(^|[^0-9])' + n + '(?![0-9])').test(s)
export function verifyDecision(data: Fixture, summary: string, body: string) {
  const [, , winner, alternate] = data.quotes
  const first = summary.split(/[。！？\n]/)[0]!
  assert(first.includes(winner!.carrier) && includesAmount(first, winner!.total) && first.includes(winner!.end))
  assert(body.includes(summary))
  for (const q of data.quotes) {
    assert(body.includes(q.carrier) && includesAmount(body, q.total) && body.includes(q.arrival) && body.includes(q.end))
  }
  assert(includesAmount(body, alternate!.total - winner!.total))
  assert(includesAmount(body, data.count) && includesAmount(body, data.count - 1))
}

export function verifyCouncilTrail(tasks: SplitTaskState[]) {
  assert(tasks.length >= 5 && tasks.length <= 16)
  const ids = tasks.map(t => t.id)
  assert.equal(new Set(ids).size, ids.length)
  const sourceNames = new Set([prices, terms])
  for (const [i, task] of tasks.entries()) {
    assert(task.superseded || task.status === 'done')
    assert(task.from?.every(id => ids.slice(0, i).includes(id)) ?? true)
    assert(task.sourceRefs?.every(ref => sourceNames.has(ref)) ?? true)
  }
  const views = tasks.filter(t => t.council === 'propose' || t.council === 'challenge')
  assert.equal(views.length, 2)
  assert.equal(new Set(views.map(t => t.council)).size, 2)
  assert.equal(views[0]!.wave, views[1]!.wave)
  assert.deepEqual(views[0]!.from, views[1]!.from)
  assert(views.every(t => !!t.sourceRefs?.length && !!t.from?.length && !!t.report?.trim() &&
    (t.verdict === 'support' || t.verdict === 'object')))
  const objections = views.filter(t => t.verdict === 'object')
  for (const item of objections) {
    const source = tasks[(item.objection ?? 0) - 1]
    assert(source && !source.council && !source.superseded && item.from?.includes(source.id))
    assert(source.sourceRefs?.some(ref => item.sourceRefs?.includes(ref)))
  }
  const resolution = tasks.filter(t => t.council === 'resolve')
  assert.equal(resolution.length, objections.length ? 1 : 0)
  for (const t of resolution) {
    assert(t.verdict === 'resolved' && !!t.sourceRefs?.length && !!t.report?.trim())
    for (const item of objections) {
      assert(t.from?.includes(item.id))
      const disputed = tasks[item.objection! - 1]!.sourceRefs!.filter(ref => item.sourceRefs!.includes(ref))
      assert(disputed.length && disputed.every(ref => t.sourceRefs?.includes(ref)))
    }
  }
  const audits = tasks.filter(t => t.council === 'audit')
  assert(audits.length === 1 || audits.length === 2)
  assert(audits.every(t => t.draft && /^[a-f0-9]{64}$/.test(t.draft.digest)))
  assert(audits.every(t => [...views, ...resolution].every(item => t.from?.includes(item.id))))
  if (audits.length === 2) {
    assert.equal(audits[0]!.verdict, 'revise')
    assert.notEqual(audits[0]!.draft!.digest, audits[1]!.draft!.digest)
  }
  const final = audits.at(-1)!
  assert.equal(final, tasks.at(-1))
  assert(final.verdict === 'accept' && !!final.report?.trim() && !final.superseded)
  return tasks.map(({ council, workKind, verdict, objection, draft, from, wave, sourceRefs }) => ({
    role: council ?? workKind, verdict, objection, draftDigest: draft?.digest, wave, sources: sourceRefs, from: from?.map(id => ids.indexOf(id) + 1),
  }))
}

export async function runCouncil(env: Record<string, string | undefined>, opts: { root?: string; timeout?: number } = {}) {
  const { ODE_WORK_MODEL: model, ODE_WORK_API_KEY: key, ODE_WORK_BASE_URL: url } = env
  if (!model || !key || !url) return { status: 'skipped' as const }
  let calls = 0, stage = 'configuration', root: string | undefined
  const approvals: string[] = []
  try {
    const cfg = endpoint(model, key, url)
    const provider = createOpenAICompatible({
      name: 'council', baseURL: cfg.url, apiKey: cfg.key,
      fetch: (input, init) => {
        assert.equal(input instanceof Request ? input.url : String(input), cfg.url + '/chat/completions')
        assert.equal(init?.method, 'POST')
        assert(++calls <= 48)
        return fetch(input, { ...init, redirect: 'error' })
      },
    })
    stage = 'fixtures'
    const exercise = exhibitionFixture()
    root = await fs.realpath(await fs.mkdtemp(path.join(opts.root ?? os.tmpdir(), 'exhibition-')))
    const cwd = path.join(root, 'quotes'), home = path.join(root, 'home')
    await fs.mkdir(cwd)
    await fs.mkdir(home)
    await fs.writeFile(path.join(cwd, prices), exercise.csv, { flag: 'wx' })
    await fs.writeFile(path.join(cwd, terms), exercise.note, { flag: 'wx' })
    const output = name + '.docx'
    const files = [prices, terms]
    const session = createSession({
      model: provider.chatModel(cfg.model), cwd, home, agents: BUILTIN_ROLES.filter(isTeamReader),
      tools: [readTool, writeTool], store: new MemorySessionStore(), mode: 'default', skillDirs: [],
      memory: false, memoryAutoLearn: false, disableAllHooks: true, askUser: false, skillTool: false,
      maxSteps: 12, stream: { maxRetries: 0, resumeTries: 0, headerTimeoutMs: opts.timeout ?? 90_000 },
      toolGuard(tool, input) {
        if (tool === 'Task' || tool === 'WorkTeam') return
        const args = input as Record<string, unknown>
        if (tool === 'Read' && files.some(f => args.file_path === f || args.file_path === path.join(cwd, f))) return
        if (tool === 'AnalyzeTable' && args.file_path === prices) return
        if (tool === 'OfficeExport' && args.name === name && args.format === 'docx') return
        return 'Tool or file outside this exercise.'
      },
    })
    const signal = AbortSignal.timeout(opts.timeout ?? 480_000)
    let accepted = false, stopped = false, receipt
    stage = 'council'
    for await (const event of session.send(councilRequest, { team: 'work', workMode: 'council', workLong: true, signal })) {
      if (event.type === 'split.task' && event.task.council === 'audit' &&
          event.task.verdict === 'accept' && event.task.status === 'done') accepted = true
      if (event.type === 'permission.request') {
        const args = event.input as Record<string, unknown>
        const allow = event.name === 'OfficeExport' && event.safety === true && !approvals.length &&
          accepted && args.name === name && args.format === 'docx'
        if (allow) {
          assert.deepEqual((await fs.readdir(cwd)).sort(), files)
          approvals.push(event.name)
        }
        session.respond(event.requestId, allow ? 'approve' : 'deny')
      }
      if (event.type === 'tool.result' && event.name === 'WorkTeam' && !event.isError) receipt = JSON.parse(event.output)
      if (event.type === 'done') stopped = event.reason === 'stop'
    }
    assert(stopped && receipt?.mode === 'council' && receipt.status === 'done' && accepted)
    stage = 'evidence'
    const tasks = verifyCouncilTrail(receipt.tasks)
    assert.equal(receipt.tasks.at(-1)?.draft?.summary, receipt.summary)
    const sources = { [prices]: digest(exercise.csv), [terms]: digest(exercise.note) }
    assert.equal(receipt.sources.length, 2)
    for (const ref of files)
      assert(receipt.sources.some((s: { ref: string; digest: string }) => s.ref === ref && s.digest === sources[ref as keyof typeof sources]))
    const table = receipt.tables.find((r: { path: string; columns: string[] }) =>
      r.path === prices && r.columns[0] === '承运商' && r.columns[1] === 'sum(金额)')
    assert(table && !table.truncated && table.values.length === exercise.quotes.length && table.digest === sources[prices])
    assert.deepEqual(Object.fromEntries(table.values), Object.fromEntries(exercise.quotes.map(q => [q.carrier, q.total])))
    stage = 'DOCX readback'
    assert.deepEqual(approvals, ['OfficeExport'])
    assert.deepEqual((await fs.readdir(cwd)).sort(), [...files, output].sort())
    assert.equal(await fs.readFile(path.join(cwd, prices), 'utf8'), exercise.csv)
    assert.equal(await fs.readFile(path.join(cwd, terms), 'utf8'), exercise.note)
    assert.equal(receipt.files.length, 1)
    const file = receipt.files[0]
    assert.equal(file.format, 'docx')
    assert.equal(file.path, output)
    const bytes = await fs.readFile(path.join(cwd, output))
    assert.equal(file.digest, digest(bytes))
    assert.equal(file.bytes, bytes.byteLength)
    const text = (await documentText(output, bytes)).text
    assert(files.every(ref => text.includes(ref) && text.includes(sources[ref as keyof typeof sources])))
    stage = 'decision'
    verifyDecision(exercise, receipt.summary, text)
    return {
      status: 'passed' as const, calls, approvals, tasks, acceptedBeforeExport: accepted, sources,
      options: exercise.quotes, constraints: { count: exercise.count, unload: exercise.unload, deadline: exercise.deadline, budget: exercise.budget },
      docx: { digest: file.digest as string, bytes: bytes.byteLength },
    }
  } catch {
    return { status: 'failed' as const, stage, calls, approvals }
  } finally {
    if (root && !opts.root) await fs.rm(root, { recursive: true, force: true })
  }
}
