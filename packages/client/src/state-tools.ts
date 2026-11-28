// BL-342-p15: Task / hook / AskUserQuestion tool helpers of the chat state (moved verbatim from state.ts; state.ts re-exports them)
import type { QuestionAnswerBody } from '@ode/server'
import type { SubagentInfo, ToolItem } from './state'

export const TASK_TOOL = 'Task'
/** BL-115c: a Task started with `run_in_background` whose call already returned (the helper runs on its own) */
export const isBackgroundTask = (t: ToolItem) => t.name === TASK_TOOL && t.input?.run_in_background === true && t.status !== 'running' && t.status !== 'awaiting'

/** Split a Task result into the child's report and its stats footer. */
export function parseTaskOutput(output: string): { summary: string; role?: string; status?: SubagentInfo['status']; toolCalls?: number; tokens?: number; durationMs?: number; sessionId?: string } {
  const m = /\n*\[([\w-]+) agent · (done|failed|interrupted) · (\d+) tool calls? · ([\d.]+)k tokens · ([\d.]+)s · session ([^\]\s]+)\]$/.exec(output)
  if (!m) return { summary: output }
  return {
    summary: output.slice(0, m.index),
    role: m[1],
    status: m[2] as SubagentInfo['status'],
    toolCalls: Number(m[3]),
    tokens: Math.round(Number(m[4]) * 1000),
    durationMs: Math.round(Number(m[5]) * 1000),
    sessionId: m[6],
  }
}

export type HookItem = {
  event: string
  command: string
  matcher?: string
  toolName?: string
  outcome: 'ok' | 'blocked' | 'error' | 'timeout'
  exitCode: number | null
  durationMs: number
  message?: string
  effect?: 'blocked_tool' | 'blocked_prompt' | 'continued' | 'stopped' | 'feedback' | 'context'
}

export const hookItem = (e: any): HookItem => ({
  event: e.event,
  command: e.command,
  ...(e.matcher ? { matcher: e.matcher } : {}),
  ...(e.toolName ? { toolName: e.toolName } : {}),
  outcome: e.outcome,
  exitCode: e.exitCode,
  durationMs: e.durationMs,
  ...(e.message ? { message: e.message } : {}),
  ...(e.effect ? { effect: e.effect } : {}),
})

/** One-line description of a hook run for the transcript ("Stop hook: keep working — Run the tests"). */
export function describeHook(h: HookItem): { title: string; tone: 'muted' | 'warn' | 'err' } {
  const ev = h.event
  if (h.outcome === 'timeout') return { title: `${ev} hook timed out`, tone: 'err' }
  if (h.outcome === 'error') return { title: `${ev} hook failed`, tone: 'err' }
  if (h.outcome === 'blocked') {
    const t: Record<string, string> = {
      blocked_tool: `${ev} hook blocked ${h.toolName ?? 'this call'}`,
      blocked_prompt: 'Prompt blocked by a hook',
      continued: 'Stop hook: keep working',
      stopped: `${ev} hook stopped the turn`,
      feedback: `${ev} hook feedback`,
    }
    return { title: t[h.effect ?? ''] ?? `${ev} hook blocked`, tone: 'warn' }
  }
  if (h.effect === 'context') return { title: `${ev} hook added context`, tone: 'muted' }
  return { title: `${ev} hook ran`, tone: 'muted' }
}

export type AskedQuestion = { question: string; header?: string; options?: Array<{ label: string; description?: string }>; multiSelect?: boolean }

export const QUESTION_TOOL = 'AskUserQuestion'

/** Questions from an AskUserQuestion call's input (tolerates partial/garbled input from history). */
export function questionsOf(input: any): AskedQuestion[] {
  const qs = Array.isArray(input?.questions) ? input.questions : []
  return qs.filter((q: any) => q && typeof q.question === 'string')
}

/**
 * Recover the reply from the tool result text the model saw ("The user answered:\n1. Q\n   → A; B").
 * Parts that match an option label become `selected`, the rest is free text.
 */
export function parseQuestionOutput(questions: AskedQuestion[], output: string): QuestionAnswerBody | undefined {
  if (/^The user skipped/.test(output)) {
    const m = /said: "([\s\S]*)"$/.exec(output)
    return { skipped: true, ...(m ? { message: m[1] } : {}) }
  }
  if (!/^The user answered:/.test(output)) return undefined
  const arrows = [...output.matchAll(/^ {3}→ (.*)$/gm)].map((m) => m[1])
  if (arrows.length !== questions.length) return undefined
  return {
    answers: questions.map((q, i) => {
      const labels = new Set((q.options ?? []).map((o) => o.label))
      const parts = arrows[i].split('; ')
      const selected = parts.filter((p) => labels.has(p))
      const rest = parts.filter((p) => !labels.has(p)).map((p) => p.replace(/^\(note\) /, ''))
      return { selected, ...(rest.length ? { text: rest.join('; ') } : {}) }
    }),
  }
}
