/** Two real WorkTeam turns against synthetic ticket ledgers. No model answers
 * are scripted here. An explicitly configured provider may bill for requests. */
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomInt } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { BUILTIN_ROLES, createSession, isTeamReader, readTool, saveWorkBaseline, SqliteSessionStore, workBaselines, writeTool, type SplitTaskState } from '../src'
import { applicableBaselines } from '../src/engine/work-baselines'
import { FieldCipher } from '../src/enterprise/at-rest'
import { endpoint } from './work-model-check'

const file = 'tickets.csv'
const name = 'FestivalTickets'
const task = 'For our community music festival, sum Tickets by Stage across all rows of tickets.csv using a single grouped sum. Include all stages.'
export const firstRequest = task + ' Give each stage and total in the summary. Do not export anything.'
export const nextRequest = task + ' Compare with the approved project baseline. In the summary report each stage, previous and current totals and signed changes. Identify new and absent stages without treating missing data as zero. Export only a PNG comparison chart named FestivalTickets.png with a concise title.'

function shuffle<T>(a: T[]) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    const prev = a[i]!
    a[i] = a[j]!
    a[j] = prev
  }
  return a
}

type Totals = Record<string, number>
const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')

export function ticketFixtures() {
  const stages = shuffle(['River', 'Lake', 'Hill', 'Plaza', 'Park'])
  const old: Totals = {}, now: Totals = {}
  for (const [i, label] of stages.entries()) {
    const n = randomInt(120, 160) + i * 75
    if (i !== 4) old[label] = n
    if (i !== 3) now[label] = n + (i === 0 ? randomInt(14, 27) : i === 1 ? -randomInt(15, 29) : 0)
  }
  const csv = (data: Totals) => {
    const rows: string[] = []
    for (const [label, total] of Object.entries(data)) {
      const a = randomInt(20, 45), b = randomInt(40, 65)
      rows.push(label + ',A,' + a, label + ',B,' + b, label + ',C,' + (total - a - b))
    }
    return 'Stage,Batch,Tickets\n' + shuffle(rows).join('\n') + '\n'
  }
  const rows = stages.map(key => {
    const before = old[key] ?? null, after = now[key] ?? null
    return { key, before, after, delta: before === null || after === null ? null : after - before }
  })
  return { old, now, rows, prior: csv(old), current: csv(now) }
}

type Fixture = ReturnType<typeof ticketFixtures>
type Change = Fixture['rows'][number]
type Insight = {
  path: string; verified: boolean; beforeDigest: string; digest: string; groupBy: string; rows: Change[]
}

export function verifyTicketChanges(data: Fixture, check: Insight) {
  assert(check.verified && check.path === file && check.groupBy === 'Stage')
  assert.equal(check.digest, digest(data.current))
  assert.equal(check.beforeDigest, digest(data.prior))
  const order = (a: Change, b: Change) => a.key.localeCompare(b.key)
  assert.deepEqual(check.rows.slice().sort(order), data.rows.slice().sort(order))
}

export async function runInsight(env: Record<string, string | undefined>, opts: { root?: string; timeout?: number } = {}) {
  const { ODE_WORK_MODEL: model, ODE_WORK_API_KEY: key, ODE_WORK_BASE_URL: url } = env
  if (!model || !key || !url) return { status: 'skipped' as const }
  let calls = 0, stage = 'configuration', root: string | undefined, store: SqliteSessionStore | undefined
  const approvals: string[] = []
  const recalculations: { rows: number; groups: number; digest: string }[] = []
  try {
    const cfg = endpoint(model, key, url)
    const provider = createOpenAICompatible({
      name: 'insight', baseURL: cfg.url, apiKey: cfg.key,
      fetch: (input, init) => {
        assert.equal(input instanceof Request ? input.url : String(input), cfg.url + '/chat/completions')
        assert.equal(init?.method, 'POST')
        assert(++calls <= 35)
        return fetch(input, { ...init, redirect: 'error' })
      },
    })
    stage = 'fixtures'
    const data = ticketFixtures()
    root = await fs.realpath(await fs.mkdtemp(path.join(opts.root ?? os.tmpdir(), 'festival-')))
    const cwd = path.join(root, 'ledger'), home = path.join(root, 'home')
    await fs.mkdir(cwd)
    await fs.mkdir(home)
    const pathname = path.join(cwd, file)
    const database = path.join(root, 'session.db')
    const cipherKey = randomBytes(32)
    const open = () => new SqliteSessionStore(database, { cipher: new FieldCipher(cipherKey) })
    const create = (db: SqliteSessionStore) => createSession({
      model: provider.chatModel(cfg.model), cwd, home, agents: BUILTIN_ROLES.filter(isTeamReader),
      tools: [readTool, writeTool], store: db, mode: 'default', skillDirs: [],
      experience: true, memory: true, memoryAutoLearn: false, disableAllHooks: true, askUser: false, skillTool: false,
      maxSteps: 12, stream: { maxRetries: 0, resumeTries: 0, headerTimeoutMs: opts.timeout ?? 90_000 },
      toolGuard(tool, input) {
        if (['Task', 'WorkTeam', 'PastChats'].includes(tool)) return
        const args = input as Record<string, unknown>
        if (tool === 'Read' && (args.file_path === file || args.file_path === pathname)) return
        if (tool === 'AnalyzeTable' && args.file_path === file) return
        if (tool === 'OfficeGraphic' && args.name === name) return
        return 'Tool or file outside this exercise.'
      },
    })
    const signal = AbortSignal.timeout(opts.timeout ?? 480_000)
    async function run(session: ReturnType<typeof create>, current: boolean) {
      let receipt, stopped = false
      for await (const event of session.send(current ? nextRequest : firstRequest, { team: 'work', signal })) {
        if (event.type === 'permission.request') {
          const args = event.input as Record<string, unknown>
          const allow = current && event.name === 'OfficeGraphic' && !approvals.length && args.name === name
          if (allow) approvals.push(event.name)
          session.respond(event.requestId, allow ? 'approve' : 'deny')
        }
        if (event.type === 'tool.result' && event.name === 'AnalyzeTable' && !event.isError) {
          const check = JSON.parse(event.output)
          if (check.verified) recalculations.push({ rows: check.rows, groups: check.groups, digest: check.digest })
        }
        if (event.type === 'tool.result' && event.name === 'WorkTeam' && !event.isError) receipt = JSON.parse(event.output)
        if (event.type === 'done') stopped = event.reason === 'stop'
      }
      assert(stopped && receipt?.status === 'done' && !receipt.lessonsOff)
      const tasks = receipt.tasks as SplitTaskState[]
      const last = tasks.at(-1)!
      assert(last.status === 'done' && last.workKind === 'review' && !last.superseded)
      assert.equal(receipt.samples.length, 1)
      const sample = receipt.samples[0]!
      assert.equal(sample.operation, 'sum')
      assert.equal(sample.value, 'Tickets')
      assert.equal(sample.groupBy, 'Stage')
      assert.equal(sample.path, file)
      assert.equal(sample.digest, digest(current ? data.current : data.prior))
      assert.equal(sample.values.length, 4)
      assert.deepEqual(Object.fromEntries(sample.values), current ? data.now : data.old)
      return { tasks, files: receipt.files, insights: receipt.insights as Insight[] | undefined, summary: String(receipt.summary) }
    }
    await fs.writeFile(pathname, data.prior, { flag: 'wx' })
    store = open()
    stage = 'first run'
    const first = create(store)
    const baseline = await run(first, false)
    assert(!baseline.insights?.length && !baseline.files.length && !approvals.length)
    assert.deepEqual(await fs.readdir(cwd), [file])
    assert.deepEqual(recalculations, [])
    stage = 'explicit project pin'
    assert(first.canReadWorkLibrary())
    const candidate = workBaselines(store, first.id, true).items.find(item => item.status === 'candidate')
    assert(candidate && candidate.groups === 4)
    assert(!applicableBaselines(store, first.id, true, firstRequest).length)
    assert(saveWorkBaseline(store, first.id, true, { action: 'save', id: candidate.id, revision: candidate.revision }))
    store.close()
    store = undefined
    stage = 'new chat after SQLite reopen'
    await fs.writeFile(pathname, data.current)
    store = open()
    const second = create(store)
    assert.notEqual(first.id, second.id)
    assert(second.canReadWorkLibrary())
    const selected = applicableBaselines(store, second.id, true, nextRequest)
    assert.equal(selected.length, 1)
    assert.equal(selected[0]!.digest, digest(data.prior))
    stage = 'privacy checks'
    assert(!applicableBaselines(store, second.id, false, nextRequest).length)
    assert(!applicableBaselines(store, second.id, true, nextRequest.replace(file, 'old-' + file)).length)
    store.create({ id: 'outside', cwd: home, model: 'other', createdAt: new Date().toISOString() })
    assert(!applicableBaselines(store, 'outside', true, nextRequest).length)
    store.updateMeta(first.id, { memory: false })
    assert(!applicableBaselines(store, second.id, true, nextRequest).length)
    store.updateMeta(first.id, { memory: true })
    assert.deepEqual(applicableBaselines(store, second.id, true, nextRequest), selected)
    stage = 'second run'
    const result = await run(second, true)
    stage = 'comparison'
    assert.equal(result.insights?.length, 1)
    const check = result.insights![0]!
    verifyTicketChanges(data, check)
    assert.deepEqual(recalculations, [{ rows: 12, groups: 4, digest: digest(data.current) }])
    const recheck = result.tasks.filter(t => t.insight && t.status === 'done' && !t.superseded)
    assert.equal(recheck.length, 1)
    assert(result.tasks.at(-1)!.from?.includes(recheck[0]!.id))
    stage = 'summary'
    for (const { key, before, after, delta } of data.rows) {
      assert(result.summary.includes(key))
      for (const n of [before, after, delta]) {
        if (!n) continue
        assert(new RegExp('(^|[^0-9])' + Math.abs(n) + '(?![0-9])').test(result.summary))
      }
    }
    stage = 'PNG readback'
    assert.deepEqual(approvals, ['OfficeGraphic'])
    assert.equal(result.files.length, 1)
    const png = result.files[0]!
    assert.equal(png.format, 'png')
    assert.equal(png.path, name + '.png')
    const bytes = await fs.readFile(path.join(cwd, png.path))
    assert.equal(png.digest, digest(bytes))
    assert.equal(png.bytes, bytes.byteLength)
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    assert.deepEqual((await fs.readdir(cwd)).sort(), [png.path, file].sort())
    assert.equal(await fs.readFile(pathname, 'utf8'), data.current)
    stage = 'forget'
    const active = workBaselines(store, second.id, true).items.find(item => item.status === 'active')
    assert(active && active.sessionId === first.id)
    assert(saveWorkBaseline(store, second.id, true, { action: 'delete', id: active.id, revision: active.revision }))
    store.close()
    store = open()
    assert(!applicableBaselines(store, second.id, true, nextRequest).length)
    if (opts.root) await fs.writeFile(path.join(root, 'prior.csv'), data.prior, { flag: 'wx' })
    return {
      status: 'passed' as const, calls, approvals, tasks: [baseline.tasks.length, result.tasks.length],
      reopened: true, recalculations, blockedRecall: ['disabled', 'different filename', 'outside project', 'source memory off', 'forgotten after reopening'],
      beforeDigest: check.beforeDigest, digest: check.digest, rows: check.rows,
      png: { digest: png.digest, bytes: png.bytes, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) },
    }
  } catch {
    return { status: 'failed' as const, stage, calls, approvals }
  } finally {
    store?.close()
    if (root && !opts.root) await fs.rm(root, { recursive: true, force: true })
  }
}
