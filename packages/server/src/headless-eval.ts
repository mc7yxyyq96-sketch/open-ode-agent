/**
 * Evaluation chats for `ode optimize` and harness evolution. Each task runs like `ode run`, inside this server:
 * - a throwaway git worktree of the project (detached at HEAD, under the system temp folder), removed afterwards;
 * - the candidate files are placed in the worktree's `.ode/` (project layer), which the sandbox keeps read-only;
 * - the worktree's settings force the sandbox to workspace-write with the network off for every command;
 * - the chat is headless: approvals are refused, questions skipped; memory and lessons are off for it;
 * - the model calls go through this server's own model layer, so enterprise masking (脱敏) and the outbound
 *   allowlist apply exactly as in a normal chat;
 * - a pass requires a normal chat end and a successful check in the same sandbox with the network off.
 * The chat is deleted when it is done, so it does not appear in the sidebar.
 */
import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { readSettingsText, sandboxedCommand, SandboxUnavailableError, SelfImproveError, writeSettingsJson, type EvalTask, type SandboxSupport, type TaskResult } from '@ode/core'
import { HEADLESS_DENY, headlessAction } from './headless'

const exec = promisify(execFile)

export interface InProcess {
  /** an authorised request to this server */
  request(p: string, init?: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<Response>
}

export interface HeadlessResult {
  reason: string
  answer: string
  costUSD?: number
  tokens?: number
}

/** run one prompt as a headless chat in `cwd`; the chat is deleted afterwards */
export async function headlessTask(d: InProcess, o: { cwd: string; prompt: string; provider?: string; model?: string; timeoutMs: number; signal?: AbortSignal }): Promise<HeadlessResult> {
  if (o.signal?.aborted) return { reason: 'aborted', answer: '' }
  const json = async (res: Response) => {
    const j = (await res.json().catch(() => ({}))) as any
    if (!res.ok) throw new Error(j?.error ?? `HTTP ${res.status}`)
    return j
  }
  const created = await json(await d.request('/api/sessions', { method: 'POST', body: { cwd: o.cwd, mode: 'acceptEdits', memory: false, experience: false, plugins: [], ...(o.provider ? { provider: o.provider } : {}), ...(o.model ? { model: o.model } : {}) } }))
  const id: string = created.meta.id
  const ctl = new AbortController()
  const abort = () => ctl.abort()
  o.signal?.addEventListener('abort', abort)
  const timer = setTimeout(abort, o.timeoutMs)
  let answer = ''
  let sawError = false
  try {
    if (o.signal?.aborted) return { reason: 'aborted', answer }
    const events = await d.request(`/api/sessions/${id}/events`, { signal: ctl.signal })
    if (!events.ok || !events.body) throw new Error(`event stream failed (${events.status})`)
    const reader = events.body.pipeThrough(new TextDecoderStream()).getReader()
    await json(await d.request(`/api/sessions/${id}/messages`, { method: 'POST', body: { text: o.prompt, remember: false } }))
    let buf = ''
    let reason: string | undefined
    while (!reason) {
      const { value, done } = await reader.read().catch((e) => {
        if (ctl.signal.aborted) return { value: undefined, done: true }
        throw e
      })
      if (done) break
      buf += value
      let k: number
      while ((k = buf.indexOf('\n\n')) >= 0 && !reason) {
        const block = buf.slice(0, k)
        buf = buf.slice(k + 2)
        if (/^event:\s*(?!message)/m.test(block)) continue
        const data = block
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).replace(/^ /, ''))
          .join('\n')
        if (!data) continue
        const a = headlessAction(JSON.parse(data))
        if (!a) continue
        if (a.kind === 'text') answer += a.text
        else if (a.kind === 'deny') void d.request(`/api/sessions/${id}/permissions/${a.requestId}`, { method: 'POST', body: { decision: 'deny', message: HEADLESS_DENY } }).catch(() => {})
        else if (a.kind === 'skip') void d.request(`/api/sessions/${id}/questions/${a.requestId}`, { method: 'POST', body: { skipped: true, message: HEADLESS_DENY } }).catch(() => {})
        else if (a.kind === 'error') sawError = true
        else if (a.kind === 'done') reason = sawError && a.reason === 'stop' ? 'error' : a.reason
      }
    }
    void reader.cancel().catch(() => {})
    if (!reason || ctl.signal.aborted) {
      await d.request(`/api/sessions/${id}/abort`, { method: 'POST' }).catch(() => {})
      reason = o.signal?.aborted ? 'aborted' : 'timeout'
    }
    const detail = await json(await d.request(`/api/sessions/${id}`)).catch(() => undefined)
    const u = detail?.meta?.usage
    return { reason, answer, ...(typeof u?.costUSD === 'number' ? { costUSD: u.costUSD } : {}), ...(u ? { tokens: (u.inputTokens ?? 0) + (u.outputTokens ?? 0) } : {}) }
  } finally {
    clearTimeout(timer)
    o.signal?.removeEventListener('abort', abort)
    await d.request(`/api/sessions/${id}`, { method: 'DELETE' }).catch(() => {})
  }
}

/** settings that force the sandbox on, network off, in an evaluation worktree */
function forceSandbox(wt: string) {
  const file = path.join(wt, '.ode', 'settings.json')
  let s: Record<string, unknown> = {}
  try {
    if (fs.existsSync(file)) s = JSON.parse(readSettingsText(file))
  } catch {
    s = {}
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, { ...s, sandbox: { mode: 'workspace-write', network: false } })
}

async function runCheck(command: string, wt: string, timeoutMs: number, support?: SandboxSupport, signal?: AbortSignal): Promise<{ code: number; out: string }> {
  let argv: { file: string; args: string[] }
  try {
    argv = sandboxedCommand(command, { mode: 'workspace-write', network: false, writableRoots: [] }, { cwd: wt, ...(support ? { support } : {}) })
  } catch (e) {
    if (e instanceof SandboxUnavailableError) throw new SelfImproveError(`Evaluation needs the sandbox (network off) and it is not available here: ${e.support.reason ?? 'unavailable'}.`, 'sandbox')
    throw e
  }
  return new Promise((resolve) => {
    const p = spawn(argv.file, argv.args, { cwd: wt, env: { ...process.env, CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    const add = (b: Buffer) => void (out = (out + b.toString('utf8')).slice(-4000))
    p.stdout.on('data', add)
    p.stderr.on('data', add)
    let stopped = false
    const stop = () => {
      stopped = true
      p.kill('SIGKILL')
    }
    const t = setTimeout(stop, timeoutMs)
    signal?.addEventListener('abort', stop, { once: true })
    if (signal?.aborted) stop()
    const finish = (code: number, output: string) => {
      clearTimeout(t)
      signal?.removeEventListener('abort', stop)
      resolve({ code: stopped ? 1 : code, out: stopped ? (signal?.aborted ? 'Cancelled' : 'Timed out') : output })
    }
    p.once('close', (code) => finish(code ?? 1, out))
    p.once('error', (e) => finish(1, String(e.message)))
  })
}

export interface EvaluatorOptions {
  project: string
  provider?: string
  model?: string
  signal?: AbortSignal
  /** sandbox support (tests); default: detected */
  support?: SandboxSupport
}

/** files to place in the worktree for one candidate, relative to it */
export type Overlay = Array<{ rel: string; text: string }>

// A model's prose and a clean stream close are never evidence of a passing check.
export function evaluationVerdict(reason: string, code?: number, cancelled = false): Pick<TaskResult, 'score' | 'verification'> {
  if (cancelled || reason !== 'stop') return { score: 0, verification: 'failed' }
  if (code === undefined) return { score: 0, verification: 'unverified' }
  return code === 0 ? { score: 1, verification: 'passed' } : { score: 0, verification: 'failed' }
}

/** the worktree evaluator shared by optimize and evolve */
export function worktreeEvaluator(d: InProcess, o: EvaluatorOptions): (overlay: Overlay, task: EvalTask) => Promise<TaskResult> {
  return async (overlay, task) => {
    if (o.signal?.aborted) return { score: 0, verification: 'failed', feedback: 'Evaluation cancelled.' }
    const root = (await exec('git', ['-C', o.project, 'rev-parse', '--show-toplevel'], { timeout: 15_000 }).catch(() => {
      throw new SelfImproveError('The project folder must be a git repository with at least one commit (each task runs in a throwaway worktree).', 'bad-input')
    })).stdout.trim()
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ode-eval-')))
    const wt = path.join(tmp, 'wt')
    try {
      await exec('git', ['-C', root, 'worktree', 'add', '--detach', '-q', wt, 'HEAD'], { timeout: 60_000 })
      const sub = path.relative(root, path.resolve(o.project))
      const cwd = sub && !sub.startsWith('..') ? path.join(wt, sub) : wt
      for (const f of overlay) {
        const abs = path.join(cwd, f.rel)
        if (!abs.startsWith(cwd + path.sep)) throw new SelfImproveError(`bad overlay path ${f.rel}`, 'unsafe')
        fs.mkdirSync(path.dirname(abs), { recursive: true })
        fs.writeFileSync(abs, f.text)
      }
      forceSandbox(cwd)
      const ms = (task.timeoutSec ?? 300) * 1000
      const deadline = Date.now() + ms
      const chat = await headlessTask(d, { cwd, prompt: task.prompt, ...(o.provider ? { provider: o.provider } : {}), ...(o.model ? { model: o.model } : {}), timeoutMs: ms, ...(o.signal ? { signal: o.signal } : {}) })
      const command = task.check?.trim()
      const remaining = deadline - Date.now()
      const check = chat.reason === 'stop' && command && !o.signal?.aborted
        ? remaining > 0 ? await runCheck(command, cwd, remaining, o.support, o.signal) : { code: 1, out: 'Timed out before checking.' }
        : undefined
      const verdict = evaluationVerdict(chat.reason, check?.code, o.signal?.aborted)
      const evidence = o.signal?.aborted ? 'Evaluation cancelled.'
        : check ? `Check exited ${check.code}: ${check.out.slice(-1200)}`
        : command ? 'Check skipped after abnormal chat termination.' : 'No check configured. The answer is unverified.'
      return {
        ...verdict,
        feedback: `The chat ended with "${chat.reason}". Answer: ${chat.answer.slice(-600)} ${evidence}`,
        ...(chat.costUSD !== undefined ? { usd: chat.costUSD } : {}),
        ...(chat.tokens !== undefined ? { tokens: chat.tokens } : {}),
      }
    } finally {
      await exec('git', ['-C', root, 'worktree', 'remove', '--force', wt], { timeout: 60_000 }).catch(() => {})
      await exec('git', ['-C', root, 'worktree', 'prune'], { timeout: 15_000 }).catch(() => {})
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }
}
