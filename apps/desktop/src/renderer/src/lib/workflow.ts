// Slice 4 (WF-a): Pure helpers & live session hook for the multi-stage gated Workflow Board & SideChat merge-back.
import {
  AgentClient,
  type WorkflowActionBody,
  type WorkflowActionResponse,
  type WorkflowResponse,
  type WorkflowState,
  type WorkflowTaskStatus,
} from '@ode/client'
import { detectWriteScopeOverlaps, workflowProgress } from '@ode/core/workflow'
import { useCallback, useEffect, useRef, useState } from 'react'
import { t, tmap } from '../i18n'
import type { SideMsg } from './side-chat'

export { detectWriteScopeOverlaps, workflowProgress }

export const WORKFLOW_STATUS_EN: Record<WorkflowTaskStatus, string> = {
  pending: 'Pending start',
  running: 'Workflow in progress',
  awaiting_review: 'Awaiting review',
  approved: 'Gate approved',
  done: 'Workflow completed',
  rework: 'Needs rework',
  paused: 'Workflow paused',
  failed: 'Needs attention',
  interrupted: 'Workflow interrupted',
}

/** Localized 8-state (+ interrupted) workflow labels (`待开始`, `进行中`, `待验收`, `已通过`, `已完成`, `需返工`, `已暂停`, `需处理`, `已中断`). */
export const WORKFLOW_STATUS_LABEL: Record<WorkflowTaskStatus, string> = tmap({ ...WORKFLOW_STATUS_EN })

export interface WorkflowProgressSummary {
  completed: number
  total: number
  percent: number
  awaitingCount: number
  reworkCount: number
}

export function workflowProgressView(wf: Pick<WorkflowState, 'tasks'>): WorkflowProgressSummary {
  const base = workflowProgress(wf)
  const awaitingCount = wf.tasks.filter((x) => x.status === 'awaiting_review').length
  const reworkCount = wf.tasks.filter((x) => x.status === 'rework').length
  return { ...base, awaitingCount, reworkCount }
}

export function isWorkflowActive(wf: WorkflowState | null | undefined): boolean {
  if (!wf) return false
  return wf.tasks.some((x) => x.status === 'running' || x.status === 'rework' || x.status === 'awaiting_review')
}

export function hasMergeableSideChat(msgs: readonly SideMsg[]): boolean {
  for (let i = 0; i < msgs.length; i++) {
    const u = msgs[i]
    const a = msgs[i + 1]
    if (u?.role === 'user' && a?.role === 'assistant' && a.status !== 'streaming' && a.status !== 'error' && a.text.trim().length > 0) {
      return true
    }
  }
  return false
}

/** Format finished SideChat Q&A conclusions into a clean `[旁聊结论归并]` block for the main chat composer. */
export function formatSideChatMerge(msgs: readonly SideMsg[], draft = ''): string {
  const pairs: Array<{ q: string; a: string }> = []
  for (let i = 0; i < msgs.length; i++) {
    const u = msgs[i]
    const a = msgs[i + 1]
    if (u?.role !== 'user' || !a || a.role !== 'assistant' || a.status === 'streaming' || a.status === 'error' || !a.text.trim()) continue
    pairs.push({ q: u.text.trim(), a: a.text.trim() })
  }
  if (!pairs.length) return draft
  const header = t('[Side-chat conclusion merged]')
  const blocks = pairs.map((p, idx) =>
    pairs.length === 1
      ? `**${t('Side-chat question')}:** ${p.q}\n\n**${t('Side-chat conclusion')}:**\n${p.a}`
      : `### ${idx + 1}. ${p.q}\n${p.a}`,
  )
  const lead = draft.trim() ? `${draft.trimEnd()}\n\n` : ''
  return `${lead}${header}\n\n${blocks.join('\n\n')}\n\n`
}

export interface WorkflowClientLike {
  sessionWorkflow(id: string): Promise<WorkflowResponse>
  workflowAction(id: string, body: WorkflowActionBody): Promise<WorkflowActionResponse>
}

const LAST_SESSION_KEY = 'agent.lastSession'

function readStoredSessionId(): string | undefined {
  if (typeof localStorage === 'undefined') return undefined
  const raw = localStorage.getItem(LAST_SESSION_KEY)
  return raw && raw.trim() ? raw.trim() : undefined
}

let cachedAutoClient: Promise<AgentClient | undefined> | undefined
function resolveAutoClient(): Promise<AgentClient | undefined> {
  if (typeof window === 'undefined' || !window.agent?.serverInfo) return Promise.resolve(undefined)
  cachedAutoClient ??= window.agent
    .serverInfo()
    .then((info) => new AgentClient(info.url, info.token))
    .catch(() => {
      cachedAutoClient = undefined
      return undefined
    })
  return cachedAutoClient
}

export function useSessionWorkflow(opts: {
  client?: WorkflowClientLike
  sessionId?: string
  initial?: WorkflowState | null
  watchKey?: string
  onChanged?: () => void
}) {
  const [autoSid, setAutoSid] = useState<string | undefined>(() => opts.sessionId ?? readStoredSessionId())
  const effectiveSid = opts.sessionId ?? autoSid
  const [workflow, setWorkflow] = useState<WorkflowState | null>(opts.initial ?? null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [error, setError] = useState<string | undefined>(undefined)
  const mounted = useRef(true)
  const reqSeq = useRef(0)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // Keep auto-discovered sessionId synchronized across chat switches (`localStorage.agent.lastSession`) without editing App.tsx
  useEffect(() => {
    if (opts.sessionId !== undefined) {
      setAutoSid(opts.sessionId)
      return
    }
    const sync = () => {
      const cur = readStoredSessionId()
      setAutoSid((prev) => (prev === cur ? prev : cur))
    }
    sync()
    window.addEventListener('focus', sync)
    window.addEventListener('storage', sync)
    const timer = setInterval(sync, 600)
    return () => {
      window.removeEventListener('focus', sync)
      window.removeEventListener('storage', sync)
      clearInterval(timer)
    }
  }, [opts.sessionId, opts.watchKey])

  useEffect(() => {
    if (opts.initial !== undefined) setWorkflow(opts.initial)
  }, [opts.initial])

  // Clear stale workflow state immediately when switching sessions or going Home
  const prevSid = useRef(effectiveSid)
  useEffect(() => {
    if (prevSid.current !== effectiveSid && opts.initial === undefined) {
      prevSid.current = effectiveSid
      setWorkflow(null)
      setError(undefined)
    }
  }, [effectiveSid, opts.initial])

  const getTarget = useCallback(async (): Promise<{ client: WorkflowClientLike; sid: string } | undefined> => {
    const sid = opts.sessionId ?? readStoredSessionId()
    if (!sid) return undefined
    const client = opts.client ?? (await resolveAutoClient())
    if (!client) return undefined
    return { client, sid }
  }, [opts.client, opts.sessionId])

  const reload = useCallback(async () => {
    const seq = ++reqSeq.current
    const target = await getTarget()
    if (!target) {
      if (mounted.current && seq === reqSeq.current && opts.initial === undefined) setWorkflow(null)
      return
    }
    try {
      const res = await target.client.sessionWorkflow(target.sid)
      if (mounted.current && seq === reqSeq.current) {
        setWorkflow(res.workflow)
        setError(undefined)
      }
    } catch {
      if (mounted.current && seq === reqSeq.current && opts.initial === undefined) {
        setWorkflow(null)
      }
    }
  }, [getTarget, opts.initial])

  useEffect(() => {
    if (opts.initial !== undefined && !opts.client && !opts.sessionId) return
    void reload()
  }, [effectiveSid, opts.watchKey, opts.initial, opts.client, opts.sessionId, reload])

  const active = isWorkflowActive(workflow)
  useEffect(() => {
    if (!active || (opts.initial !== undefined && !opts.client && !opts.sessionId)) return
    const h = setInterval(() => void reload(), 1500)
    return () => clearInterval(h)
  }, [active, opts.initial, opts.client, opts.sessionId, reload])

  const act = useCallback(
    async (body: WorkflowActionBody) => {
      const key = `${body.action}:${body.taskId ?? body.stage ?? 'all'}`
      setBusyKey(key)
      setError(undefined)
      try {
        const target = await getTarget()
        if (!target) return
        const res = await target.client.workflowAction(target.sid, body)
        if (mounted.current) setWorkflow(res.workflow)
        opts.onChanged?.()
      } catch (e: any) {
        if (mounted.current) setError(e?.message ?? String(e))
      } finally {
        if (mounted.current) setBusyKey(null)
      }
    },
    [getTarget, opts.onChanged],
  )

  return { workflow, busyKey, error, act, reload }
}
