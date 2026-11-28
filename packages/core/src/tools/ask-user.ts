import { z } from 'zod'
import { defineTool } from './types'

export const ASK_USER_TOOL = 'AskUserQuestion'

const option = z.object({
  label: z.string().min(1).max(80).describe('1-5 words, shown on the button'),
  description: z.string().max(300).optional().describe('One-line trade-off'),
})

const question = z.object({
  question: z.string().min(1).max(500).describe('The full question'),
  header: z.string().max(24).optional().describe('Very short tag, e.g. "Scope"'),
  options: z.array(option).max(6).optional().describe('2-6 choices; omit for an open question'),
  multiSelect: z.boolean().optional().describe('Allow picking several options'),
})

export const askUserInput = z.object({ questions: z.array(question).min(1).max(4) })
export type AskUserInput = z.infer<typeof askUserInput>
export type UserQuestion = AskUserInput['questions'][number]

/** The user's reply to one question: picked option labels and/or their own words. */
export interface QuestionAnswer {
  selected: string[]
  text?: string
}

/** Reply to a whole `question.request`: one answer per question, or skipped. */
export type QuestionReply = { answers: QuestionAnswer[]; skipped?: false } | { skipped: true; message?: string }

/** Normalize a client reply against the questions it answers; returns an error string when it doesn't fit. */
export function validateReply(questions: UserQuestion[], reply: unknown): QuestionReply | string {
  if (!reply || typeof reply !== 'object') return 'reply must be an object'
  const r = reply as any
  if (r.skipped === true) return { skipped: true, ...(typeof r.message === 'string' && r.message.trim() ? { message: r.message.trim().slice(0, 2000) } : {}) }
  if (!Array.isArray(r.answers) || r.answers.length !== questions.length) return `expected ${questions.length} answer(s)`
  const answers: QuestionAnswer[] = []
  for (const [i, q] of questions.entries()) {
    const a = r.answers[i]
    if (!a || typeof a !== 'object') return `answer ${i + 1} must be an object`
    const selected: string[] = Array.isArray(a.selected) ? [...new Set<string>(a.selected.filter((s: unknown): s is string => typeof s === 'string'))] : []
    const labels = new Set((q.options ?? []).map((o) => o.label))
    const unknown = selected.find((s: string) => !labels.has(s))
    if (unknown !== undefined) return `answer ${i + 1}: "${unknown}" is not one of the options`
    if (!q.multiSelect && selected.length > 1) return `answer ${i + 1}: pick one option`
    const text = typeof a.text === 'string' && a.text.trim() ? a.text.trim().slice(0, 4000) : undefined
    if (!selected.length && !text) return `answer ${i + 1} is empty`
    answers.push({ selected, ...(text ? { text } : {}) })
  }
  return { answers }
}

/** What the model reads back as the tool result. */
export function formatReply(questions: UserQuestion[], reply: QuestionReply): string {
  if (reply.skipped)
    return reply.message
      ? `The user skipped the question(s) and said: "${reply.message}"`
      : 'The user skipped the question(s) without answering. Use your best judgement, state the assumption you make, and continue.'
  const lines = questions.map((q, i) => {
    const a = reply.answers[i]!
    const parts = [...a.selected, ...(a.text ? [a.selected.length ? `(note) ${a.text}` : a.text] : [])]
    return `${i + 1}. ${q.question}\n   → ${parts.join('; ')}`
  })
  return `The user answered:\n${lines.join('\n')}`
}

/**
 * Ask the user one to four questions and wait for the reply. The session loop runs this tool itself
 * (it emits `question.request` and pauses until `session.answerQuestion()`), so `execute` is never
 * reached from a normal turn.
 */
export const askUserTool = defineTool({
  name: ASK_USER_TOOL,
  kind: 'read',
  description:
    'Ask the user 1-4 short questions and wait for the answers. Use it when a decision is truly ambiguous and a wrong guess would waste work (requirements, scope, trade-offs, naming), or in plan mode to settle open points. Offer 2-6 concrete options when you can (recommended first, its label ending "(Recommended)"); the user can always type their own answer. Do not ask what you can find by reading code or running commands, or for permission to run tools.',
  inputSchema: askUserInput,
  subject: () => ({ tool: ASK_USER_TOOL, kind: 'read', paths: [] }),
  async execute() {
    return { output: 'AskUserQuestion needs an interactive client to answer it.', isError: true }
  },
})
