import { PLAN_MODES, type ChatItem } from '@ode/client'
import type { PlanExecuteMode, PlanRecord } from '@ode/server'
import { t, tn } from '../i18n'

export const PLAN_TOOL = 'PresentPlan'

export type PlanCardState = 'ready' | 'executed' | 'superseded' | 'waiting'

export type PlanCardInfo = {
  title: string
  markdown: string
  /** steps counted from the markdown (the saved record wins when it describes this card) */
  steps: number
  version?: number
  relPath?: string
  state: PlanCardState
  executedMode?: PlanExecuteMode
  /** card shows the Execute controls */
  actionable: boolean
}

type ToolItem = Extract<ChatItem, { kind: 'tool' }>

/** id of the newest successful PresentPlan call: older cards are superseded revisions */
export function latestPlanId(items: ChatItem[]): string | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!
    if (it.kind === 'tool' && it.name === PLAN_TOOL && it.status !== 'error' && it.status !== 'denied') return it.id
  }
  return undefined
}

const countSteps = (md: string) => {
  let fence = false
  let n = 0
  for (const l of md.split('\n')) {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence
    else if (!fence && /^\d{1,3}[.)]\s+\S/.test(l)) n++
  }
  return n
}

/** What the plan card shows for a PresentPlan tool item. */
export function planCard(t: ToolItem, o: { latestId?: string; plan?: PlanRecord; mode?: string; busy: boolean }): PlanCardInfo {
  const input = (t.input ?? {}) as { title?: unknown; plan?: unknown }
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim() : 'Plan'
  const markdown = typeof input.plan === 'string' ? input.plan : ''
  const latest = t.id === o.latestId
  const record = latest && o.plan && o.plan.source === 'tool' ? o.plan : undefined
  const state: PlanCardState = t.status === 'running' ? 'waiting' : !latest ? 'superseded' : record?.executedAt ? 'executed' : 'ready'
  return {
    title,
    markdown,
    steps: record?.steps.length || countSteps(markdown),
    version: record?.version,
    relPath: record?.relPath,
    state,
    executedMode: record?.executedMode,
    actionable: state === 'ready' && o.mode === 'plan' && !o.busy && !!o.plan,
  }
}

/** the Execute split-button menu (current pick first is not needed: order is fixed, default first) */
export function executeMenu(busy: boolean) {
  return PLAN_MODES.map((m) => ({ id: m.mode, label: t(m.label), description: t(m.hint), disabled: busy }))
}

/** "4 steps · v2 · .ode/plans/x.md" */
export function planMeta(i: Pick<PlanCardInfo, 'steps' | 'version'>): string {
  const parts = [i.steps ? tn(i.steps, '{n} step', '{n} steps') : t('No steps')]
  if (i.version && i.version > 1) parts.push(t('revision {n}', { n: i.version }))
  return parts.join(' · ')
}

/** long plans start folded (the header + first lines stay visible) */
export const planFoldedByDefault = (markdown: string, state: PlanCardState) => state === 'superseded' || markdown.split('\n').length > 28
