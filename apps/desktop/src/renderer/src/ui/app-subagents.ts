/**
 * BL-342-p16: the Agents panel's sub-agent state (stored children, open child, its transcript, run-time ticker)
 * and the Permissions panel's audit state, extracted verbatim from App.tsx (no behavior change).
 * App.tsx keeps the panel mount; these hooks own the state, the loads and their effects.
 */
import type { AgentClient, ChatItem } from '@ode/client'
import type { PermissionAuditResponse, SubagentSummary, SubagentTranscript } from '@ode/server'
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { agentRows, agentsBadge, childTranscript, isActive, isExternalRow, liveKey } from '../lib/agents'
import type { PanelId } from './Panels'

type SetPanel = Dispatch<SetStateAction<PanelId | null>>

export function useAppSubAgents(o: { client?: AgentClient; sid?: string; panel: PanelId | null; setPanel: SetPanel; items: ChatItem[]; structKey?: string; busy: boolean }) {
  const { client, sid, panel, setPanel } = o
  const state = { items: o.items, busy: o.busy }
  // Agents panel: the server's stored children of this session, the open child and its transcript
  const [agentsStored, setAgentsStored] = useState<{ sid: string; list: SubagentSummary[]; loading?: boolean }>()
  const [agentSel, setAgentSel] = useState<string | null>(null)
  const [agentTx, setAgentTx] = useState<{ id: string; data?: SubagentTranscript; error?: string; loading?: boolean }>()
  const [now, setNow] = useState(() => Date.now())
  const rowsAgents = useMemo(() => agentRows(state.items, agentsStored?.sid === sid ? agentsStored?.list : []), [o.structKey ?? state.items, agentsStored, sid])
  const agentsTab = agentsBadge(rowsAgents)
  const anyAgentActive = rowsAgents.some(isActive)
  const taskKey = rowsAgents.map((r) => `${r.id}:${r.state}`).join(',')
  const loadAgents = useCallback(
    (id: string) => {
      if (!client) return
      setAgentsStored((x) => (x?.sid === id ? { ...x, loading: true } : { sid: id, list: [], loading: true }))
      client.agents(id).then(
        (list) => setAgentsStored((x) => (!x || x.sid === id ? { sid: id, list } : x)),
        () => setAgentsStored((x) => (x?.sid === id ? { ...x, loading: false } : x)),
      )
    },
    [client],
  )
  // reload the stored list when the session changes, a child starts or ends, and when a turn ends
  useEffect(() => {
    if (sid && (panel === 'agents' || taskKey)) loadAgents(sid)
  }, [sid, panel === 'agents', taskKey, state.busy, loadAgents])
  useEffect(() => {
    setAgentSel(null)
    setAgentTx(undefined)
  }, [sid])
  // run-time counters tick while a child works and the panel shows
  useEffect(() => {
    if (panel !== 'agents' || !anyAgentActive) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [panel, anyAgentActive])
  // the open child's transcript: fetched on open and whenever the live child makes progress
  const selKey = agentSel ? liveKey(state.items, agentSel) : ''
  const loadTranscript = useCallback(
    (id: string) => {
      if (!client || !sid) return
      setAgentTx((x) => (x?.id === id ? { ...x, loading: true } : { id, loading: true }))
      client.agentTranscript(sid, id).then(
        (data) => setAgentTx((x) => (x?.id === id ? { id, data } : x)),
        (e) => setAgentTx((x) => (x?.id === id ? { ...x, loading: false, error: e.message } : x)),
      )
    },
    [client, sid],
  )
  useEffect(() => {
    if (!agentSel || panel !== 'agents') return
    const t = setTimeout(() => loadTranscript(agentSel), agentTx?.id === agentSel ? 150 : 0)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentSel, panel, selKey, loadTranscript])
  const openAgent = (id: string) => {
    const row = rowsAgents.find((r) => r.id === id)
    if (isExternalRow(row) && row?.toolCallId) {
      // no child session to read: show the run's card in the transcript instead
      document.querySelector(`.xa-run[data-tool-id="${CSS.escape(row.toolCallId)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      return
    }
    setAgentSel(id)
    setPanel('agents')
  }
  // NS-c: a woken-up child runs while the main chat is idle (no Task-card progress): poll its list + open transcript
  const polling = panel === 'agents' && !!sid && rowsAgents.some((r) => r.live === 'helper' || (r.state === 'running' && !state.busy))
  useEffect(() => {
    if (!polling || !sid) return
    const h = setInterval(() => (loadAgents(sid), agentSel && loadTranscript(agentSel)), 1500)
    return () => clearInterval(h)
  }, [polling, sid, agentSel, loadAgents, loadTranscript])
  const childTalk = client && sid ? { client, sid, rows: rowsAgents, onOpen: setAgentSel, onSent: () => (loadAgents(sid), agentSel && loadTranscript(agentSel)) } : undefined
  const tx = useMemo(() => (agentTx?.data && agentTx.id === agentSel ? childTranscript(agentTx.data.messages) : undefined), [agentTx, agentSel])
  const selRow = rowsAgents.find((r) => r.id === agentSel)
  // open the Agents panel the first time sub-agents start (unless another panel is showing)
  const hadAgents = useRef(false)
  useEffect(() => {
    if (anyAgentActive && !hadAgents.current) setPanel((p) => p ?? 'agents')
    hadAgents.current = rowsAgents.length > 0
  }, [anyAgentActive, rowsAgents.length])
  return { agentsStored, agentSel, setAgentSel, agentTx, now, rowsAgents, agentsTab, loadAgents, loadTranscript, openAgent, tx, selRow, childTalk }
}

// ---- permission audit (BL-097b): reload on session change, when a turn ends, and on new items while the panel is open ----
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
  // BL-214: the palette can open the Permissions panel on its Rules & test view
  const [permViewReq, setPermViewReq] = useState<{ view: 'decisions' | 'rules'; n: number }>()
  return { auditHere, loadAudit, permViewReq, setPermViewReq }
}
