import { createContext } from 'react'
import type { ChatItem } from '@ode/client'
import type { LiveSource, VisualReport, VisualSpec } from '@ode/core'
import type { SplitCheck } from '@ode/server'
import type { LiveLeaf } from '../ui/LiveCanvas'
import { restricted } from './fold-inspector'
import { splitTasks, teamOutput } from './split-retries'
import { waveLabel } from './split-waves'
import { frameworkChoice, validateStack } from './visual-stack'

export type PreviewFocus = { team: string; source?: LiveSource }
export type PreviewRun = { entry: string; previous: string[]; stack?: VisualSpec['stack'] }
export const PreviewFold = createContext<{
  open(focus: PreviewFocus): void
  viewing?: boolean
  selected?: LiveSource
} | undefined>(undefined)

export const previousTeams = (items: ChatItem[]) =>
  items.flatMap(it => it.kind === 'tool' && it.name === 'Split' ? [it.id] : [])

const shortLine = (s: unknown, max = 240) => typeof s === 'string' && s.length > 0 && s.length <= max &&
  !/[\p{Cc}\p{Cf}]|data:image|\/9j\//iu.test(s)

// This is presentation only. Never infer merge authority from model output.
export function displayReport(value?: VisualReport) {
  if (!value || typeof value.passed !== 'boolean' || typeof value.digest !== 'string' ||
    typeof value.entry !== 'string' || !Array.isArray(value.screens) || value.screens.length !== 2 ||
    !value.screens.every(s => s && typeof s.hash === 'string' && Number.isInteger(s.steps) &&
      Number.isInteger(s.width) && Number.isInteger(s.height) && Array.isArray(s.issues) && s.issues.length <= 100 &&
      s.issues.every(i => i && typeof i.code === 'string' && typeof i.detail === 'string' &&
        (!i.selector || typeof i.selector === 'string')))) return
  if (value.attempts !== undefined && ![1,2,3,4].includes(value.attempts)) return
  const r = value.review
  if (r !== undefined && (!r || !['pass', 'revise', 'unavailable'].includes(r.verdict) ||
      (value.passed && r.verdict !== 'pass') || (!shortLine(r.model) && !(r.verdict === 'unavailable' && r.model === '')) ||
      !shortLine(r.summary) || !Array.isArray(r.issues) || r.issues.length > 6 || (r.issues.length > 0) !== (r.verdict === 'revise') ||
      !r.issues.every(i => i && [390,1024].includes(i.width) && shortLine(i.detail)) ||
      !Array.isArray(r.hashes) || r.hashes.length !== 2 ||
      !r.hashes.every((hash, i) => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash) && hash === value.screens[i]?.hash))) return
  return value
}

export function receiptSpec(output?: string): VisualSpec | undefined {
  const spec = teamOutput(output)?.visual
  const stack = spec?.stack
  if (stack !== undefined && (!stack || typeof stack.frontend !== 'string' || typeof stack.backend !== 'string' ||
    (stack.files !== undefined && (!Array.isArray(stack.files) || !stack.files.every((s: unknown) => typeof s === 'string'))) ||
    validateStack(stack, false) || (stack.framework && !frameworkChoice(spec)))) return
  if (spec?.vision !== undefined && !shortLine(spec.vision?.goal, 512)) return
  if (spec?.repairLimit !== undefined && ![0,1,2,3].includes(spec.repairLimit)) return
  if (spec && typeof spec.entry === 'string' && (spec.clicks === undefined || (Array.isArray(spec.clicks) &&
    spec.clicks.length <= 10 && spec.clicks.every((s: unknown) => typeof s === 'string'))) &&
    (spec.expect === undefined || (spec.expect && typeof spec.expect.selector === 'string' && typeof spec.expect.text === 'string'))) return spec
}

// The gallery, receipt and merge button must all refer to the same candidate
// and the model named in its approval. The server still decides the merge.
export function candidateReport(check?: SplitCheck) {
  if (!check?.candidate || !check.visual || check.candidate !== check.visualCandidate) return
  const report = displayReport(check.visualReport)
  if (!report || report.entry !== check.visual.entry) return
  if (report.passed && (!/^[a-f0-9]{64}$/.test(report.digest) ||
      !report.screens.every((s, i) => s.width === (i ? 390 : 1024) && s.height === (i ? 780 : 720) &&
        s.steps === (check.visual?.clicks?.length ?? 0) && !s.issues.length && /^[a-f0-9]{64}$/.test(s.hash)))) return
  if (check.visual.vision && report.passed && (!check.visualModel || report.review?.model !== check.visualModel)) return
  return report
}

// Access stays tied to the original tool call. A new turn must not reuse the
// previous opt-in, even when both turns use the same entry filename.
export function previewRoster(items: ChatItem[], checks: SplitCheck[], zh: boolean, focus?: PreviewFocus, run?: PreviewRun) {
  const calls = items.filter(it => it.kind === 'tool' && it.name === 'Split')
  const member = focus?.team ? calls.find(it => it.kind === 'tool' && it.id === focus.team) : calls.at(-1)
  if (!member || member.kind !== 'tool' || restricted(member) ||
    calls.filter(it => it.kind === 'tool' && it.id === member.id).length !== 1) return { leaves: [] as LiveLeaf[] }
  const tasks = splitTasks(member)
  if (tasks.length > 6 || new Set(tasks.map(t => t.id)).size !== tasks.length) return { leaves: [] as LiveLeaf[] }
  const leaves: LiveLeaf[] = tasks.filter(t => t.branch && t.status !== 'queued').map(t => ({
    source: { toolCallId: member.id, taskId: t.id }, title: waveLabel(t.description), status: t.status,
    visual: displayReport(t.visual), visualRetest: t.visualRetest,
  }))
  const focusId = focus?.source && 'checkId' in focus.source ? focus.source.checkId : undefined
  const candidates = checks.filter(c => c.toolCallId === member.id && c.candidate && c.status !== 'stopped' && c.status !== 'stale')
  const check = focusId ? candidates.find(c => c.id === focusId) : candidates.sort((a,b) => b.createdAt - a.createdAt)[0]
  if (check) leaves.push({
    source: { checkId: check.id }, title: zh ? '验收版本' : 'Candidate', status: check.status,
    visual: candidateReport(check),
  })
  const first = run && previousTeams(items).find(id => !run.previous.includes(id))
  const visualEntry = first === member.id && member.input?.adaptive === true ? run?.entry : undefined
  // A receipt only suggests an item in the server's read-only discovery list.
  // No launch token, revision or prior execution permission is ever reused.
  const suggestedStack = check?.visual?.stack ?? (visualEntry && run ? run.stack : undefined) ?? receiptSpec(member.output)?.stack
  return { leaves, visualEntry, team: member.id, suggestedStack }
}
