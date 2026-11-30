/**
 * Evaluation sets for `ode optimize` and harness evolution: a named list of tasks, each a prompt for a headless chat
 * plus an optional check command (exit code 0 = pass) run afterwards in the same throwaway worktree, network off.
 * Stored only encrypted (`enc1:` with the local data key) at `~/.ode/evalsets/<name>.json`, file mode 0600.
 */
import fs from 'node:fs'
import path from 'node:path'
import { openText, sealText } from '../enterprise/at-rest'
import { memorySecretReason } from '../memory'
import { assertEncryption, PLACEHOLDER_RE, SelfImproveError } from './common'

export interface EvalTask {
  id: string
  /** what the headless chat is asked to do */
  prompt: string
  /** shell command run in the worktree afterwards (sandboxed, no network); exit 0 = pass. Unset: the chat must end normally */
  check?: string
  /** seconds for the chat + check (default 300) */
  timeoutSec?: number
}

export interface EvalSet {
  name: string
  tasks: EvalTask[]
  createdAt: string
  updatedAt: string
}

export const EVALSET_NAME_RE = /^[a-z0-9][a-z0-9-]{0,47}$/
export const EVALSET_MAX_TASKS = 50
const PROMPT_MAX = 4000
const CHECK_MAX = 1000

export const evalsetDir = (home: string) => path.join(home, '.ode', 'evalsets')
const fileOf = (home: string, name: string) => path.join(evalsetDir(home), `${name}.json`)

/** check and normalise a task list (throws SelfImproveError with a readable reason) */
export function cleanTasks(raw: unknown): EvalTask[] {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' && Array.isArray((raw as any).tasks) ? (raw as any).tasks : undefined
  if (!list) throw new SelfImproveError('An evaluation set is a JSON list of tasks: [{"prompt": "...", "check": "pnpm test"}]')
  if (!list.length) throw new SelfImproveError('The evaluation set has no tasks.')
  if (list.length > EVALSET_MAX_TASKS) throw new SelfImproveError(`At most ${EVALSET_MAX_TASKS} tasks per evaluation set.`)
  const seen = new Set<string>()
  return list.map((x: any, i: number) => {
    if (!x || typeof x !== 'object' || typeof x.prompt !== 'string' || !x.prompt.trim()) throw new SelfImproveError(`Task ${i + 1} needs a "prompt".`)
    if (x.prompt.length > PROMPT_MAX) throw new SelfImproveError(`Task ${i + 1}: the prompt is longer than ${PROMPT_MAX} characters.`)
    if (x.check !== undefined && (typeof x.check !== 'string' || x.check.length > CHECK_MAX)) throw new SelfImproveError(`Task ${i + 1}: "check" must be a command up to ${CHECK_MAX} characters.`)
    const id = typeof x.id === 'string' && /^[\w.-]{1,40}$/.test(x.id) ? x.id : `t${i + 1}`
    if (seen.has(id)) throw new SelfImproveError(`Two tasks are called ${id}.`)
    seen.add(id)
    const secret = memorySecretReason(`${x.prompt}\n${x.check ?? ''}`)
    if (secret) throw new SelfImproveError(`Task ${id}: ${secret}. Evaluation sets never store secrets.`)
    if (PLACEHOLDER_RE.test(x.prompt)) throw new SelfImproveError(`Task ${id} contains a masking placeholder.`)
    const t = Number(x.timeoutSec)
    return { id, prompt: x.prompt.trim(), ...(x.check?.trim() ? { check: x.check.trim() } : {}), ...(Number.isFinite(t) && t >= 10 && t <= 3600 ? { timeoutSec: Math.round(t) } : {}) }
  })
}

export function saveEvalSet(home: string, name: string, tasks: unknown, now = new Date()): EvalSet {
  if (!EVALSET_NAME_RE.test(name)) throw new SelfImproveError('Name the evaluation set with lowercase letters, digits and dashes.')
  assertEncryption()
  const clean = cleanTasks(tasks)
  const prev = loadEvalSet(home, name, { missingOk: true })
  const set: EvalSet = { name, tasks: clean, createdAt: prev?.createdAt ?? now.toISOString(), updatedAt: now.toISOString() }
  fs.mkdirSync(evalsetDir(home), { recursive: true, mode: 0o700 })
  const file = fileOf(home, name)
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, sealText(JSON.stringify(set)), { mode: 0o600 })
  fs.renameSync(tmp, file)
  return set
}

export function loadEvalSet(home: string, name: string, o: { missingOk: true }): EvalSet | undefined
export function loadEvalSet(home: string, name: string, o?: { missingOk?: false }): EvalSet
export function loadEvalSet(home: string, name: string, o: { missingOk?: boolean } = {}): EvalSet | undefined {
  if (!EVALSET_NAME_RE.test(name)) throw new SelfImproveError(`No evaluation set called ${name}.`, 'not-found')
  const file = fileOf(home, name)
  if (!fs.existsSync(file)) {
    if (o.missingOk) return undefined
    throw new SelfImproveError(`No evaluation set called ${name}. Create one with: ode evalset import <file.json> --name ${name}`, 'not-found')
  }
  const j = JSON.parse(openText(fs.readFileSync(file, 'utf8')))
  return { name, tasks: cleanTasks(j.tasks), createdAt: String(j.createdAt ?? ''), updatedAt: String(j.updatedAt ?? '') }
}

/** names and task counts only (no prompts) */
export function listEvalSets(home: string): Array<{ name: string; tasks: number; updatedAt: string; error?: string }> {
  const dir = evalsetDir(home)
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json') && EVALSET_NAME_RE.test(f.slice(0, -5)))
    .sort()
    .map((f) => {
      const name = f.slice(0, -5)
      try {
        const s = loadEvalSet(home, name)
        return { name, tasks: s.tasks.length, updatedAt: s.updatedAt }
      } catch (e) {
        return { name, tasks: 0, updatedAt: '', error: (e as Error).message }
      }
    })
}

export function deleteEvalSet(home: string, name: string): boolean {
  if (!EVALSET_NAME_RE.test(name)) return false
  const file = fileOf(home, name)
  if (!fs.existsSync(file)) return false
  fs.rmSync(file)
  return true
}
