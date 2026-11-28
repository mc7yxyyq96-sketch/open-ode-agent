/**
 * BL-186: recaps for earlier chats — what was asked, which files were changed, how many commands ran and how it ended —
 * built from the stored messages without a model call (¥0). Used by `PastChats` to list recent chats ("what did we do
 * here lately?"), to find the chats that changed a file ("who touched src/upload.ts?"), and as a one-line summary on
 * search hits and opened chats. Same privacy as the rest of PastChats: only chats `pastChatEligible` allows, tool
 * output never read except to tell a failed edit from a real one, every text through the secret redactor.
 * BL-250: the "asked" line skips not-remembered user messages (same as PastChats search/open).
 */
import path from 'node:path'
import type { ModelMessage } from 'ai'
import { redactSecrets } from '../secrets/redact'
import type { SessionMeta, SessionStore } from '../session/store'
import { commandChangedFiles } from './command-file-changes'
import { notRememberedIndexes, pastChatEligible, pastChatHere, stripHidden, type PastChatScope } from './past-chats'

/** tools whose successful calls change a file (`file_path` input) */
export const PAST_CHAT_EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
/** newest chats a recent/file look-back reads at most */
export const PAST_CHAT_SCAN_LIMIT = 400
/** changed files a recap lists by name */
export const PAST_CHAT_RECAP_FILES = 8

export interface PastChatRecap {
  /** the first thing the user asked (clipped) */
  asked?: string
  /** the agent's last answer (clipped) */
  outcome?: string
  /** files changed by successful Edit/Write calls, relative to the chat's folder when inside it (first few) */
  changed: string[]
  /** how many different files were changed */
  changedCount: number
  /** BL-188: how many of those were changed only by shell commands (sed -i, mv, > file …), not by Edit/Write */
  byCommand?: number
  /** Bash commands run */
  commands: number
  /** every tool call */
  toolCalls: number
  /** stored messages */
  messages: number
}

export interface PastChatSummary {
  id: string
  title?: string
  cwd: string
  /** last activity (ISO) */
  when: string
  here: boolean
  recap: PastChatRecap
  /** file look-back: how many successful edits of that file the chat made (BL-188: commands included) */
  edits?: number
  /** BL-188: how many of `edits` were shell commands */
  commandEdits?: number
}

export interface PastChatList {
  chats: PastChatSummary[]
  scope: PastChatScope
  /** asked for this folder, nothing here, so the chats are from other folders */
  widened: boolean
  /** chats read to answer (newest first, capped at PAST_CHAT_SCAN_LIMIT) */
  scanned: number
  /** file look-back: the file asked about, as given */
  file?: string
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
const oneLine = (s: string) => redactSecrets(stripHidden(s)).replace(/\s+/g, ' ').trim()

function textOf(m: ModelMessage): string {
  const c: any = (m as any).content
  if (typeof c === 'string') return c
  if (!Array.isArray(c)) return ''
  return c
    .filter((p: any) => p?.type === 'text' && typeof p.text === 'string')
    .map((p: any) => p.text)
    .join('\n')
}

export interface PastChatFileChange {
  /** successful Edit/Write/MultiEdit/NotebookEdit calls on the file */
  edits: number
  /** BL-188: successful shell commands that clearly changed it (see `commandChangedFiles`) */
  commands: number
}

/** BL-188: every file a chat changed — by edit tools or by shell commands that clearly change files — in first-change order */
export function pastChatFileChanges(messages: ModelMessage[], cwd: string): Map<string, PastChatFileChange> {
  const calls: Array<{ id: string; files: string[]; kind: 'edits' | 'commands' }> = []
  const failed = new Set<string>()
  for (const m of messages) {
    const c: any = (m as any).content
    if (!Array.isArray(c)) continue
    for (const p of c) {
      if (m.role === 'assistant' && p?.type === 'tool-call' && PAST_CHAT_EDIT_TOOLS.has(String(p.toolName))) {
        const f = p.input?.file_path ?? p.input?.path ?? p.input?.notebook_path
        if (typeof f === 'string' && f.trim()) calls.push({ id: String(p.toolCallId), files: [path.resolve(cwd, f.trim())], kind: 'edits' })
      } else if (m.role === 'assistant' && p?.type === 'tool-call' && p.toolName === 'Bash' && typeof p.input?.command === 'string') {
        const files = commandChangedFiles(p.input.command, cwd)
        if (files.length) calls.push({ id: String(p.toolCallId), files, kind: 'commands' })
      } else if (m.role === 'tool' && p?.type === 'tool-result') {
        const v = p.output?.value
        if ((typeof v === 'string' && v.startsWith('Error: ')) || p.output?.type === 'error-text' || p.output?.type === 'error-json') failed.add(String(p.toolCallId))
      }
    }
  }
  const out = new Map<string, PastChatFileChange>()
  for (const call of calls) {
    if (failed.has(call.id)) continue
    for (const f of call.files) {
      const e = out.get(f) ?? { edits: 0, commands: 0 }
      e[call.kind]++
      out.set(f, e)
    }
  }
  return out
}

/** absolute paths of the files a chat changed, with how many changes each (in first-change order; BL-188: commands count too) */
export function pastChatChangedFiles(messages: ModelMessage[], cwd: string): Map<string, number> {
  return new Map([...pastChatFileChanges(messages, cwd)].map(([f, e]) => [f, e.edits + e.commands]))
}

/** how a changed file is shown: relative to the chat's folder when inside it */
export function pastChatFileLabel(abs: string, cwd: string): string {
  const rel = path.relative(cwd, abs)
  return redactSecrets(!rel || rel.startsWith('..') || path.isAbsolute(rel) ? abs : rel.split(path.sep).join('/'))
}

/** a short recap of one chat from its messages (no model call) */
export function pastChatRecap(meta: Pick<SessionMeta, 'cwd' | 'notRemembered'>, messages: ModelMessage[]): PastChatRecap {
  let asked: string | undefined
  let outcome: string | undefined
  let commands = 0
  let toolCalls = 0
  // BL-250: the "asked" line skips user messages tagged not-remembered so private one-shots don't leak into recaps
  const skip = notRememberedIndexes(meta)
  messages.forEach((m, i) => {
    if (m.role === 'user' && !asked && !skip.has(i)) {
      const t = oneLine(textOf(m))
      if (t) asked = clip(t, 160)
    } else if (m.role === 'assistant') {
      const t = oneLine(textOf(m))
      if (t) outcome = clip(t, 200)
      const c: any = (m as any).content
      if (Array.isArray(c))
        for (const p of c)
          if (p?.type === 'tool-call') {
            toolCalls++
            if (p.toolName === 'Bash') commands++
          }
    }
  })
  const changes = pastChatFileChanges(messages, meta.cwd)
  const files = [...changes.keys()]
  const byCommand = [...changes.values()].filter((e) => !e.edits).length
  return {
    ...(asked ? { asked } : {}),
    ...(outcome ? { outcome } : {}),
    changed: files.slice(0, PAST_CHAT_RECAP_FILES).map((f) => pastChatFileLabel(f, meta.cwd)),
    changedCount: files.length,
    ...(byCommand ? { byCommand } : {}),
    commands,
    toolCalls,
    messages: messages.length,
  }
}

const whenOf = (m: SessionMeta) => m.updatedAt ?? m.createdAt

/** eligible top-level chats, newest first, capped */
function eligible(store: SessionStore, excludeId?: string): SessionMeta[] {
  return store
    .list()
    .filter((m) => pastChatEligible(m, excludeId))
    .sort((a, b) => whenOf(b).localeCompare(whenOf(a)))
    .slice(0, PAST_CHAT_SCAN_LIMIT)
}

function summary(meta: SessionMeta, messages: ModelMessage[], cwd: string, change?: PastChatFileChange): PastChatSummary {
  const title = meta.title ? oneLine(meta.title) : ''
  const edits = change ? change.edits + change.commands : undefined
  return {
    id: meta.id,
    ...(title ? { title } : {}),
    cwd: meta.cwd,
    when: whenOf(meta),
    here: pastChatHere(meta, cwd),
    recap: pastChatRecap(meta, messages),
    ...(edits !== undefined ? { edits } : {}),
    ...(change?.commands ? { commandEdits: change.commands } : {}),
  }
}

const clampLimit = (n: number | undefined) => Math.max(1, Math.min(n ?? 5, 10))

/** the latest earlier chats with a recap each: this folder first (widens to every folder when none is here) */
export function recentPastChats(store: SessionStore, o: { cwd: string; scope?: PastChatScope; excludeId?: string; limit?: number }): PastChatList {
  const limit = clampLimit(o.limit)
  const scope = o.scope ?? 'here'
  const all = eligible(store, o.excludeId)
  const take = (list: SessionMeta[]) => {
    const chats: PastChatSummary[] = []
    for (const m of list) {
      if (chats.length >= limit) break
      const s = store.get(m.id)
      // a chat with nothing in it yet tells nothing
      if (s && s.messages.length) chats.push(summary(s.meta, s.messages, o.cwd))
    }
    return chats
  }
  if (scope === 'here') {
    const here = all.filter((m) => pastChatHere(m, o.cwd))
    const chats = take(here)
    if (chats.length) return { chats, scope: 'here', widened: false, scanned: here.length }
  }
  const chats = take(all)
  return { chats, scope: 'all', widened: scope === 'here' && chats.length > 0, scanned: all.length }
}

/** does the changed file `abs` (from a chat in `chatCwd`) match the file asked about (`asked` as given, `want` resolved from the asking folder)? */
function sameFile(abs: string, want: string, asked: string, chatCwd: string): boolean {
  if (abs === want) return true
  // a relative name also matches the same path in another checkout of the project (a worktree, an older clone)
  if (path.isAbsolute(asked)) return false
  const rel = path.normalize(asked)
  if (!rel || rel === '.' || rel.startsWith('..')) return false
  return abs === path.resolve(chatCwd, rel)
}

/** earlier chats whose edits changed `file` (relative to `cwd` or absolute), newest first */
export function pastChatsTouching(store: SessionStore, file: string, o: { cwd: string; scope?: PastChatScope; excludeId?: string; limit?: number }): PastChatList {
  const limit = clampLimit(o.limit)
  const scope = o.scope ?? 'here'
  const asked = file.trim()
  const empty: PastChatList = { chats: [], scope, widened: false, scanned: 0, file: asked }
  if (!asked) return empty
  const want = path.resolve(o.cwd, asked)
  const found: Array<{ meta: SessionMeta; messages: ModelMessage[]; change: PastChatFileChange }> = []
  const list = eligible(store, o.excludeId)
  for (const m of list) {
    const s = store.get(m.id)
    if (!s) continue
    const change = { edits: 0, commands: 0 }
    for (const [f, e] of pastChatFileChanges(s.messages, s.meta.cwd))
      if (sameFile(f, want, asked, s.meta.cwd)) (change.edits += e.edits), (change.commands += e.commands)
    if (change.edits + change.commands) found.push({ meta: s.meta, messages: s.messages, change })
  }
  const here = found.filter((x) => pastChatHere(x.meta, o.cwd))
  const use = scope === 'all' || !here.length ? found : here
  return {
    chats: use.slice(0, limit).map((x) => summary(x.meta, x.messages, o.cwd, x.change)),
    scope: scope === 'all' || !here.length ? 'all' : 'here',
    widened: scope === 'here' && !here.length && found.length > 0,
    scanned: list.length,
    file: asked,
  }
}

const day = (iso: string) => iso.slice(0, 10)

/** "changed src/a.ts, src/b.ts (+3 more) · ran 4 commands" — empty when the chat changed nothing and ran nothing */
export function pastChatRecapLine(r: PastChatRecap): string {
  const bits: string[] = []
  if (r.changedCount) bits.push(`changed ${r.changed.join(', ')}${r.changedCount > r.changed.length ? ` (+${r.changedCount - r.changed.length} more)` : ''}`)
  if (r.commands) bits.push(`ran ${r.commands} command${r.commands === 1 ? '' : 's'}`)
  return bits.join(' · ')
}

function summaryRows(chats: PastChatSummary[], scope: PastChatScope): string[] {
  return chats.map((c) => {
    const head = `- [${c.id.slice(0, 8)}] ${c.title ? `"${clip(c.title, 80)}"` : '(untitled)'} · ${day(c.when)}${scope === 'all' ? ` · ${c.here ? 'this folder' : c.cwd}` : ''} · ${c.recap.messages} messages${c.edits ? ` · ${c.edits} edit${c.edits === 1 ? '' : 's'} of the file${c.commandEdits ? ` (${c.commandEdits === c.edits ? (c.edits === 1 ? 'by a command' : 'all by commands') : `${c.commandEdits} by ${c.commandEdits === 1 ? 'a command' : 'commands'}`})` : ''}` : ''}`
    const lines = [head]
    if (c.recap.asked) lines.push(`  asked: ${c.recap.asked}`)
    const done = pastChatRecapLine(c.recap)
    if (done) lines.push(`  ${done}`)
    if (c.recap.outcome) lines.push(`  last answer: ${c.recap.outcome}`)
    return lines.join('\n')
  })
}

const OPEN_HINT = 'Open one with PastChats {"open": "<id>"} to read what was said (add "around" to jump to a part).'

/** the tool's answer for `recent` */
export function pastChatRecentText(r: PastChatList): string {
  if (!r.chats.length) return 'There are no earlier chats to look back at.'
  const where = r.scope === 'here' ? ' in this folder' : r.widened ? ' (none in this folder; these are from other folders)' : ''
  return `The latest ${r.chats.length === 1 ? 'earlier chat' : `${r.chats.length} earlier chats`}${where}, newest first:\n${summaryRows(r.chats, r.scope).join('\n')}\n${OPEN_HINT}`
}

/** the tool's answer for `file` */
export function pastChatTouchingText(r: PastChatList): string {
  const f = r.file ?? ''
  if (!f) return 'Give a file path to find the earlier chats that changed it.'
  if (!r.chats.length) return `No earlier chat changed ${f} (looked at the latest ${r.scanned} chats; successful Edit/Write calls count, and shell commands that clearly change files — sed -i, mv, cp, rm, > file, tee, git checkout -- / restore; other scripts can't be told).`
  const where = r.scope === 'here' ? ' in this folder' : r.widened ? ' (none in this folder; these are from other folders)' : ''
  return `${r.chats.length === 1 ? '1 earlier chat' : `${r.chats.length} earlier chats`} changed ${f}${where}, newest first:\n${summaryRows(r.chats, r.scope).join('\n')}\n${OPEN_HINT} The file may have changed since; read it before relying on an old version.`
}
