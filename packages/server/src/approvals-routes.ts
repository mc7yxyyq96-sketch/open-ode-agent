// INV-7a: one list of every approval and question waiting on you across chats (the bell's 待处理 group). Answers still
// go through POST /api/sessions/:id/permissions/:requestId (one answer per request; a second one is 409 already_answered).
import path from 'node:path'
import { alwaysOffer, alwaysRuleParts, answerProblem, DENY_REASON_MAX, DRAFT_EDIT_MAX, draftEditText, type AlwaysOffer, type AnswerProblem, type DisplayKind, redactDisplay, redactDisplayDeep, type RespondOptions, type SessionStore } from '@ode/core'
import type { Hono } from 'hono'
import { fullDiffOf, fullDiffPage, fullDiffSummary } from './approval-diff'
import type { LiveSession } from './live-session'
import type { InboxApproval, InboxClosed, InboxItem, InboxQuestion, InboxResponse } from './protocol-approvals'
import type { PermissionAnswerBody } from './protocol-sessions'
import { secretHints } from './secret-hints'

/**
 * INV-7a: the one place approval text is masked before the waiting list sees it — a thin call into core's shared
 * display masking (INV-3a `redactDisplay` / `redactDisplayDeep`: key formats, registered key-vault values, `NAME=value`
 * lines; for a command also inline `TOKEN=…` and `--password …`; a diff keeps its +/-/space prefixes).
 */
export const hideSecrets = (text: string, kind: DisplayKind = 'text'): string => redactDisplay(text, { kind }).text
export const hideSecretsDeep = <T>(value: T): T => redactDisplayDeep(value).value
const COMMAND_TOOLS = new Set(['Bash', 'BashOutsideSandbox', 'PowerShell'])
const DIFF_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
/** how a tool's preview / command is masked: a shell command as 'command', an edit's diff as 'diff', else 'text' */
export const previewKind = (name: string): DisplayKind => (COMMAND_TOOLS.has(name) ? 'command' : DIFF_TOOLS.has(name) ? 'diff' : 'text')

const MAX_PREVIEW = 12_000
/** INV-7f: tools whose preview is a diff the viewer can open whole (Edit / Write; RenameSymbol / MoveFile: one block per file) */
const FULL_DIFF_TOOLS = new Set([...DIFF_TOOLS, 'RenameSymbol', 'MoveFile'])
const MAX_STRING = 2_000
const MAX_KNOWN = 50

export interface ApprovalsRouteDeps {
  live: Map<string, LiveSession>
  store: SessionStore
  clock?: () => number
}

/** the tool input with long strings clipped and file contents left out (the preview carries the diff) */
export function inboxInput(name: string, input: unknown, depth = 0, key = ''): unknown {
  // key-like values (tokens, passwords, keys in a command) are [REDACTED] before anything leaves (core's redactDisplay)
  const kind = key === 'command' && COMMAND_TOOLS.has(name) ? 'command' : 'text'
  if (typeof input === 'string') return hideSecrets(input.length > MAX_STRING ? `${input.slice(0, MAX_STRING - 1)}…` : input, kind)
  if (!input || typeof input !== 'object' || depth > 3) return depth > 3 ? undefined : input
  if (Array.isArray(input)) return input.slice(0, 20).map((x) => inboxInput(name, x, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (depth === 0 && (name === 'Write' || name === 'Edit' || name === 'MultiEdit') && (k === 'content' || k === 'old_string' || k === 'new_string' || k === 'edits')) continue
    out[k] = inboxInput(name, v, depth + 1, k)
  }
  return out
}

/**
 * INV-7c: the "Always allow" the waiting list offers for this request — the same offer the chat's card makes
 * (core `alwaysOffer`: a rule core suggested; never for safety checks, sensitive website actions, outbound drafts or
 * outside the sandbox without a rule).
 */
export function alwaysOfferFor(l: LiveSession, requestId: string): AlwaysOffer | undefined {
  const e = l.buffer.find((x) => x.type === 'permission.request' && x.requestId === requestId)
  return e?.type === 'permission.request' ? alwaysOffer(e) : undefined
}

/**
 * INV-7d: the draft text a person may change before it goes out — core's `draftEditText` (an MCP send / post tool's
 * text field), and only when nothing in it would be masked (else the answer would send `[REDACTED]` back out)
 */
export function draftEditable(e: { name?: string; input?: unknown; draft?: { kind: string; body: string } | null }): string | undefined {
  const text = draftEditText(e as Parameters<typeof draftEditText>[0])
  return text !== undefined && text.length <= DRAFT_EDIT_MAX && hideSecrets(text) === text ? text : undefined
}

/**
 * INV-7c/7d: what is wrong with an answer to this request (the route says 400 with it): core `answerProblem` (a deny
 * reason's length; only an outbound draft's text may change, within a length cap); and never a draft that holds a key
 */
export function answerCheck(l: LiveSession, requestId: string, b: PermissionAnswerBody): AnswerProblem | { error: string; code: 'edit_not_allowed' } | undefined {
  const e = l.buffer.find((x) => x.type === 'permission.request' && x.requestId === requestId)
  const req = e?.type === 'permission.request' ? e : undefined
  const bad = answerProblem(req, b)
  if (bad || b.edit === undefined || (req && draftEditable(req) !== undefined)) return bad
  return { error: 'this draft can’t be changed here (it holds a key or is too long)', code: 'edit_not_allowed' }
}

/** what core's `respond` gets with an answer: where an "always" rule goes, or the edited draft text */
export function answerOptions(b: PermissionAnswerBody): RespondOptions | undefined {
  if (b.decision === 'approve_always' && b.scope) return { scope: b.scope }
  return b.decision === 'approve' && b.edit ? { edit: { body: b.edit.body } } : undefined
}

/** the open approvals of every live chat, oldest first */
export function openApprovals(d: ApprovalsRouteDeps): InboxApproval[] {
  const now = (d.clock ?? Date.now)()
  const out: InboxApproval[] = []
  for (const l of d.live.values()) {
    const open = new Set(l.session?.pendingRequests() ?? [])
    if (!open.size) continue
    const meta = d.store.get(l.id)?.meta
    const asks = l.buffer.filter((e) => e.type === 'permission.request' && open.has(e.requestId))
    for (const e of asks) {
      if (e.type !== 'permission.request') continue
      const asked = l.answered.askedAt(e.requestId) ?? now
      const preview = typeof e.preview === 'string' ? hideSecrets(e.preview, previewKind(e.name)) : undefined
      // INV-7c: the 待批准 page offers the plain card's "Always allow" (this chat); BL-280's outside-the-sandbox kind stays in the chat
      const always = alwaysOfferFor(l, e.requestId)
      const rule = always?.kind === 'rule' ? hideSecrets(always.rule, 'command') : undefined
      const editText = draftEditable(e) // INV-7d: the text the page may change before 批准并发送
      // INV-7f: a diff the card can't show whole opens in the full viewer
      const full = FULL_DIFF_TOOLS.has(e.name) ? fullDiffSummary(fullDiffOf(e.requestId, e.preview), !!preview && preview.length > MAX_PREVIEW) : undefined
      out.push({
        sessionId: l.id,
        requestId: e.requestId,
        title: hideSecrets(meta?.title ?? ''),
        place: path.basename(l.cwd),
        name: e.name,
        input: inboxInput(e.name, e.input),
        reason: hideSecrets(e.reason ?? ''),
        ...(preview !== undefined ? { preview: preview.slice(0, MAX_PREVIEW), ...(preview.length > MAX_PREVIEW ? { clipped: true as const } : {}) } : {}),
        ...(full ? { fullDiff: full } : {}),
        ...(e.draft ? { draft: hideSecretsDeep(e.draft) } : {}),
        ...(e.safety ? { safety: true as const } : {}),
        ...(typeof e.review === 'string' ? { review: hideSecrets(e.review) } : {}), // BL-270b: Auto-review looked and still asks
        ...(e.sensitive ? { sensitive: e.sensitive } : {}),
        ...(e.outsideSandbox !== undefined ? { outsideSandbox: hideSecrets(String(e.outsideSandbox)) } : {}),
        ...(e.agent ? { agent: { role: String(e.agent.role ?? '') } } : {}),
        ...(rule ? { always: { rule, ...alwaysRuleParts(rule) } } : {}),
        ...(editText !== undefined ? { edit: { text: editText, max: DRAFT_EDIT_MAX } } : {}),
        askedAt: new Date(asked).toISOString(),
      })
    }
  }
  return out.sort((a, b) => a.askedAt.localeCompare(b.askedAt))
}

/** INV-7e: the questions (AskUserQuestion) every live chat waits on, oldest first — masked like the approvals */
export function openQuestions(d: ApprovalsRouteDeps): InboxQuestion[] {
  const now = (d.clock ?? Date.now)()
  const out: InboxQuestion[] = []
  for (const l of d.live.values()) {
    const qs = l.session?.pendingQuestions?.() ?? [] // (test fakes may have no questions)
    if (!qs.length) continue
    const meta = d.store.get(l.id)?.meta
    for (const q of qs) {
      const asked = l.answered.askedAt(q.requestId) ?? now
      out.push({
        kind: 'question',
        sessionId: l.id,
        requestId: q.requestId,
        title: hideSecrets(meta?.title ?? ''),
        place: path.basename(l.cwd),
        questions: q.questions.map((x) => ({
          question: hideSecrets(x.question),
          ...(x.header ? { header: hideSecrets(x.header) } : {}),
          ...(x.options?.length ? { options: x.options.map((o) => ({ label: hideSecrets(o.label), ...(o.description ? { description: hideSecrets(o.description) } : {}) })) } : {}),
          ...(x.multiSelect ? { multiSelect: true } : {}),
        })),
        askedAt: new Date(asked).toISOString(),
      })
    }
  }
  return out.sort((a, b) => a.askedAt.localeCompare(b.askedAt))
}


/** INV-7e: approvals and questions in one list, oldest first */
export function openItems(d: ApprovalsRouteDeps): InboxItem[] {
  const all: InboxItem[] = [...openApprovals(d).map((a) => ({ kind: 'approval' as const, ...a })), ...openQuestions(d)]
  return all.sort((a, b) => a.askedAt.localeCompare(b.askedAt))
}

/** INV-7e: what became of questions the client still shows (answered here / there, skipped, gone) */
export function closedQuestions(d: ApprovalsRouteDeps, known: string[], open: Set<string>): InboxClosed[] {
  const out: InboxClosed[] = []
  for (const rid of known) {
    if (open.has(rid)) continue
    for (const l of d.live.values()) {
      const r = l.answered.get(rid, 'question')
      if (!r) continue
      out.push({ requestId: rid, kind: 'question', state: 'answered', ...(r.skipped ? { skipped: true as const } : {}), at: r.at })
      break
    }
  }
  return out
}

/** what became of approvals the client still shows (`known` = request ids) that no longer wait */
export function closedApprovals(d: ApprovalsRouteDeps, known: string[], open: Set<string>): InboxClosed[] {
  const out: InboxClosed[] = []
  for (const rid of known) {
    if (open.has(rid)) continue
    let hit: InboxClosed | undefined
    for (const l of d.live.values()) {
      const r = l.answered.get(rid, 'approval')
      if (!r) continue
      hit = { requestId: rid, state: 'answered', ...(r.decision ? { decision: r.decision } : {}), ...(r.edited ? { edited: true as const } : {}), at: r.at }
      break
    }
    out.push(hit ?? { requestId: rid, state: 'gone' })
  }
  return out
}

const knownIds = (q: string | undefined) =>
  String(q ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[\w-]{1,80}$/.test(s))
    .slice(0, MAX_KNOWN)


export function approvalsRoutes(app: Hono, d: ApprovalsRouteDeps): void {
  app.get('/api/secret-hints', (c) => c.json(secretHints())) // INV-7i: hashes only
  // INV-7e: the 待处理 list (GET /api/waiting) — approvals and questions (`kind`), the closed ones it still shows
  app.get('/api/waiting', (c) => {
    const items = openItems(d)
    const open = new Set(items.map((a) => a.requestId))
    const known = knownIds(c.req.query('known'))
    const q = new Set(closedQuestions(d, known, open).map((x) => x.requestId))
    const closed = [...closedQuestions(d, known, open), ...closedApprovals(d, known.filter((k) => !q.has(k)), open)]
    const res: InboxResponse = { items, closed, now: new Date((d.clock ?? Date.now)()).toISOString(), reasonMax: DENY_REASON_MAX }
    return c.json(res)
  })
  // INV-7f: the whole diff of a waiting approval, a page at a time (masked first; whole rows per page)
  app.get('/api/waiting/:requestId/diff', (c) => {
    const rid = c.req.param('requestId')
    for (const l of d.live.values()) {
      if (!(l.session?.pendingRequests() ?? []).includes(rid)) continue
      const e = l.buffer.find((x) => x.type === 'permission.request' && x.requestId === rid)
      const full = e?.type === 'permission.request' && FULL_DIFF_TOOLS.has(e.name) ? fullDiffOf(rid, e.preview) : undefined
      if (!full) return c.json({ error: 'this approval has no diff' }, 404)
      return c.json(fullDiffPage(rid, full, Number(c.req.query('offset') ?? 0)))
    }
    for (const l of d.live.values()) {
      const done = l.answered.get(rid, 'approval')
      if (done) return c.json(done, 409)
    }
    return c.json({ error: 'no such waiting approval' }, 404)
  })
}

