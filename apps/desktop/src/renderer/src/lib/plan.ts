import { PLAN_STATE_LABEL, type PlanGraph, type PlanGraphNode, type PlanNodeState } from '@ode/client'
import { t, tmap } from '../i18n'

// BL-028: pure helpers behind the plan graph and the agent card's acceptance checklist.

/** the report marks a criterion as met: a line naming it (or its start) that says "met" and not "not met" */
export function acceptanceMet(report: string, criterion: string): boolean {
  const key = criterion.toLowerCase().slice(0, 40)
  return report
    .toLowerCase()
    .split('\n')
    .some((l) => l.includes(key) && /\b(met|pass(ed)?|done|yes)\b|✅|✓/.test(l) && !/\bnot met\b|\bunmet\b|✗|❌/.test(l))
}

/** BL-107b(7): node state labels in the UI language (the client table stays English) */
export const PLAN_STATE: Record<PlanNodeState, string> = tmap({ ...PLAN_STATE_LABEL })

/** "{n} running" per state, for the summary line */
const STATE_COUNT: Record<Exclude<PlanNodeState, 'done'>, string> = {
  running: '{n} running',
  awaiting: '{n} need approval',
  waiting: '{n} waiting',
  failed: '{n} failed',
  skipped: '{n} skipped',
  interrupted: '{n} stopped',
  rejected: '{n} rejected',
}
export const PLAN_STATE_COUNT_KEYS = Object.values(STATE_COUNT)

/** "2 of 5 done · 1 running · 2 waiting" in the UI language */
export function planSummaryText(g: Pick<PlanGraph, 'nodes'>): string {
  const c = (s: PlanNodeState) => g.nodes.filter((n) => n.state === s).length
  const parts = [t('{done} of {n} done', { done: c('done'), n: g.nodes.length })]
  for (const s of ['running', 'awaiting', 'waiting', 'failed', 'skipped', 'interrupted', 'rejected'] as const) {
    const k = c(s)
    if (k) parts.push(t(STATE_COUNT[s], { n: k }))
  }
  return parts.join(' · ')
}

/** "waits for scan, notes" on a waiting node */
export const waitsFor = (ids: string[]) => t('waits for {ids}', { ids: ids.join(t(', ')) })

/** what a node's tooltip says: description, deps, acceptance */
export function nodeTitle(n: PlanGraphNode): string {
  const head = t('{role} agent · {state}', { role: n.role, state: PLAN_STATE[n.state] })
  const lines = [`${n.hasId ? `#${n.id} · ` : ''}${head}`, n.description]
  if (n.waitingOn.length) lines.push(t('Waiting on {ids}', { ids: n.waitingOn.join(t(', ')) }))
  else if (n.dependsOn.length) lines.push(t('After {ids}', { ids: n.dependsOn.join(t(', ')) }))
  if (n.acceptance.length) lines.push(t('Acceptance:'), ...n.acceptance.map((a) => `• ${a}`))
  if (n.agentId) lines.push(t('Click to open its transcript'))
  return lines.filter(Boolean).join('\n')
}
