// INV-7d: what a person may add or change when they answer an approval — a reason with a "deny" (passed back to the
// model / bot as feedback) and, for an outbound draft from an MCP send / post tool (WeCom, Feishu, Slack…), the text
// that goes out. One rule for the computer and the phone: the server checks answers with `answerProblem`, the engine
// applies an edit with `applyDraftEdit`, the 待批准 page only offers what `draftEditField` allows. Pure (no I/O,
// renderer-safe as `@ode/core/draft-edit`).
import type { OutboundDraft } from './outbound-draft'

/** longest reason a "deny" may carry */
export const DENY_REASON_MAX = 1000
/** longest edited draft text */
export const DRAFT_EDIT_MAX = 4000
/** the input fields a draft's text is read from (same order as `shapeOutboundDraft`) */
const BODY_KEYS = ['body', 'text', 'message', 'content', 'markdown', 'html'] as const

export interface DraftEditInput {
  name?: string
  input?: unknown
  draft?: Pick<OutboundDraft, 'kind' | 'body'> | null
}
export type AnswerProblemCode = 'reason_too_long' | 'edit_not_allowed' | 'edit_empty' | 'edit_too_long'
export interface AnswerProblem {
  error: string
  code: AnswerProblemCode
}

/**
 * the input field a person may rewrite before an outbound draft goes out: only an MCP tool's draft (one plain text
 * field; a shell command's mail / curl / push is not one field, so it is never edited in place), never recipients
 */
export function draftEditField(p: DraftEditInput | undefined): string | undefined {
  if (!p?.draft || p.draft.kind !== 'mcp' || typeof p.draft.body !== 'string' || !String(p.name ?? '').startsWith('mcp__')) return undefined
  const o = p.input
  if (!o || typeof o !== 'object' || Array.isArray(o)) return undefined
  const rec = o as Record<string, unknown>
  return BODY_KEYS.find((k) => typeof rec[k] === 'string' && (rec[k] as string).trim() !== '')
}

/** the text a person would edit (the whole field, not the draft card's clipped body) */
export function draftEditText(p: DraftEditInput | undefined): string | undefined {
  const k = draftEditField(p)
  return k ? String((p!.input as Record<string, unknown>)[k]) : undefined
}

/** an answer's extras checked against the approval it answers (undefined = fine); the server answers 400 with it */
export function answerProblem(p: DraftEditInput | undefined, b: { decision?: unknown; message?: unknown; edit?: unknown }): AnswerProblem | undefined {
  if (b.message !== undefined && (typeof b.message !== 'string' || b.message.length > DENY_REASON_MAX)) return { error: `a reason can be at most ${DENY_REASON_MAX} characters`, code: 'reason_too_long' }
  if (b.edit === undefined) return undefined
  if (b.decision !== 'approve' || !draftEditField(p)) return { error: 'only an outbound draft can be changed before it is approved', code: 'edit_not_allowed' }
  const body = (b.edit as { body?: unknown } | null)?.body
  if (typeof body !== 'string' || !body.trim()) return { error: 'the edited text is empty', code: 'edit_empty' }
  if (body.length > DRAFT_EDIT_MAX) return { error: `the edited text can be at most ${DRAFT_EDIT_MAX} characters`, code: 'edit_too_long' }
  return undefined
}

/** the tool input with the person's text in the draft's field (recipient, channel and the rest unchanged) */
export function applyDraftEdit(p: DraftEditInput, body: unknown): Record<string, unknown> | undefined {
  if (answerProblem(p, { decision: 'approve', edit: { body } })) return undefined
  return { ...(p.input as Record<string, unknown>), [draftEditField(p)!]: body as string }
}

/** what the model / bot is told when the person changed the text before it went out */
export const draftEditedNote = (body: string): string => `The user edited the text before approving it; this is what was sent:\n${body}`
