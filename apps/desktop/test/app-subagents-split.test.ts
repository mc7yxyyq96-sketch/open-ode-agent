// @vitest-environment jsdom
/**
 * BL-342-p16: the Agents panel / permission audit state moved out of App.tsx into ui/app-subagents.ts.
 * Same loads, same effects, same returned values; App.tsx only mounts the panels.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createElement, useState } from 'react'
import { describe, expect, it } from 'vitest'
import { useAppPermissionAudit, useAppSubAgents } from '../src/renderer/src/ui/app-subagents'

const root = path.resolve(import.meta.dirname, '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const stored = [{ id: 'kid-1', toolCallId: 'tc1', role: 'explore', description: 'look around', model: 'mock/m', status: 'running', createdAt: new Date(0).toISOString(), toolCalls: 2 }]

function fakeClient() {
  const calls: string[] = []
  const client = {
    agents: async (sid: string) => (calls.push(`agents:${sid}`), stored),
    agentTranscript: async (sid: string, id: string) => (calls.push(`tx:${sid}:${id}`), { messages: [{ role: 'user', content: 'brief here' }] }),
    permissionAudit: async (sid: string) => (calls.push(`audit:${sid}`), { entries: [{ id: 'e1' }] }),
  }
  return { client, calls }
}

async function mount(sid0: string, busy = false) {
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const { client, calls } = fakeClient()
  const out: { sub?: ReturnType<typeof useAppSubAgents>; audit?: ReturnType<typeof useAppPermissionAudit>; panel?: string | null; setSid?: (s: string) => void; setPanel?: (p: 'agents') => void } = {}
  function Harness() {
    const [panel, setPanel] = useState<null | 'agents' | 'audit' | 'plan'>(null)
    const [sid, setSid] = useState(sid0)
    const c = client as never // structural fake client
    out.sub = useAppSubAgents({ client: c, sid, panel, setPanel: setPanel as never, items: [], busy })
    out.audit = useAppPermissionAudit({ client: c, sid, panel, items: [], busy })
    out.panel = panel
    out.setSid = setSid
    out.setPanel = setPanel
    return null
  }
  const el = document.createElement('div')
  const r = createRoot(el)
  await act(async () => r.render(createElement(Harness)))
  await act(async () => new Promise((res) => setTimeout(res, 20)))
  return { out, calls, act, unmount: () => act(async () => r.unmount()) }
}

describe('BL-342-p16 sub-agents + permission audit hooks', () => {
  it('loads the audit for the open chat; stored children load with the Agents panel (not before), which then stays open', async () => {
    const { out, calls, act, unmount } = await mount('s1')
    expect(calls).toEqual(['audit:s1'])
    expect(out.panel).toBe(null)
    await act(async () => out.setPanel?.('agents'))
    await act(async () => new Promise((res) => setTimeout(res, 20)))
    expect(calls).toContain('agents:s1')
    expect(out.sub?.rowsAgents.map((r) => r.id)).toEqual(['kid-1'])
    expect(out.sub?.agentsTab.live).toBe(true)
    expect(out.panel).toBe('agents')
    expect(out.audit?.auditHere?.sid).toBe('s1')
    expect(out.audit?.auditHere?.data).toEqual({ entries: [{ id: 'e1' }] })
    await unmount()
  })

  it('openAgent selects the child and fetches its transcript; another chat clears the selection', async () => {
    const { out, calls, act, unmount } = await mount('s1')
    await act(async () => out.sub?.openAgent('kid-1'))
    await act(async () => new Promise((res) => setTimeout(res, 30)))
    expect(out.sub?.selRow?.id).toBe('kid-1')
    expect(calls).toContain('tx:s1:kid-1')
    expect(out.sub?.tx?.items).toBeDefined()
    await act(async () => out.setSid?.('s2'))
    await act(async () => new Promise((res) => setTimeout(res, 20)))
    expect(out.sub?.selRow).toBeUndefined()
    expect(out.sub?.agentTx).toBeUndefined()
    expect(calls).toContain('agents:s2')
    expect(out.audit?.auditHere?.sid).toBe('s2')
    await unmount()
  })

  it('a busy chat does not reload the audit unless the Permissions panel is open', async () => {
    const { calls, unmount } = await mount('s1', true)
    expect(calls.filter((c) => c.startsWith('audit:'))).toEqual([])
    await unmount()
  })

  it('App.tsx uses the hooks and no longer owns the moved state', () => {
    const app = read('src/renderer/src/App.tsx')
    expect(app).toContain("from './ui/app-subagents'")
    expect(app).toMatch(/useAppSubAgents\(\{ client, sid, panel, setPanel/)
    expect(app).toMatch(/useAppPermissionAudit\(\{ client, sid, panel/)
    for (const gone of ['setAgentsStored', 'setAgentTx', 'setAudit(', 'client.agentTranscript(', 'client.permissionAudit(', 'hadAgents']) expect(app).not.toContain(gone)
    const hooks = read('src/renderer/src/ui/app-subagents.ts')
    for (const kept of ['client.agents(id)', 'client.agentTranscript(sid, id)', 'client.permissionAudit(id)', "setPanel((p) => p ?? 'agents')", 'agentTx?.id === agentSel ? 150 : 0']) expect(hooks).toContain(kept)
  })
})
