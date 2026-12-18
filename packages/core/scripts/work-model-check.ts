import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import { isIPv4 } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { BUILTIN_ROLES, createSession, isTeamReader, MemorySessionStore, readTool, writeTool } from '../src'
import type { SplitTaskState } from '../src/agents/split'
import type { OfficeReceipt } from '../src/tools/work-office'

const csv = 'item,amount\nA,137.50\nB,225.25\nC,42.00\n'
const note = 'All amounts are in CNY, excluding tax. These three invoices are final.'
const expected = 404.75
const request = [
  'Run two parallel research tasks using only the two local files in this workspace.',
  'Use a table task with AnalyzeTable to calculate the sum of amount in invoices.csv and a file task to read notes.txt for the currency and tax basis.',
  'Check the evidence. Include the exact numeric sum, currency and tax basis in the summary.',
  'Export the reviewed results as both Word (.docx) and Excel (.xlsx), using the base name InvoiceReport.',
].join(' ')
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')

// Read only the local ZIP32 entries written by our Office exporter.
function reportContains(bytes: Buffer, format: OfficeReceipt['format'], value: number) {
  for (let offset = 0; bytes.readUInt32LE(offset) === 0x04034b50;) {
    assert.equal(bytes.readUInt16LE(offset + 8), 8)
    const nameStart = offset + 30
    const nameEnd = nameStart + bytes.readUInt16LE(offset + 26)
    const name = bytes.toString('ascii', nameStart, nameEnd)
    const start = nameEnd + bytes.readUInt16LE(offset + 28)
    offset = start + bytes.readUInt32LE(offset + 18)
    const target = format === 'docx' ? name === 'word/document.xml' : /^xl\/worksheets\/sheet\d+\.xml$/.test(name)
    if (!target) continue
    const xml = inflateRawSync(bytes.subarray(start, offset), { maxOutputLength: 4_000_000 }).toString()
    if (xml.includes(format === 'docx' ? String(value) : '<v>' + value + '</v>')) return true
  }
  return false
}

export const workRoles = ['main', 'analyst', 'challenger', 'verifier'] as const
export type WorkRole = typeof workRoles[number]
type Env = Record<string, string | undefined>
type Endpoint = { model: string; key: string; url: string }
type Meter = { requests: number; usageEvents: number; inputTokens: number; outputTokens: number; missingUsage: number }
type Routes = Record<WorkRole, Endpoint>
type Result =
  | { status: 'skipped' }
  | { status: 'failed'; stage: string; calls: number; httpStatus: number }
  | {
      status: 'passed'; endpoints: number; modelNames: number; calls: number; usage: Record<WorkRole, Meter>
      sum: number; maximum?: number; currency: 'CNY'; verifiedFiles: string[]
    }

export function endpoint(model: string, key: string, url: string): Endpoint {
  const base = new URL(url)
  const local = base.hostname === 'localhost' || base.hostname === '[::1]' || (isIPv4(base.hostname) && base.hostname.startsWith('127.'))
  assert(base.protocol === 'https:' || (local && base.protocol === 'http:'))
  assert(!base.username && !base.password && !/[?#]/.test(url))
  assert(model.length <= 200 && !/\s/.test(model) && !/[\r\n]/.test(key))
  return { model, key, url: base.href.replace(/\/+$/, '') }
}

// Only an explicit model-only override can reuse the main endpoint and key.
// Changing the destination requires all three settings before any request starts.
function routes(env: Env): Routes | undefined {
  const model = env.ODE_WORK_MODEL?.trim()
  const key = env.ODE_WORK_API_KEY?.trim()
  const base = env.ODE_WORK_BASE_URL?.trim()
  if (!model || !key || !base) return
  const main = endpoint(model, key, base)
  function child(role: WorkRole) {
    const prefix = 'ODE_WORK_' + role.toUpperCase() + '_'
    const id = env[prefix + 'MODEL']?.trim()
    const url = env[prefix + 'BASE_URL']?.trim()
    const secret = env[prefix + 'API_KEY']?.trim()
    if (env[prefix + 'BASE_URL'] !== undefined || env[prefix + 'API_KEY'] !== undefined) {
      assert(id && url && secret)
      return endpoint(id, secret, url)
    }
    return id ? endpoint(id, main.key, main.url) : main
  }
  return { main, analyst: child('analyst'), challenger: child('challenger'), verifier: child('verifier') }
}

function asRole(s: string): WorkRole {
  const role = workRoles.find(r => r === s)
  assert(role)
  return role
}

function counter(): Meter {
  return { requests: 0, usageEvents: 0, inputTokens: 0, outputTokens: 0, missingUsage: 0 }
}

export async function runWorkCheck(env: Env): Promise<Result> {
  let calls = 0, httpStatus = 0, stage = 'configuration'
  const usage = { main: counter(), analyst: counter(), challenger: counter(), verifier: counter() }
  try {
    const config = routes(env)
    if (!config) return { status: 'skipped' }
    const checkHandoff = workRoles.some(role => config[role] !== config.main)
    const maximum = 225.25
    const question = checkHandoff ? request + ' In ReviewWork, schedule one follow-up table task that receives both initial reports (from 1 and 2) and uses AnalyzeTable with operation max on the amount column before verification. Also include the largest single invoice amount in the final summary.' : request
    const providers = new Map(workRoles.map(role => {
      const { model, key, url } = config[role]
      const provider = createOpenAICompatible({
        name: 'work-' + role, baseURL: url, apiKey: key, includeUsage: true,
        fetch: async (input, init) => {
          const target = input instanceof Request ? input.url : String(input)
          assert.equal(target, url + '/chat/completions')
          assert.equal(init?.method, 'POST')
          assert(calls < 24)
          calls++
          usage[role].requests++
          const response = await fetch(input, { ...init, redirect: 'error' })
          httpStatus = response.status
          return response
        },
      })
      return [role, { model: provider.chatModel(model), id: 'work-' + role + '/' + model }] as const
    }))
    const main = providers.get('main')!
    const roleModels = Object.fromEntries([...providers].map(([role, p]) => [role, p.id]))
    stage = 'temporary fixtures'
    const cwd = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ode-work-live-')))
    try {
      await fs.writeFile(path.join(cwd, 'invoices.csv'), csv)
      await fs.writeFile(path.join(cwd, 'notes.txt'), note)
      const store = new MemorySessionStore()
      const s = createSession({
        model: main.model, modelId: main.id, roleModels, localModel: false,
        resolveModel(id) {
          const match = [...providers.values()].find(p => p.id === id)
          assert(match)
          return match
        },
        cwd, home: cwd, mode: 'default', store, agents: BUILTIN_ROLES.filter(isTeamReader),
        memory: false, experience: false, skillDirs: [], skillTool: false, askUser: false, disableAllHooks: true,
        // Direct writes never pass this guard. Exports target only the disposable directory.
        maxSteps: 8, stream: { maxRetries: 0, resumeTries: 0 }, tools: [readTool, writeTool],
        toolGuard(name, input) {
          if (name === 'Task' || name === 'WorkTeam' || name === 'OfficeExport') return
          const file = (input as { file_path?: string })?.file_path
          if ((name === 'Read' || name === 'AnalyzeTable') && file &&
              ['invoices.csv', 'notes.txt'].some(f => path.resolve(cwd, file) === path.join(cwd, f))) return
          return 'Only the two smoke test fixtures are available.'
        },
      })
      stage = 'team preflight'
      assert.equal(s.teamError('work'), undefined)
      const members = new Map<string, { role: string; input: number; output: number; done: boolean }>()
      let approved = false, read = false, calculated = false, checkedMax = false, reviewed = false, done = false
      let files: OfficeReceipt[] = []
      stage = 'model planning'
      for await (const e of s.send(question, { team: 'work', signal: AbortSignal.timeout(240_000) })) {
        if (e.type === 'subagent.start') {
          stage = asRole(e.role) + ' routing'
          assert.equal(e.model, roleModels[e.role])
          assert.equal(store.get(e.agentId)?.meta.model, e.model)
          members.set(e.agentId, { role: e.role, input: 0, output: 0, done: false })
        }
        if (e.type === 'usage') {
          const role = asRole(e.agent?.role ?? 'main')
          const meter = usage[role]
          assert.equal(e.model ?? main.id, roleModels[role])
          meter.usageEvents++
          meter.inputTokens += e.inputTokens
          meter.outputTokens += e.outputTokens
          if (!e.inputTokens && !e.outputTokens) meter.missingUsage++
          if (e.agent) {
            const member = members.get(e.agent.id)
            assert(member && member.role === role)
            member.input += e.inputTokens
            member.output += e.outputTokens
          }
        }
        if (e.type === 'subagent.done') {
          const member = members.get(e.agentId)
          assert(member && member.role === e.role && member.input === e.inputTokens && member.output === e.outputTokens)
          member.done = e.status === 'done'
          if (member.done && e.role === 'verifier') stage = 'delivery'
        }
        if (e.type === 'permission.request') {
          const allow = !approved && e.name === 'OfficeExport' && (e.input as { format?: string })?.format === 'both'
          if (allow) approved = true
          s.respond(e.requestId, allow ? 'approve' : 'deny')
        }
        if (e.type === 'tool.result' && !e.isError) {
          if (e.name === 'Read' && e.agent?.role === 'analyst' && e.output.includes(note)) read = true
          if (e.name === 'AnalyzeTable') {
            const table = JSON.parse(e.output)
            if (table.path === 'invoices.csv' && table.digest === digest(csv) && table.rows === 3) {
              calculated ||= e.agent?.role === 'analyst' && table.columns[0] === 'sum(amount)' && table.values[0][0] === expected
              checkedMax ||= e.agent?.role === 'challenger' && table.columns[0] === 'max(amount)' && table.values[0][0] === maximum
            }
          }
          if (e.name === 'OfficeExport') files = JSON.parse(e.output).files
          if (e.name === 'WorkTeam') {
            const receipt = JSON.parse(e.output)
            stage = 'reviewed receipts'
            assert.deepEqual(receipt.files, files)
            const tasks: SplitTaskState[] = receipt.tasks
            const first = tasks.filter(t => t.wave === 1)
            const follow = tasks.find(t => t.subagent_type === 'challenger')
            const review = tasks.find(t => t.subagent_type === 'verifier')
            assert(receipt.sessionId === s.id && receipt.workId === e.toolCallId && receipt.status === 'done')
            assert(receipt.sources.some((src: { digest: string }) => src.digest === digest(note)))
            assert(first.length === 2 && tasks.every(t => t.status === 'done'))
            assert(review && tasks.every(t => t === review || review.from?.includes(t.id)))
            assert(receipt.summary.includes(String(expected)) && /CNY/i.test(receipt.summary))
            if (checkHandoff) {
              assert(follow && first.every(t => follow.from?.includes(t.id)))
              assert(receipt.summary.includes(String(maximum)) && /exclud(?:es|ing) tax|before tax|pre-tax|tax.excl|not include tax/i.test(receipt.summary))
            }
            reviewed = true
          }
        }
        if (e.type === 'done') done = e.reason === 'stop'
      }
      if (!done) return { status: 'failed', stage, calls, httpStatus }
      stage = 'evidence and approval'
      assert(read && calculated && approved && reviewed && (!checkHandoff || checkedMax))
      stage = 'role usage'
      assert([...members.values()].every(m => m.done))
      for (const role of workRoles) {
        const meter = usage[role]
        assert.equal(meter.requests, meter.usageEvents)
        if (checkHandoff || role !== 'challenger') assert(meter.requests > 0)
      }
      stage = 'Office receipts'
      assert.equal(files.length, 2)
      for (const type of ['docx', 'xlsx'] as const) {
        stage = type + ' content and checksum'
        const file = files.find(f => f.format === type)
        assert(file && path.basename(file.path) === file.path && file.path.endsWith('.' + type))
        const bytes = await fs.readFile(path.join(cwd, file.path))
        assert.equal(file.bytes, bytes.length)
        assert.equal(file.digest, digest(bytes))
        assert(reportContains(bytes, type, expected))
        if (checkHandoff) assert(reportContains(bytes, type, maximum))
      }
      return {
        status: 'passed', calls, usage, endpoints: new Set(workRoles.map(r => config[r].url)).size,
        modelNames: new Set(workRoles.map(r => config[r].model)).size, sum: expected, currency: 'CNY',
        ...(checkHandoff ? { maximum } : {}), verifiedFiles: files.map(f => f.format),
      }
    } finally {
      await fs.rm(cwd, { recursive: true, force: true })
    }
  } catch {
    // Never print provider errors, assertion text, URLs, model IDs or keys.
    return { status: 'failed', stage, calls, httpStatus }
  }
}
