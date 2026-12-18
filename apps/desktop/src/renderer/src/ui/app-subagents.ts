/**
 * Sub-agent state shared by the fold and the Agents panel (children, transcript, run-time ticker)
 * and the Permissions panel's audit state.
 * App.tsx keeps the panel mount; these hooks own the state, the loads and their effects.
 */
import { TASK_TOOL, type AgentClient, type ChatItem } from '@ode/client'
import type { PermissionAuditResponse, SubagentSummary, SubagentTranscript } from '@ode/server'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { isWorkChild } from '../lib/work-team'
import { agentRows, agentsBadge, childTranscript, isActive, isExternalRow, liveKey } from '../lib/agents'
import type { PanelId } from './Panels'

type SetPanel = Dispatch<SetStateAction<PanelId | null>>

export function useAppSubAgents(o: { client?: AgentClient; sid?: string; panel: PanelId | null; setPanel: SetPanel; items: ChatItem[]; structKey?: string; busy: boolean; fold?: boolean }) {
  const { client, sid, panel, setPanel, fold = false } = o
  const state = { items: o.items, busy: o.busy }
  // Agents panel: the server's stored children of this session, the open child and its transcript
  const [stored, setAgentsStored] = useState<{ sid: string; list: SubagentSummary[]; loading?: boolean }>()
  const [selection, setSelection] = useState<{ sid: string; id: string }>()
  const [transcript, setAgentTx] = useState<{ sid: string; id: string; data?: SubagentTranscript; error?: string; loading?: boolean }>()
  const [now, setNow] = useState(() => Date.now())
  const agentsStored = stored?.sid === sid ? stored : undefined
  const agentSel = selection?.sid === sid ? selection?.id ?? null : null
  const agentTx = transcript?.sid === sid && transcript?.id === agentSel ? transcript : undefined
  const setAgentSel = useCallback((id: string | null) => setSelection(sid && id ? { sid, id } : undefined), [sid])
  // Child approvals can change while the number of completed tools (the structural key) stays the same.
  // Visit only Task positions on token deltas, keeping the full row merge off the streaming path.
  const taskPositions = useMemo(() => state.items.flatMap((it, i) => it.kind === 'tool' && it.name === TASK_TOOL ? [i] : []), [o.structKey ?? state.items, sid])
  const taskKey = taskPositions.map((i) => {
    const t = state.items[i]
    if (t?.kind !== 'tool' || !t.agent) return ''
    const a = t.agent
    return `${a.id}:${t.status}:${a.status}:${a.status === 'running' && a.items.some((c) => c.status === 'awaiting')}`
  }).join(',')
  const agentItems = useMemo(() => sid ? taskPositions.map((i) => state.items[i]!) : [], [taskPositions, sid, taskKey])
  const rowsAgents = useMemo(() => agentRows(agentItems, agentsStored?.list), [agentItems, agentsStored?.list])
  const agentsTab = agentsBadge(rowsAgents)
  const anyAgentActive = rowsAgents.some(isActive)
  // Ignore stale requests even after a rapid A → B → A switch or overlapping list refreshes.
  const requests = useMemo(() => ({ active: true, list: 0, tx: 0, loading: false, reading: false }), [client, sid])
  useLayoutEffect(() => {
    requests.active = true
    setSelection(undefined)
    setAgentTx(undefined)
    setAgentsStored(undefined)
    return () => {
      requests.active = false
    }
  }, [requests])
  const loadAgents = useCallback(
    (id: string) => {
      if (!client?.agents || id !== sid || !requests.active) return
      const seq = ++requests.list
      requests.loading = true
      setAgentsStored((x) => (x?.sid === id ? { ...x, loading: true } : { sid: id, list: [], loading: true }))
      client.agents(id).then(
        (list) => {
          if (!requests.active || seq !== requests.list) return
          requests.loading = false
          setAgentsStored({ sid: id, list })
        },
        () => {
          if (!requests.active || seq !== requests.list) return
          requests.loading = false
          setAgentsStored((x) => (x?.sid === id ? { ...x, loading: false } : x))
        },
      )
    },
    [client, requests, sid],
  )
  // Discover stored helpers even without live Task cards. Fold mode needs no open panel.
  const showing = fold || panel === 'agents'
  const refreshOnTurn = (panel === 'agents' || !!taskKey) && state.busy
  useEffect(() => {
    if (sid && (showing || taskKey)) loadAgents(sid)
  }, [sid, showing, taskKey, refreshOnTurn, loadAgents])
  // run-time counters tick while a child works and the panel shows
  useEffect(() => {
    if (panel !== 'agents' || !anyAgentActive) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [panel, anyAgentActive])
  // the open child's transcript: fetched on open and whenever the live child makes progress
  const selKey = agentSel ? liveKey(agentItems, agentSel) : ''
  const loadTranscript = useCallback(
    (id: string) => {
      if (!client || !sid || !requests.active) return
      const seq = ++requests.tx
      requests.reading = true
      setAgentTx((x) => (x?.sid === sid && x.id === id ? { ...x, loading: true } : { sid, id, loading: true }))
      client.agentTranscript(sid, id).then(
        (data) => {
          if (!requests.active || seq !== requests.tx) return
          requests.reading = false
          setAgentTx({ sid, id, data })
        },
        (e) => {
          if (!requests.active || seq !== requests.tx) return
          requests.reading = false
          setAgentTx((x) => (x?.sid === sid && x.id === id ? { ...x, loading: false, error: e.message } : x))
        },
      )
    },
    [client, sid, requests],
  )
  useEffect(() => {
    if (!agentSel || panel !== 'agents') return
    const t = setTimeout(() => loadTranscript(agentSel), agentTx?.id === agentSel ? 150 : 0)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentSel, panel, selKey, loadTranscript])
  const openAgent = useCallback((id: string) => {
    const row = rowsAgents.find((r) => r.id === id)
    if (isExternalRow(row) && row?.toolCallId) {
      // no child session to read: show the run's card in the transcript instead
      document.querySelector(`.xa-run[data-tool-id="${CSS.escape(row.toolCallId)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      return
    }
    setAgentSel(id)
    setPanel('agents')
  }, [rowsAgents, setAgentSel, setPanel])
  // a woken-up child runs while the main chat is idle (no Task-card progress): poll its list + open transcript
  const polling = showing && !!sid && rowsAgents.some((r) => r.live === 'helper' || (isActive(r) && !state.busy))
  useEffect(() => {
    if (!polling || !sid) return
    const h = setInterval(() => {
      if (!requests.loading) loadAgents(sid)
      if (panel === 'agents' && agentSel && !requests.reading) loadTranscript(agentSel)
    }, 1500)
    return () => clearInterval(h)
  }, [polling, sid, panel, agentSel, requests, loadAgents, loadTranscript])
  const childTalk = client && sid ? { client, sid, rows: rowsAgents, onOpen: setAgentSel, onSent: () => (loadAgents(sid), agentSel && loadTranscript(agentSel)) } : undefined
  const selRow = rowsAgents.find((r) => r.id === agentSel)
  const hideBrief = isWorkChild(state.items, selRow?.toolCallId)
  const tx = useMemo(() => {
    if (!agentTx?.data || agentTx.id !== agentSel) return
    const view = childTranscript(agentTx.data.messages)
    return hideBrief ? { ...view, brief: undefined } : view
  }, [agentTx, agentSel, hideBrief])
  // open the Agents panel the first time sub-agents start (unless another panel is showing)
  const hadAgents = useRef(false)
  useEffect(() => {
    if (!fold && anyAgentActive && !hadAgents.current) setPanel((p) => p ?? 'agents')
    hadAgents.current = rowsAgents.length > 0
  }, [fold, anyAgentActive, rowsAgents.length, setPanel])
  return { agentItems, agentsStored, agentSel, setAgentSel, agentTx, now, rowsAgents, agentsTab, loadAgents, loadTranscript, openAgent, tx, selRow, childTalk }
}

// ---- permission audit: reload on session change, when a turn ends, and on new items while the panel is open ----
export function useAppPermissionAudit(o: { client?: AgentClient; sid?: string; panel: PanelId | null; items: ChatItem[]; busy: boolean }) {
  const { client, sid, panel } = o
  const state = { items: o.items, busy: o.busy }
  const [audit, setAudit] = useState<{ sid: string; data?: PermissionAuditResponse; error?: string; loading?: boolean }>()
  const loadAudit = useCallback(
    (id: string) => {
      if (!client) return
      setAudit((a) => (a?.sid === id ? { ...a, loading: true, error: undefined } : { sid: id, loading: true }))
      client.permissionAudit(id).then(
        (data) => setAudit((a) => (!a || a.sid === id ? { sid: id, data } : a)),
        (e) => setAudit((a) => (!a || a.sid === id ? { sid: id, data: a?.data, error: a?.data ? undefined : (e?.message ?? String(e)) } : a)),
      )
    },
    [client],
  )
  useEffect(() => {
    if (sid && !state.busy) loadAudit(sid)
    else if (sid && panel === 'audit') loadAudit(sid)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sid, state.busy, panel === 'audit' ? state.items.length : -1, panel === 'audit', loadAudit])
  const auditHere = audit?.sid === sid ? audit : undefined
  // the palette can open the Permissions panel on its Rules & test view
  const [permViewReq, setPermViewReq] = useState<{ view: 'decisions' | 'rules'; n: number }>()
  return { auditHere, loadAudit, permViewReq, setPermViewReq }
}
