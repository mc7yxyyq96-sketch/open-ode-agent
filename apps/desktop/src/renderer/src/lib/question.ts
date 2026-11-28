import type { AskedQuestion } from '@ode/client'
import type { QuestionAnswerBody } from '@ode/server'

/** Draft answer for one question while the card is open. */
export interface Draft {
  selected: string[]
  /** "Other" chosen (single choice) or the free-text field is in use */
  other: boolean
  text: string
}

export const emptyDraft = (): Draft => ({ selected: [], other: false, text: '' })

/** Toggle option `label` for question `q` (radio semantics unless multiSelect). */
export function pick(q: AskedQuestion, d: Draft, label: string): Draft {
  if (q.multiSelect) {
    const on = d.selected.includes(label)
    return { ...d, selected: on ? d.selected.filter((s) => s !== label) : [...d.selected, label] }
  }
  return { ...d, selected: d.selected[0] === label ? [] : [label], other: false }
}

/** Turn on/off the "Other" answer. Single choice: Other replaces the picked option. */
export function toggleOther(q: AskedQuestion, d: Draft, on = !d.other): Draft {
  return q.multiSelect ? { ...d, other: on } : { ...d, other: on, selected: on ? [] : d.selected }
}

const hasOptions = (q: AskedQuestion) => (q.options?.length ?? 0) > 0

export function isAnswered(q: AskedQuestion, d: Draft): boolean {
  const text = (d.other || !hasOptions(q)) && d.text.trim().length > 0
  return d.selected.length > 0 || text
}

/** The body for POST /questions/:id, or undefined while something is unanswered. */
export function buildReply(qs: AskedQuestion[], drafts: Draft[]): QuestionAnswerBody | undefined {
  if (!qs.every((q, i) => isAnswered(q, drafts[i] ?? emptyDraft()))) return undefined
  return {
    answers: qs.map((q, i) => {
      const d = drafts[i] ?? emptyDraft()
      const text = (d.other || !hasOptions(q)) && d.text.trim() ? d.text.trim() : undefined
      return { selected: d.selected, ...(text ? { text } : {}) }
    }),
  }
}

/** Short display strings for a given answer ("CSV", "Orders, Refunds", "“Parquet”"). */
export function answerSummary(reply: QuestionAnswerBody | undefined, i: number): string[] {
  if (!reply || reply.skipped) return []
  const a = reply.answers[i]
  if (!a) return []
  return [...a.selected, ...(a.text ? [`“${a.text}”`] : [])]
}
