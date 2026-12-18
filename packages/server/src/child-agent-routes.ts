import { disarmWorkRestart } from './work-restart'
import { ChildTalkError, redactDisplayDeep, type ChildState, type Session, type SessionMeta, type SessionStore } from '@ode/core'
import type { Hono } from 'hono'
import type { LiveSession } from './live-session'
import type { SubagentSummary } from './protocol-chat'
import type { ChildControlBody, ChildControlResponse, ChildMessageBody, ChildMessageResponse, ChildStopResponse } from './protocol-child-agents'

/**
 * 可对话的子会话: talk to one of a chat's sub-agents over HTTP — a message steers it while it runs or wakes it up
 * (same session, history kept) after it ended; stop ends just it. Desktop / CLI only: not on the phone's allow-list.
 */
export interface ChildAgentDeps {
  store: SessionStore
  getLive: (id: string) => LiveSession | undefined
  ensureSession: (l: LiveSession) => Promise<Session>
}

/** where the child runs now (only when its parent chat is open in this process) */
export function childNow(parent: Session | undefined, childId: string): Extract<ChildState, { state: 'running' }> | undefined {
  try {
    const st = parent?.childAgents.state(childId)
    return st?.state === 'running' ? st : undefined
  } catch {
    return undefined
  }
}

export function childExtras(m: SessionMeta, now: ReturnType<typeof childNow>): Pick<SubagentSummary, 'control' | 'live' | 'helper' | 'followUps' | 'depth' | 'parentAgentId'> {
  const deep = (m.agentDepth ?? 1) > 1 && m.parentId ? { depth: m.agentDepth!, parentAgentId: m.parentId } : {}
  return { ...(now ? { live: now.how, ...(now.how === 'helper' ? { helper: now.helper } : now.control ? { control: now.control } : {}) } : {}), ...(m.agentFollowUps ? { followUps: m.agentFollowUps } : {}), ...deep }
}

/** the main chat a sub-agent (of any level) belongs to — its parents walked up, at most 3 levels */
export function rootAgentOf(store: Pick<SessionStore, 'get'>, m: Pick<SessionMeta, 'parentId'> | undefined): string | undefined {
  let up = m?.parentId
  for (let i = 0; up && i < 3; i++) {
    const p = store.get(up)?.meta
    if (!p?.parentId) return up
    up = p.parentId
  }
  return undefined
}

/** every sub-agent of a chat, each followed by its own sub-agents (oldest first at every level) */
export function agentTree(all: SessionMeta[], rootId: string): SessionMeta[] {
  const out: SessionMeta[] = []
  const walk = (pid: string, level: number) => {
    if (level > 3) return
    for (const m of all.filter((x) => x.parentId === pid).sort((a, b) => a.createdAt.localeCompare(b.createdAt))) out.push(m), walk(m.id, level + 1)
  }
  walk(rootId, 1)
  return out
}

/** a child's transcript as shown (desktop side panel / CLI): secrets masked with the shared display redaction */
export const childMessages = <T>(messages: T[]): T[] => redactDisplayDeep(messages).value

const STATUS: Record<string, 400 | 404 | 409> = { 'not-found': 404, busy: 409, limit: 409 }

export function childAgentRoutes(app: Hono, d: ChildAgentDeps): void {
  const target = async (id: string, childId: string) => {
    const l = d.getLive(id)
    const child = d.store.get(childId)
    if (!l || !child || rootAgentOf(d.store, child.meta) !== id) return undefined
    return { l, s: await d.ensureSession(l) }
  }
  app.post('/api/sessions/:id/agents/:childId/control', async (c) => {
    const b = await c.req.json<ChildControlBody>().catch(() => null)
    if (!b || !['pause', 'resume', 'stop', 'redirect'].includes(b.action)
      || (b.action === 'redirect' ? typeof b.text !== 'string' || Object.keys(b).length !== 2 : Object.keys(b).length !== 1))
      return c.json({ error: 'Invalid team control.' }, 400)
    const { id, childId } = c.req.param()
    const child = d.store.get(childId)
    if (!child || child.meta.parentId !== id) return c.json({ error: 'not found' }, 404)
    // A stale request must not construct another session or wake a helper.
    const live = d.getLive(id)
    if (!live?.busy || !live.session) return c.json({ error: 'This team run has ended.' }, 409)
    try {
      const control = live.session.childAgents.control(childId, b)
      disarmWorkRestart(live)
      return c.json({ control } satisfies ChildControlResponse)
    } catch (e: unknown) {
      if (e instanceof ChildTalkError) return c.json({ error: e.message, code: e.code }, STATUS[e.code] ?? 400)
      return c.json({ error: 'Could not change team state.' }, 409)
    }
  })
  app.post('/api/sessions/:id/agents/:childId/message', async (c) => {
    const t = await target(c.req.param('id'), c.req.param('childId'))
    if (!t) return c.json({ error: 'not found' }, 404)
    const b = (await c.req.json().catch(() => ({}))) as Partial<ChildMessageBody>
    if (typeof b.text !== 'string') return c.json({ error: 'text must be a string', code: 'empty' }, 400)
    try {
      const result = t.s.childAgents.message(c.req.param('childId'), b.text)
      disarmWorkRestart(t.l)
      return c.json({ result } satisfies ChildMessageResponse)
    } catch (e: any) {
      if (e instanceof ChildTalkError) return c.json({ error: e.message, code: e.code }, STATUS[e.code] ?? 400)
      return c.json({ error: String(e?.message ?? e) }, 400)
    }
  })
  app.post('/api/sessions/:id/agents/:childId/stop', async (c) => {
    const t = await target(c.req.param('id'), c.req.param('childId'))
    if (!t) return c.json({ error: 'not found' }, 404)
    try {
      const stopped = await t.s.childAgents.stop(c.req.param('childId'))
      if (stopped) disarmWorkRestart(t.l)
      return c.json({ stopped } satisfies ChildStopResponse)
    } catch (e: any) {
      return c.json({ error: String(e?.message ?? e), ...(e instanceof ChildTalkError ? { code: e.code } : {}) }, e instanceof ChildTalkError ? (STATUS[e.code] ?? 400) : 400)
    }
  })
}
