import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AgentClient, ChatItem } from '@ode/client'
import type { SplitRetry, SplitRetryList } from '@ode/server'
import { ArrowLeft, GitBranch, LockKeyhole, ArrowUp } from 'lucide-react'
import { activeRetry, attemptKey, findSplitTask, type RetryLocation } from '../lib/split-retries'
import { useLocale } from '../i18n/react'
import './split-retries.css'

type Hub = {
  sid: string
  blockStart?: 'busy' | 'plan'
  records: SplitRetry[]
  loading: boolean
  offline: boolean
  refresh(): void
  start(toolCallId: string, taskId: string): Promise<void>
  stop(retry: SplitRetry): Promise<void>
  liveChild(taskId: string): string | undefined
  stopChild(taskId: string, childId: string): Promise<void>
  openChild(retry: SplitRetry): void
  goToTask(retry: RetryLocation): void
  parent?: RetryLocation & { check?: boolean }
  back(): void
}
const RetryContext = createContext<Hub | null>(null)
export const useSplitRetries = () => useContext(RetryContext)

type Props = {
  children: ReactNode
  sid?: string
  client?: AgentClient
  items: ChatItem[]
  blockStart?: 'busy' | 'plan'
  mini: boolean
  expand(): Promise<boolean>
  current(): string | undefined
  open(id: string): void
  unstick(): void
}

type View = { records: SplitRetry[]; parent?: RetryLocation; loading: boolean; offline: boolean }
const initial: View = { records: [], loading: true, offline: false }

/** One poll per visible session while work is active. The instance is scoped
 * to this visit, including a rapid switch from A to B and back to A. */
export function SplitRetryProvider(props: Props) {
  const { sid, client, items, blockStart } = props
  const [data, setData] = useState<View & { scope: typeof owner }>()
  const owner = useMemo(() => ({
    sid, client, mounted: false, sequence: 0, timer: undefined as ReturnType<typeof setTimeout> | undefined,
    requests: new Map<string, string>(), pending: new Set<string>(),
  }), [client, sid])
  const view = data?.scope === owner ? data : initial
  const jump = useRef<Hub['parent']>(undefined)
  const last = useRef(props)
  useLayoutEffect(() => { last.current = props })
  const controller = useMemo(() => {
    if (!client?.splitRetries || !sid) return
    const here = () => owner.mounted && last.current.current() === sid
    const schedule = (wait: number) => {
      clearTimeout(owner.timer)
      if (owner.mounted) owner.timer = setTimeout(refresh, wait)
    }
    function refresh() {
      if (!owner.mounted) return
      const ticket = ++owner.sequence
      clearTimeout(owner.timer)
      void client!.splitRetries(sid!).then((response: SplitRetryList) => {
        if (!owner.mounted || ticket !== owner.sequence) return
        const records = response.retries.filter(r => r.sessionId === sid && r.task.id === r.taskId)
        for (const r of records) {
          const key = attemptKey(r.toolCallId, r.taskId)
          if (owner.requests.get(key) === r.requestId) owner.requests.delete(key)
        }
        setData({ scope: owner, records, parent: response.parent, loading: false, offline: false })
        if (records.some(activeRetry)) schedule(1000)
      }).catch(() => {
        if (!owner.mounted || ticket !== owner.sequence) return
        setData(prev => ({ ...(prev?.scope === owner ? prev : initial), loading: false, offline: true, scope: owner }))
      })
    }
    const mutate = async (key: string, fn: () => Promise<SplitRetry>) => {
      if (!here() || owner.pending.has(key)) return
      owner.pending.add(key)
      try {
        const retry = await fn()
        if (!here() || retry.sessionId !== sid || attemptKey(retry.toolCallId, retry.taskId) !== key) return
        ++owner.sequence
        setData(prev => {
          const current = prev?.scope === owner ? prev : initial
          const existing = current.records.find(r => r.id === retry.id)
          if (existing && existing.updatedAt > retry.updatedAt) return prev
          const records = [retry, ...current.records.filter(r => r.id !== retry.id)].sort((a, b) => b.createdAt - a.createdAt)
          return { ...current, records, scope: owner, offline: false, loading: false }
        })
        owner.requests.delete(key)
      } finally {
        owner.pending.delete(key)
        if (here()) refresh()
      }
    }
    const start = async (toolCallId: string, taskId: string) => {
      if (!here() || last.current.blockStart) return
      const key = attemptKey(toolCallId, taskId)
      // If the acknowledgement was lost, reuse this nonce on the next
      // explicit click. Acknowledged or definitively rejected requests retire it.
      const requestId = owner.requests.get(key) ?? crypto.randomUUID()
      owner.requests.set(key, requestId)
      await mutate(key, () => client.startSplitRetry(sid, { toolCallId, taskId, requestId }).catch(e => {
        if (e?.status >= 400 && e.status < 500) owner.requests.delete(key)
        throw e
      }))
    }
    const stop = (retry: SplitRetry) => retry.sessionId !== sid || !activeRetry(retry) ? Promise.resolve()
      : mutate(attemptKey(retry.toolCallId, retry.taskId), () => client.stopSplitRetry(sid, retry.id))
    const liveChild = (taskId: string) => {
      const entry = last.current.items.find(i => i.kind === 'tool' && i.id === taskId && i.name === 'Task')
      return entry?.kind === 'tool' && entry.agent?.status === 'running' ? entry.agent.id : undefined
    }
    const stopChild = async (taskId: string, childId: string) => {
      const key = 'child:' + childId
      if (!here() || owner.pending.has(key) || liveChild(taskId) !== childId) return
      owner.pending.add(key)
      try { await client.stopAgent(sid, childId) }
      finally { owner.pending.delete(key) }
    }
    const reveal = async (retry: RetryLocation, action: () => void) => {
      if (retry.sessionId !== sid || !here()) return
      if (last.current.mini && !(await last.current.expand())) return
      if (here()) action()
    }
    const openChild = (r: SplitRetry) => { if (r.childSessionId) void reveal(r, () => last.current.open(r.childSessionId!)) }
    const goToTask = (r: RetryLocation) => void reveal(r, () => focusTask(r))
    function focusTask(r: RetryLocation & { check?: boolean }) {
      const task = findSplitTask(r)
      const history = task?.closest<HTMLDetailsElement>('details.wt-history')
      if (history) history.open = true
      const card = (r.check ? task?.closest('.split-card')?.querySelector<HTMLElement>('[data-testid="split-check"]') : null) ?? task
      if (!card) return
      last.current.unstick()
      card.scrollIntoView({ block: 'center', behavior: 'instant' })
      card.focus({ preventScroll: true })
    }
    return { sid, refresh, start, stop, liveChild, stopChild, openChild, goToTask, focusTask }
  }, [client, sid, owner])
  useEffect(() => {
    if (!controller) return
    owner.mounted = true
    controller.refresh()
    window.addEventListener('focus', controller.refresh)
    return () => {
      owner.mounted = false
      owner.sequence++
      clearTimeout(owner.timer)
      window.removeEventListener('focus', controller.refresh)
    }
  }, [controller, owner])
  useEffect(() => {
    if (controller && view.offline && view.records.some(activeRetry)) {
      const timer = setTimeout(controller.refresh, 4000)
      return () => clearTimeout(timer)
    }
  }, [controller, view])
  useEffect(() => {
    const target = jump.current
    if (!target || target.sessionId !== sid || !controller || view.loading) return
    const frame = requestAnimationFrame(() => {
      if (last.current.current() === sid) controller.focusTask(target)
      jump.current = undefined
    })
    return () => cancelAnimationFrame(frame)
  }, [sid, controller, view.loading])
  const live = useMemo(() => new Map(items.flatMap(i => i.kind === 'tool' && i.name === 'Task' && i.agent?.status === 'running'
    ? [[i.id, i.agent.id] as const] : [])), [items])
  const hub = useMemo<Hub | null>(() => controller ? {
    ...controller, blockStart, liveChild: id => live.get(id), records: view.records, loading: view.loading, offline: view.offline, parent: view.parent,
    back() {
      if (!owner.mounted || !view.parent || last.current.current() !== sid) return
      jump.current = view.parent
      last.current.open(view.parent.sessionId)
    },
  } : null, [controller, view, sid, live, owner, blockStart])
  return <RetryContext.Provider value={hub}>{props.children}</RetryContext.Provider>
}

export function SplitRetryDock({ busy, pending }: { busy: boolean; pending?: 'approval' | 'question' }) {
  const zh = useLocale().locale === 'zh-CN'
  const go = () => document.querySelector<HTMLElement>('.main .transcript .approval, .main .transcript .qcard:not(.answered)')?.scrollIntoView({ block: 'center' })
  return <div className="sr-dock" data-testid="split-readonly">
    <LockKeyhole size={14} />
    <span role="status">{pending
      ? zh ? '请在上方核对请求后再决定。' : 'Review the request above before responding.'
      : busy ? zh ? '正在独立工作区执行。可返回并行任务查看进度。' : 'Working in a separate checkout. Follow progress in the original chat.'
        : zh ? '执行记录只读。请回到并行任务查看改动或重试。' : 'Read-only transcript. Review changes or retry in the original chat.'}</span>
    {pending && <button type="button" onClick={go}><ArrowUp size={14} />{zh ? '定位请求' : 'Find request'}</button>}
  </div>
}

export function SplitReturn() {
  const hub = useSplitRetries()
  const zh = useLocale().locale === 'zh-CN'
  if (!hub?.parent) return null
  return <div className="sr-return">
    <button type="button" data-testid="split-return" onClick={hub.back}>
      <ArrowLeft size={15} />{zh ? '返回并行任务' : 'Back to parallel tasks'}
    </button>
    <span><GitBranch size={13} />{hub.parent.check ? zh ? '协作验收会话' : 'Verification session' : zh ? '独立重试会话' : 'Retry session'}</span>
  </div>
}
