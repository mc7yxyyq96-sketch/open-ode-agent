/**
 * The proposer: one tool-less model call that reads the current harness files, the edit history (what was tried,
 * ΔS, ΔC, verdict) and how the current harness did, and suggests up to N small edits, each with a hypothesis.
 * Everything sent is masked (脱敏) on this computer first; the model endpoint must pass the outbound allowlist.
 */
import { generateText, type LanguageModel } from 'ai'
import { REDACTION_KINDS } from '../enterprise/config'
import { assertRemoteAllowed, type EgressPolicyMatcher } from '../enterprise/egress'
import { Redactor } from '../enterprise/redaction'
import type { EvalTask } from '../selfimprove/evalset'
import type { TaskResult } from '../optimize/gepa'
import type { EditRecord } from './history'
import { MAX_EDIT_LINES, type HarnessEdit, type HarnessFile } from './repo'

/** marker the proposer system prompt starts with (the mock provider keys off it) */
export const EVOLVE_SYSTEM_PROMPT = `You are evolving the harness of a coding agent: its skills (skills/<name>/SKILL.md) and sub-agent roles (agents/<name>.md).
You see the current files, the history of edits tried before with their measured effect (dS = score change, dC = relative cost change, verdict), and how the current harness did on an evaluation.
- Suggest small, general improvements. Each edit replaces one whole file (or adds one) and changes at most ${MAX_EDIT_LINES} lines. Do not repeat an edit that was rejected.
- Never mention the evaluation, its tasks or check commands, and never special-case them; that gets the edit refused.
- Values like <SECRET_1> were masked on purpose; never write one.
Answer with JSON only: {"edits":[{"path":"skills/<name>/SKILL.md","text":"<the whole new file>","hypothesis":"why this should raise the score"}]}`

export interface ProposeOptions {
  model: LanguageModel
  files: HarnessFile[]
  history: EditRecord[]
  results: Array<{ task: EvalTask; result: TaskResult }>
  max: number
  baseURL?: string
  redactor?: Redactor
  egress?: EgressPolicyMatcher
  signal?: AbortSignal
  price?: (u: { inputTokens: number; outputTokens: number }) => number | undefined
}

export function proposerPrompt(o: Pick<ProposeOptions, 'files' | 'history' | 'results' | 'max'>, redactor: Redactor): string {
  const files = o.files.map((f) => `<file path="${f.path}">\n${f.text.slice(0, 8000)}\n</file>`).join('\n')
  const hist = o.history
    .slice(-20)
    .map((h) => `- round ${h.round} ${h.component}: "${h.hypothesis.slice(0, 200)}" dS=${h.dS} dC=${h.dC} ${h.verdict}`)
    .join('\n')
  const res = o.results.map((r) => `<result score="${r.result.score.toFixed(2)}">\nTask: ${r.task.prompt.slice(0, 800)}\nWhat happened: ${r.result.feedback.slice(-800)}\n</result>`).join('\n')
  return redactor.mask(`Suggest at most ${o.max} edit(s).\n<harness>\n${files || '(no files yet)'}\n</harness>\n<history>\n${hist || '(nothing tried yet)'}\n</history>\n<evaluation>\n${res}\n</evaluation>`)
}

export function parseProposal(text: string, max: number): HarnessEdit[] {
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  const raw = fence ? fence[1]! : text.slice(Math.max(0, text.indexOf('{')), text.lastIndexOf('}') + 1)
  let j: any
  try {
    j = JSON.parse(raw)
  } catch {
    return []
  }
  const list: unknown[] = Array.isArray(j?.edits) ? j.edits : Array.isArray(j) ? j : []
  return list
    .filter((e: any) => e && typeof e.path === 'string' && typeof e.text === 'string' && typeof e.hypothesis === 'string')
    .slice(0, max)
    .map((e: any) => ({ path: e.path.trim(), text: e.text, hypothesis: e.hypothesis.trim().slice(0, 500) }))
}

export async function proposeEdits(o: ProposeOptions): Promise<{ edits: HarnessEdit[]; usd?: number }> {
  if (o.baseURL) await assertRemoteAllowed(o.baseURL, o.egress)
  const redactor = o.redactor ?? new Redactor({ kinds: [...REDACTION_KINDS] })
  const r = await generateText({ model: o.model, system: EVOLVE_SYSTEM_PROMPT, messages: [{ role: 'user', content: proposerPrompt(o, redactor) }], maxRetries: 1, ...(o.signal ? { abortSignal: o.signal } : {}) })
  const usd = o.price?.({ inputTokens: r.usage?.inputTokens ?? 0, outputTokens: r.usage?.outputTokens ?? 0 })
  const edits = parseProposal(r.text ?? '', o.max).map((e) => ({ ...e, text: redactor.unmask(e.text) }))
  return { edits, ...(usd !== undefined ? { usd } : {}) }
}
