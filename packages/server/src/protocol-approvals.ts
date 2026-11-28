// INV-7a / INV-7e: GET /api/waiting — every approval and question waiting on you, across chats (the bell's 待处理).
import type { OutboundDraft } from '@ode/core'

/** one open approval, with what the chat's own card shows (title words, why, diff / command, draft) */
export interface InboxApproval {
  sessionId: string
  requestId: string
  /** the chat's title ('' when it has none yet) */
  title: string
  /** the chat's folder name only (never a full path) */
  place: string
  /** the tool that asks, and its input with long strings clipped (Edit / Write contents are in `preview`) */
  name: string
  input: unknown
  /** core's permission reason (English; clients translate the known shapes) */
  reason: string
  /** diff for edits, command for Bash (clipped) */
  preview?: string
  clipped?: true
  /** INV-7f: the card can't show the whole diff — GET /api/waiting/:requestId/diff has it (`tooLong`: too long to page) */
  fullDiff?: { files: number; rows: number; add: number; del: number; tooLong?: true }
  draft?: OutboundDraft
  safety?: true
  sensitive?: { category: string; reason: string; site?: string }
  outsideSandbox?: string
  /** BL-270b: Auto-review looked first and still asks — its one-line reason (zh) */
  review?: string
  agent?: { role: string }
  /**
   * INV-7c: "Always allow" is offered (same rule as the chat's card, core `alwaysOffer`): the rule core would save
   * for this chat, and its parts so it can be said in words (`Bash` + `npm test` → commands starting with …)
   */
  always?: { rule: string; tool: string; spec?: string }
  /** INV-7d: an outbound draft whose text may be changed before 批准并发送 (core `draftEditText`; never one with a key in it) */
  edit?: { text: string; max: number }
  /** ISO, when it was asked (oldest first) */
  askedAt: string
}

/** an approval the client asked about (`?known=`) that no longer waits */
export interface InboxClosed {
  requestId: string
  /** answered: approve / approve_always / deny (and the rule / hook denials); `gone`: the turn stopped or the chat closed */
  state: 'answered' | 'gone'
  decision?: string
  at?: string
  /** INV-7e: a question (AskUserQuestion) that no longer waits; `skipped` = skipped or the run went on without it */
  kind?: 'question'
  skipped?: true
  /** INV-7g: an outbound draft approved after its text was changed (修改后批准) */
  edited?: true
}

/**
 * INV-7e: one question the agent asked (AskUserQuestion: options to pick and / or your own words) — the same
 * question the computer's chat shows, masked; answered through POST /api/sessions/:id/questions/:requestId
 */
export interface InboxQuestion {
  kind: 'question'
  sessionId: string
  requestId: string
  title: string
  place: string
  questions: { question: string; header?: string; options?: { label: string; description?: string }[]; multiSelect?: boolean }[]
  askedAt: string
}

/** INV-7f: one row of a full diff. f = file index; n = line number (old for −, new for + and context); gap t = the unchanged count */
export interface ApprovalDiffRow {
  f: number
  k: 'add' | 'del' | 'ctx' | 'gap'
  n?: number
  t: string
  /** the row's text was longer (cut at DIFF_ROW_CHARS) */
  cut?: true
  /** a gap row that stands for diff rows the preview itself left out (`… n more diff lines`) */
  more?: true
}
export interface ApprovalDiffFile {
  name: string
  add: number
  del: number
  rows: number
  /** index of its first row */
  start: number
}
/** INV-7f: GET /api/waiting/:requestId/diff?offset= — masked (core redactDisplay kind 'diff') before it is paged */
export interface ApprovalDiffResponse {
  requestId: string
  files: ApprovalDiffFile[]
  total: number
  add: number
  del: number
  offset: number
  rows: ApprovalDiffRow[]
  /** row index of every change (a run of + / − rows) */
  changes: number[]
  /** offset of the next page (unset = this was the last) */
  next?: number
  /** too long to page */
  tooLong?: true
  limits?: { rows: number; chars: number }
}

/** INV-7e: GET /api/waiting — everything waiting on you (approvals and questions), oldest first */
export type InboxItem = (InboxApproval & { kind: 'approval' }) | InboxQuestion
export interface InboxResponse {
  items: InboxItem[]
  closed: InboxClosed[]
  /** server time (ISO) */
  now: string
  /** INV-7d: longest reason a "deny" may carry (core DENY_REASON_MAX) */
  reasonMax?: number
}
