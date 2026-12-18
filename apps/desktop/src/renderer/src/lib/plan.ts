import { PLAN_STATE_LABEL, type PlanGraph, type PlanGraphNode, type PlanNodeState } from '@ode/client'
import { t, tmap } from '../i18n'

// pure helpers behind the plan graph and the agent card's acceptance checklist.

// The checklist mirrors explicit self-reports. Do not infer a verdict from
// the words of the criterion, its evidence, a different task, or human approval.
const positive = /^(?:met|pass(?:ed)?|done|yes|✅|✓|\[x\]|已?(?:通过|完成|达标|满足))[.。!！]?$/
const negative = /\b(?:no|not|never|unmet|fail(?:ed|s|ure)?|pending|skipped|unverified|incomplete|blocked|unknown|partial)\b|n['’]t\b|[未不没否]|失败|待验证|✗|❌|✘|\[ \]/
const label = (v: string) => v.trim().replace(/^\*\*(.+)\*\*$/, '$1').trim()
const verdict = (v: string) => label(v.replace(/^[\s|:：—–-]+|[\s|:：—–-]+$/g, ''))

export function acceptanceMet(report: string, criterion: string): boolean {
  const key = label(criterion.toLowerCase())
  if (!key) return false
  let marked = false
  let fenced = false
  for (const raw of report.toLowerCase().split('\n')) {
    if (/^\s*(?:~~~|```)/.test(raw)) {
      fenced = !fenced
      continue
    }
    if (fenced || /^\s*>/.test(raw)) continue
    const line = raw.replace(/^\s*(?:[-*•]\s+|\d+[.)]\s*)?/, '').trim()
    const start = line.indexOf(key)
    if (start < 0) continue
    let before = line.slice(0, start)
    let after = line.slice(start + key.length)
    if (before.endsWith('**') && after.startsWith('**')) {
      before = before.slice(0, -2)
      after = after.slice(2)
    }
    if (/\w$/.test(before) && /^\w/.test(key) || /\w$/.test(key) && /^\w/.test(after)) continue
    const prefix = verdict(before)
    const suffix = verdict(after)
    // A separate criterion such as "Integration tests: failed" must not
    // override a matching "Tests: passed" in the same checklist.
    if (prefix && !positive.test(prefix) && !negative.test(prefix) && /^[\s]*[:：|—–]/.test(after)) continue
    if (negative.test(prefix + ' ' + suffix)) return false
    if ((!prefix && positive.test(suffix)) || (!suffix && positive.test(prefix))) marked = true
    else if ((!prefix && /^[\s:：|—–-]/.test(after)) || positive.test(prefix)) return false
  }
  return marked
}

/** (7): node state labels in the UI language (the client table stays English) */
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
