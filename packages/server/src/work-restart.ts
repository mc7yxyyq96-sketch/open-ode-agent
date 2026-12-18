import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import {
  API_KEY_ENV, BUILTIN_BASE_URL_ENV, BUILTIN_PROTOCOL_ENV, BUILTIN_AFFINITY_ENV, listConnections,
  loadSettings, orphanToolCalls, pidAlive, type ModelOptions, type Session, type SessionStore,
} from '@ode/core'
import type { LiveSession } from './live-session'
import type { WireEvent } from './protocol'
import { queueFile } from './queue-store'

interface Deps {
  home: string
  store: SessionStore
  live: Map<string, LiveSession>
  getLive(id: string): LiveSession | undefined
  ensureSession(l: LiveSession): Promise<Session>
  permitted(l: LiveSession): boolean
  // Captures policy and model routes at both ends. Never serialised to disk.
  modelEnv(): NodeJS.ProcessEnv
  modelOptions?: Partial<ModelOptions>
  resolveConnection: NonNullable<ModelOptions['resolveConnection']>
  policy(): unknown
  resume(l: LiveSession, workId: string, text: string): Promise<unknown>
}

const ageLimit = 24 * 60 * 60 * 1000
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const grants = new WeakMap<LiveSession, { file?: string; end(): void }>()
export const disarmWorkRestart = (l: LiveSession) => grants.get(l)?.end()
export const armedForRestart = (l?: LiveSession) => !!l && !!grants.get(l)?.file

/** A checkpoint alone never grants permission to start a paid turn. Keep a
 * one-use, private digest outside the project. Owner death, an orphaned WorkTeam
 * call, its exact original brief, and unchanged settings must all agree. */
export function workRestart(d: Deps) {
  const dir = path.join(d.home, '.ode', 'work-restarts')
  const bound = new WeakMap<LiveSession, string>()
  let closed = false
  let scanned = false

  function binding(l: LiveSession, settings: ReturnType<typeof loadSettings>, opts: Partial<ModelOptions> = d.modelOptions ?? {}) {
    const env = opts.env ?? d.modelEnv()
    const routes = Object.keys(API_KEY_ENV).map(k => {
      const p = k as keyof typeof BUILTIN_BASE_URL_ENV
      return [k, env[API_KEY_ENV[p]], env[BUILTIN_BASE_URL_ENV[p]], env[BUILTIN_PROTOCOL_ENV[p]], env[BUILTIN_AFFINITY_ENV[p]]]
    })
    return digest([settings, l.provider, l.model, l.thinking, opts.baseURL, opts.protocol, opts.sessionAffinity, routes,
      listConnections(d.home).map(c => d.resolveConnection(c.id)), d.policy()])
  }
  // Use the model actually built for the chat. If its route later differs
  // from the current connection settings, manual review is required.
  function bind(l: LiveSession, opts: ModelOptions, settings: ReturnType<typeof loadSettings>) {
    bound.delete(l)
    try { bound.set(l, binding(l, settings, opts)) } catch { /* no unattended retry */ }
  }

  function identity(l: LiveSession, workId: string, boot: boolean) {
    const chat = d.store.get(l.id)
    if (!chat || !l.session && !boot) return
    const { meta: m, messages } = chat
    const p = m.workCheckpoint
    const r = m.run
    if (!r || r.cause || !Number.isSafeInteger(r.pid) || r.pid <= 0 ||
        (boot ? pidAlive(r.pid) : r.pid !== process.pid) || r.pending.length !== 1 || r.pending[0] !== workId ||
        !p || p.long !== true || p.autoResume !== true || p.recoveries || p.research || p.version !== 1 ||
        p.sessionId !== l.id || p.workId !== workId || !['investigate', 'followup', 'review'].includes(p.stage)) return
    const age = Date.now() - Date.parse(r.startedAt)
    if (!Number.isFinite(age) || age < 0 || age > ageLimit || messages[r.userIndex]?.role !== 'user' ||
        messages.length !== r.userIndex + 2 || m.notRemembered?.some(n => n.index === r.userIndex)) return
    const pending = orphanToolCalls(messages)
    if (pending.length !== 1 || pending[0]!.toolName !== 'WorkTeam' || pending[0]!.toolCallId !== workId) return
    if (m.parentId || m.agentRole || m.stepPause || m.workflow?.paused || m.keepOutOfPastChats ||
        m.archivedAt || m.memory === false || m.mode !== l.mode || m.mode === 'plan' || m.mode === 'fullAccess' ||
        l.stepLimitStale || l.roleModelsStale || m.cwd !== l.cwd || m.model !== l.provider + '/' + l.model || m.thinking !== l.thinking ||
        l.queue.length || l.waiting.size || l.jobs.runningCount || l.helpers.runningCount ||
        l.session?.pendingSteers().length || fs.existsSync(queueFile(d.home, l.id)!) || !d.permitted(l)) return
    const settings = loadSettings(m.cwd, d.home)
    // Never launch an external tool server or hook just to restore a chat.
    // A per-turn spend allowance cannot be silently replenished by restarting.
    if (Object.keys(settings.mcpServers ?? {}).length || Object.keys(settings.hooks ?? {}).length ||
        (settings.spendLimit?.turnCny ?? 0) > 0) return
    const state = JSON.parse(d.store.loadWork?.(l.id) ?? 'null')
    if (!state || !state.long || !state.autoResume || state.privateWork || state.research || state.resume ||
        state.recoveries || state.dispute || state.workId !== workId || state.sessionId !== l.id || state.cwd !== m.cwd) return
    const route = binding(l, settings)
    if (l.session && (bound.get(l) !== route || !l.session.memory || l.session.modelId !== m.model)) return
    const root = fs.realpathSync(m.cwd)
    const stat = fs.statSync(root, { bigint: true })
    if (!stat.isDirectory()) return
    const hash = digest([1, m.id, m.createdAt, r.runId, r.pid, r.startedAt, workId, m.cwd, root,
      String(stat.dev), String(stat.ino), m.mode, m.memory, m.experience, m.preset,
      messages[r.userIndex], messages.at(-1), state.request, state.plan, route])
    return { hash, text: /\p{Script=Han}/u.test(state.request) ? '从检查点继续' : 'Continue from checkpoint' }
  }

  function begin(l: LiveSession, signal: AbortSignal) {
    function end() {
      signal.removeEventListener('abort', end)
      grants.delete(l)
      if (grant.file) {
        try { fs.unlinkSync(grant.file) } catch { /* independent checkpoint and run checks still apply */ }
      }
    }
    const grant: { file?: string; end(): void } = { end }
    grants.set(l, grant)
    signal.addEventListener('abort', end, { once: true })
    return end
  }

  function observe(l: LiveSession, e: WireEvent) {
    const grant = grants.get(l)
    if (!grant) return
    if (e.type === 'turn.control' || e.type === 'turn.budget' || e.type === 'permission.request' ||
        e.type === 'question.request' || e.type === 'queue.updated' || e.type === 'learning.switched' ||
        e.type === 'subagent.control' || (e.type === 'subagent.done' && e.status !== 'done') ||
        (e.type === 'permission.result' && e.decision.startsWith('deny')) ||
        (e.type === 'tool.call' && /^(?:Office|Browser|Web)/.test(e.name))) return grant.end()
    if (e.type !== 'tool.call' || e.name !== 'WorkTeam' || e.agent || grant.file) return
    try {
      const data = identity(l, e.toolCallId, false)
      if (!data || !/^[\w-]{1,128}$/.test(l.id) || !/^call_[\w-]{1,123}$/.test(e.toolCallId)) return grant.end()
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      if (!fs.lstatSync(dir).isDirectory()) return grant.end()
      const file = path.join(dir, l.id + '.' + e.toolCallId)
      fs.writeFileSync(file, data.hash, { flag: 'wx', mode: 0o600 })
      grant.file = file
    } catch { grant.end() }
  }

  async function claim(id: string, workId: string, file: string) {
    const m = d.store.get(id)?.meta
    // Multiple desktop windows / daemons can be alive simultaneously.
    if (!m || (m.run && pidAlive(m.run.pid))) return
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.size !== 64) return
    const expected = fs.readFileSync(file, 'utf8')
    // Exclusive claim before any await. A failed check leaves the ordinary
    // checkpoint available for a person, never for a second silent attempt.
    fs.unlinkSync(file)
    if (closed || m.workCheckpoint?.workId !== workId || !m.workCheckpoint.autoResume) return
    const l = d.getLive(id)
    if (!l || l.busy || l.controller || l.activity) return
    const data = identity(l, workId, true)
    if (!data || data.hash !== expected) return
    const opening = new AbortController()
    l.controller = opening
    l.busy = true
    try {
      const session = await d.ensureSession(l)
      if (closed || opening.signal.aborted || d.live.get(id) !== l || session !== l.session || session.teamError('work', undefined, workId) ||
          identity(l, workId, true)?.hash !== expected) return
    } finally {
      l.controller = undefined
      l.busy = false
    }
    // runTurn claims the session synchronously and applies all ordinary gates.
    await d.resume(l, workId, data.text)
  }

  function start() {
    if (closed || scanned) return
    scanned = true
    try {
      if (!fs.lstatSync(dir).isDirectory()) return
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const match = entry.isFile() && /^([\w-]{1,128})\.(call_[\w-]{1,123})$/.exec(entry.name)
        if (match) void claim(match[1]!, match[2]!, path.join(dir, entry.name)).catch(() => { /* leave manual checkpoint */ })
      }
    } catch { /* no usable restart records */ }
  }

  return { begin, bind, observe, start, close() {
    closed = true
    for (const l of d.live.values()) grants.get(l)?.end()
  } }
}
