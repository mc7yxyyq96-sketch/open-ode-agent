// Slice 4 (WF-a): Multi-stage gated workflow state & action HTTP routes.
import {
  applyWorkflowAction,
  ChildTalkError,
  redactDisplayDeep,
  synthesizeWorkflowState,
  WorkflowActionError,
  type Session,
  type SessionStore,
  type WorkflowActionBody,
  type WorkflowActionKind,
  type WorkflowActionResponse,
  type WorkflowResponse,
} from '@ode/core'
import type { Hono } from 'hono'
import type { LiveSession } from './live-session'

export interface WorkflowRouteDeps {
  store: SessionStore
  getLive: (id: string) => LiveSession | undefined
  ensureSession: (l: LiveSession) => Promise<Session>
}

const VALID_ACTIONS = new Set<WorkflowActionKind>(['approve', 'rework', 'pause', 'resume'])

const ERROR_STATUS: Record<string, 400 | 404 | 409> = {
  'not-found': 404,
  invalid: 400,
  'missing-evidence': 400,
  'no-agent': 409,
  conflict: 409,
  busy: 409,
  limit: 409,
}

export function workflowRoutes(app: Hono, d: WorkflowRouteDeps): void {
  app.get('/api/sessions/:id/workflow', (c) => {
    const id = c.req.param('id')
    if (!d.store.get(id)) return c.json({ error: 'not found' }, 404)
    const wf = synthesizeWorkflowState(d.store, id)
    return c.json({ workflow: wf ? redactDisplayDeep(wf).value : null } satisfies WorkflowResponse)
  })

  app.post('/api/sessions/:id/workflow/action', async (c) => {
    const id = c.req.param('id')
    const l = d.getLive(id)
    if (!l || !d.store.get(id)) return c.json({ error: 'not found' }, 404)
    const raw = await c.req.json().catch(() => null)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return c.json({ error: 'invalid request body', code: 'invalid' }, 400)
    }
    const b = raw as Partial<WorkflowActionBody>
    if (typeof b.action !== 'string' || !VALID_ACTIONS.has(b.action as WorkflowActionKind)) {
      return c.json({ error: 'action must be approve, rework, pause, or resume', code: 'invalid' }, 400)
    }
    try {
      const session = b.action === 'rework' ? (l.session ?? (await d.ensureSession(l))) : l.session
      const res = applyWorkflowAction({
        store: d.store,
        sessionId: id,
        childAgents: session?.childAgents,
        body: {
          action: b.action as WorkflowActionKind,
          ...(typeof b.taskId === 'string' && b.taskId.trim() ? { taskId: b.taskId.trim() } : {}),
          ...(typeof b.stage === 'string' && b.stage.trim() ? { stage: b.stage.trim() } : {}),
          ...(typeof b.evidence === 'string' ? { evidence: b.evidence.slice(0, 8000) } : {}),
        },
      })
      return c.json({ ...res, workflow: redactDisplayDeep(res.workflow).value } satisfies WorkflowActionResponse)
    } catch (e: any) {
      if (e instanceof WorkflowActionError) {
        return c.json({ error: e.message, code: e.code }, ERROR_STATUS[e.code] ?? 400)
      }
      if (e instanceof ChildTalkError) {
        return c.json({ error: e.message, code: e.code }, ERROR_STATUS[e.code] ?? 400)
      }
      return c.json({ error: String(e?.message ?? e) }, 400)
    }
  })
}
