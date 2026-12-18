import fs from 'node:fs'
import path from 'node:path'
import { interruptedRun, redactDisplay, type SessionMeta, type SessionStore } from '@ode/core'
import type { Hono } from 'hono'
import type { LiveSession } from './live-session'
import type { WorkBackgroundItem } from './protocol'
import { armedForRestart } from './work-restart'
import { loadQueue } from './queue-store'
import { turnBudgetWaiting } from './turn-budget-gate'
import { currentTurnControl } from './turn-control'

type Status = WorkBackgroundItem['status']
const order: Status[] = ['waiting', 'paused', 'pausing', 'running', 'recoverable', 'queued', 'failed']

// Cold queues are indexed by filename only. Read just the eligible ones and never
// rehydrate a session or drain its queue merely because someone opened the panel.
function savedQueues(home: string) {
  const files = new Set<string>()
  try {
    const folder = path.join(home, '.ode', 'queues')
    if (!fs.lstatSync(folder).isDirectory()) return files
    for (const f of fs.readdirSync(folder, { withFileTypes: true })) {
      if (f.isFile() && f.name.endsWith('.json')) files.add(f.name.slice(0, -5))
    }
  } catch { /* no saved queue */ }
  return files
}

function progress(m: SessionMeta, l?: LiveSession): WorkBackgroundItem['progress'] {
  const p = m.workCheckpoint
  if (!p || p.version !== 1 || p.sessionId !== m.id ||
      !['investigate', 'followup', 'review', 'delivery'].includes(p.stage) ||
      !Number.isInteger(p.completed) || !Number.isInteger(p.total) ||
      p.total < 1 || p.completed < 0 || p.completed > p.total) return
  return {
    stage: p.stage, completed: p.completed, total: p.total,
    ...(p.long === true && { long: true as const,
      ...(p.autoResume === true && armedForRestart(l) && { autoResume: true as const }),
      ...(p.recoveries === 1 && { recoveries: 1 }) }),
  }
}

function snapshot(m: SessionMeta, l: LiveSession | undefined, queued: number): WorkBackgroundItem | undefined {
  const jobs = l?.jobs.runningCount ?? 0
  const helpers = l?.helpers.runningCount ?? 0
  const control = l && currentTurnControl(l)
  const attention = l && turnBudgetWaiting(l) ? 'budget' : l?.waiting.values().next().value
  const checkpoint = progress(m, l)
  const interrupted = !l?.busy && m.run && interruptedRun(m, [])
  const done = !l?.busy && l?.buffer.findLast(e => e.type === 'done' && !('agent' in e && e.agent))
  const failed = done && done.type === 'done' && (done.reason === 'error' || done.reason === 'blocked')
  const status: Status | undefined =
    attention ? 'waiting' :
    control?.state === 'paused' ? 'paused' :
    control?.state === 'requested' ? 'pausing' :
    l?.busy || jobs || helpers ? 'running' :
    checkpoint || m.stepPause || interrupted ? 'recoverable' :
    failed ? 'failed' :
    queued ? 'queued' : undefined
  if (!status) return
  // A session's default title may be the first words of a private message.
  const privateChat = m.keepOutOfPastChats || m.memory === false || m.notRemembered?.length ||
    l?.buffer.some(e => e.type === 'turn.start' && e.notRemembered)
  const title = !privateChat && m.title ? redactDisplay(m.title.slice(0, 200), { kind: 'text' }).text : undefined
  return { sessionId: m.id, title, status, attention, queued, jobs, helpers, control, progress: checkpoint }
}

export function workBackgroundRoutes(app: Hono, { home, store, live }: {
  home: string; store: SessionStore; live: Map<string, LiveSession>
}) {
  app.get('/api/sessions/:id/work-background', c => {
    const rows = store.list()
    const anchor = rows.find(m => m.id === c.req.param('id') && !m.parentId && !m.archivedAt)
    if (!anchor) return c.json({ error: 'session not found' }, 404)
    const saved = savedQueues(home)
    const items: WorkBackgroundItem[] = []
    for (const m of rows) {
      if (m.parentId || m.archivedAt || m.cwd !== anchor.cwd) continue
      const l = live.get(m.id)
      const queued = l ? l.queue.length + (l.session?.pendingSteers().length ?? 0)
        : saved.has(m.id) ? loadQueue(home, m.id).length : 0
      const row = snapshot(m, l, queued)
      if (row) items.push(row)
    }
    c.header('Cache-Control', 'no-store')
    return c.json({ items: items.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status)) })
  })
}
