import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AgentClient } from '@ode/client'
import type { SplitCheck, SplitCheckList, StartSplitCheckBody } from '@ode/server'

interface Checks extends SplitCheckList {
  loading: boolean
  offline: boolean
  refresh(): void
  start(input: Omit<StartSplitCheckBody, 'requestId'>): Promise<void>
  stop(c: SplitCheck): Promise<void>
  answer(c: SplitCheck, allow: boolean): Promise<void>
  openChild(c: SplitCheck): void
  goToCheck(c: SplitCheck): void
  merged(id: string): void
}
const Context = createContext<Checks | null>(null)
export const useSplitChecks = () => useContext(Context)
type Props = {
  sid?: string
  client?: AgentClient
  current(): string | undefined
  open(id: string): void
  mini: boolean
  expand(): Promise<boolean>
  unstick(): void
  children: ReactNode
}

interface View extends SplitCheckList { offline: boolean; loading: boolean }
const empty: View = { checks: [], commands: [], offline: false, loading: true }
const key = (r: Omit<StartSplitCheckBody, 'requestId'>) => JSON.stringify([r.toolCallId, r.branches, r.command, r.maxRepairs])

/** Keep a single poller per session. Navigation and losing an HTTP response
 * cannot replay a test approval or send a repair to a different task. */
export function SplitChecksProvider(props: Props) {
  const { sid, client } = props
  const last = useRef(props)
  useLayoutEffect(() => { last.current = props })
  const owner = useMemo(() => ({
    client, sid, mounted: false, issued: 0, timer: undefined as ReturnType<typeof setTimeout> | undefined,
    nonces: new Map<string, string>(), busy: false,
  }), [client, sid])
  const [snapshot, set] = useState<View & { owner: typeof owner }>()
  const view = snapshot?.owner === owner ? snapshot : empty
  const control = useMemo(() => {
    if (!sid || !client?.splitChecks) return
    const here = () => owner.mounted && last.current.current() === sid
    const schedule = (ms: number) => {
      clearTimeout(owner.timer)
      if (owner.mounted) owner.timer = setTimeout(refresh, ms)
    }
    function refresh() {
      if (!owner.mounted) return
      clearTimeout(owner.timer)
      const seq = ++owner.issued
      void client!.splitChecks(sid!).then(({ checks, commands }) => {
        if (!owner.mounted || seq !== owner.issued) return
        const mine = checks.filter(c => c.sessionId === sid)
        for (const r of mine) if (owner.nonces.get(key(r)) === r.requestId) owner.nonces.delete(key(r))
        set({ owner, checks: mine, commands, loading: false, offline: false })
        if (mine.some(c => c.active)) schedule(750)
      }).catch(() => {
        if (!owner.mounted || seq !== owner.issued) return
        set(old => ({ ...(old?.owner === owner ? old : empty), owner, offline: true, loading: false }))
        schedule(4500)
      })
    }
    async function change(job: () => Promise<SplitCheck>) {
      if (!here() || owner.busy) return
      owner.busy = true
      try {
        const response = await job()
        if (!here() || response.sessionId !== sid) return
        ++owner.issued
        set(prev => {
          const old = prev?.owner === owner ? prev : empty
          const other = old.checks.filter(c => c.id !== response.id)
          return { ...old, owner, checks: [response, ...other], loading: false }
        })
      } finally {
        owner.busy = false
        if (here()) refresh()
      }
    }
    const start = async (input: Omit<StartSplitCheckBody, 'requestId'>) => {
      if (!here() || owner.busy) return
      const k = key(input)
      const requestId = owner.nonces.get(k) ?? crypto.randomUUID()
      owner.nonces.set(k, requestId)
      await change(async () => {
        try {
          const receipt = await client.startSplitCheck(sid, { ...input, requestId })
          owner.nonces.delete(k)
          return receipt
        } catch (e) {
          const status = (e as { status?: number }).status
          if (status && status >= 400 && status < 500) owner.nonces.delete(k)
          throw e
        }
      })
    }
    const stop = async (c: SplitCheck) => {
      if (c.sessionId === sid && c.active) await change(() => client.stopSplitCheck(sid, c.id))
    }
    const answer = async (c: SplitCheck, allow: boolean) => {
      const token = c.approvalId
      if (c.sessionId !== sid || !c.active || c.status !== 'awaiting_test' || !token) return
      const spec = c.visual
      if (allow && spec?.vision && !c.visualModel) return
      await change(() => {
        if (!allow || !spec) return client.answerSplitCheck(sid, c.id, token, allow)
        if (!spec.stack && !spec.vision) return client.answerSplitCheck(sid, c.id, token, true, true)
        return client.answerSplitCheck(sid, c.id, token, true, true, {
          ...(spec.vision ? { vision: true } : {}), ...(spec.stack ? { stack: true } : {}),
        })
      })
    }
    const show = async (c: SplitCheck, child: boolean) => {
      if (!here() || c.sessionId !== sid) return
      if (last.current.mini && !await last.current.expand()) return
      if (!here()) return
      if (child && c.childSessionId) { last.current.open(c.childSessionId); return }
      requestAnimationFrame(() => {
        if (!here()) return
        const card = [...document.querySelectorAll<HTMLElement>('.main [data-split-call]')].find(el => el.dataset.splitCall === c.toolCallId)
        const target = card?.querySelector<HTMLElement>('[data-testid="split-check"]') ?? card
        if (!target) return
        last.current.unstick()
        target.scrollIntoView({ block: 'center' })
        target.focus({ preventScroll: true })
      })
    }
    return {
      refresh, start, stop, answer, openChild: (c: SplitCheck) => void show(c, true), goToCheck: (c: SplitCheck) => void show(c, false),
      merged(id: string) {
        if (!here()) return
        set(old => old?.owner === owner ? { ...old, checks: old.checks.map(c => c.id === id ? { ...c, active: false, status: 'merged' } : c) } : old)
        refresh()
      },
    }
  }, [client, sid, owner])
  useEffect(() => {
    if (!control) return
    owner.mounted = true
    control.refresh()
    window.addEventListener('focus', control.refresh)
    return () => {
      owner.mounted = false
      owner.issued++
      window.removeEventListener('focus', control.refresh)
      clearTimeout(owner.timer)
    }
  }, [control, owner])
  const value = useMemo<Checks | null>(() => control ? { ...control, checks: view.checks, commands: view.commands, offline: view.offline, loading: view.loading } : null, [control, view])
  return <Context.Provider value={value}>{props.children}</Context.Provider>
}
