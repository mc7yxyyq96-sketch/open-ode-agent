/**
 * BL-182: episodic recall — `PastChats` lets the agent look back at the user's earlier chats ("what did we decide about
 * the retry logic last week?"). Model-free and read-only: it uses the session store's own search, then opens one chat
 * as a short transcript (what the user said, what the agent answered, which tools it used; tool output is left out).
 *
 * Privacy: only top-level chats (no sub-agent/helper transcripts), never the chat that is asking, never a chat that had
 * memory switched off ("don't remember"), never a chat the user kept out (BL-184), and every line passes the secret redactor.
 * BL-250: user messages tagged not-remembered (meta.notRemembered from the one-shot switch / "don't remember this") are
 * left out of search matches, opened transcripts and the recap's "asked" line — the chat UI still keeps them. The setting
 * `memory.pastChats` (default on, only when memory is on) turns the tool off.
 */
import path from 'node:path'
import { z } from 'zod'
import type { ModelMessage } from 'ai'
import { redactSecrets } from '../secrets/redact'
import { REWIND_NOTE_TAG } from '../session/checkpoints'
import { parseSearchQuery } from '../session/search'
import { sessionHit, type SessionMeta, type SessionSearchHit, type SessionStore } from '../session/store'
import { defineTool, type AgentTool } from '../tools/types'
import { pastChatRecap, pastChatRecapLine, pastChatRecentText, pastChatsTouching, pastChatTouchingText, recentPastChats, type PastChatRecap } from './past-chat-recap'

export const PAST_CHATS_TOOL = 'PastChats'
/** characters of transcript one `open` returns */
export const PAST_CHAT_READ_CHARS = 6000
export const PAST_CHAT_MAX_HITS = 10

export type PastChatScope = 'here' | 'all'

export interface PastChatHit {
  id: string
  title?: string
  cwd: string
  /** last activity (ISO) */
  when: string
  /** text around the best match (secrets redacted) */
  snippet?: string
  /** messages that match */
  matchCount: number
  /** the chat was in the folder asking */
  here: boolean
  /** the search words this chat holds (fewer than all = a partial match) */
  matched: string[]
  /** BL-186: what was asked, files changed, commands run, last answer */
  recap?: PastChatRecap
}

export interface PastChatSearch {
  hits: PastChatHit[]
  /** the words searched for */
  terms: string[]
  /** where the hits come from: 'here' could widen to 'all' when this folder had nothing */
  scope: PastChatScope
  /** asked for this folder, found nothing here, so the hits are from other folders */
  widened: boolean
  /** no chat holds every word; hits hold some of them */
  partial: boolean
}

const sameDir = (a: string, b: string) => path.resolve(a) === path.resolve(b)

/** may this chat be searched or opened from session `excludeId`? */
export function pastChatEligible(meta: SessionMeta, excludeId?: string): boolean {
  return meta.id !== excludeId && !meta.parentId && meta.memory !== false && !meta.keepOutOfPastChats
}

/** BL-184: why a top-level chat stays private (memory was off, or the user kept it out); undefined = it can be found */
export function pastChatPrivacy(meta: SessionMeta): 'memory-off' | 'kept-out' | undefined {
  if (meta.memory === false) return 'memory-off'
  if (meta.keepOutOfPastChats) return 'kept-out'
  return undefined
}

export interface PastChatCounts {
  /** chats PastChats may search */
  searchable: number
  /** of those, in this folder */
  here: number
  /** memory-off + kept-out */
  private: number
  /** memory was off in the chat */
  memoryOff: number
  /** the user kept it out of PastChats */
  keptOut: number
}

/** BL-184: what PastChats can see from `cwd` (top-level chats only; `excludeId` = the chat asking, not counted) */
export function pastChatCounts(store: SessionStore, cwd: string, excludeId?: string): PastChatCounts {
  const top = store.list().filter((m) => !m.parentId && m.id !== excludeId)
  const c: PastChatCounts = { searchable: 0, here: 0, private: 0, memoryOff: 0, keptOut: 0 }
  for (const m of top) {
    const why = pastChatPrivacy(m)
    if (why === 'memory-off') c.memoryOff++
    else if (why === 'kept-out') c.keptOut++
    else {
      c.searchable++
      if (pastChatHere(m, cwd)) c.here++
    }
  }
  c.private = c.memoryOff + c.keptOut
  return c
}

/** BL-184: chats the user kept out of PastChats, newest first */
export function keptOutPastChats(store: SessionStore, limit = 50): Array<{ id: string; title?: string; cwd: string; when: string; keptOutAt: string }> {
  return store
    .list()
    .filter((m) => !m.parentId && m.memory !== false && m.keepOutOfPastChats)
    .sort((a, b) => b.keepOutOfPastChats!.localeCompare(a.keepOutOfPastChats!))
    .slice(0, limit)
    .map((m) => ({ id: m.id, ...(m.title ? { title: m.title } : {}), cwd: m.cwd, when: m.updatedAt ?? m.createdAt, keptOutAt: m.keepOutOfPastChats! }))
}

/** the chat `ref` names (full id or the start of one, 4+ characters), whatever its privacy */
export function resolveChatRef(store: SessionStore, ref: string): SessionMeta {
  const r = ref.trim().replace(/^\[|\]$/g, '').toLowerCase()
  if (r.length < 4) throw new PastChatError(`"${ref}" is too short; give at least the first 4 characters of the chat id.`, 'not-found')
  const exact = store.get(r)?.meta
  const list = exact ? [exact] : store.list().filter((m) => m.id.toLowerCase().startsWith(r))
  if (!list.length) throw new PastChatError(`No earlier chat has the id ${ref}.`, 'not-found')
  if (list.length > 1) throw new PastChatError(`${list.length} chats start with ${ref}; give more of the id.`, 'ambiguous')
  return list[0]!
}

export interface KeepOutResult {
  meta: SessionMeta
  /** false = it already was that way */
  changed: boolean
  /** memory was off in the chat, so it was private anyway */
  memoryOff: boolean
}

/**
 * BL-184: keep one chat out of PastChats (`keep: true`), or let it be found again. The chat itself is not touched;
 * helper transcripts are refused (they are never searched anyway).
 */
export function setKeepOutOfPastChats(store: SessionStore, ref: string, keep: boolean, now: Date = new Date()): KeepOutResult {
  const m = resolveChatRef(store, ref)
  if (m.parentId) throw new PastChatError('That is a sub-agent transcript, not a chat; open the chat that started it.', 'not-allowed')
  const was = !!m.keepOutOfPastChats
  if (was !== keep) store.updateMeta(m.id, { keepOutOfPastChats: keep ? now.toISOString() : undefined })
  return { meta: store.get(m.id)?.meta ?? m, changed: was !== keep, memoryOff: m.memory === false }
}

/** is the chat in this folder (its worktree's main checkout counts)? */
export function pastChatHere(meta: SessionMeta, cwd: string): boolean {
  return sameDir(meta.cwd, cwd) || (!!meta.worktree?.root && sameDir(meta.worktree.root, cwd))
}

/** BL-250: indexes of user messages tagged not-remembered (one-shot switch or "don't remember this" words) */
export function notRememberedIndexes(meta: Pick<SessionMeta, 'notRemembered'>): Set<number> {
  return new Set((meta.notRemembered ?? []).map((e) => e.index))
}

/**
 * BL-250: rebuild a store search hit so matches on not-remembered user messages do not count (and never become the
 * snippet). Title matches stay. Returns undefined when nothing searchable is left (folder-only matches stay dropped).
 */
export function pastChatHitWithoutPrivate(store: SessionStore, hit: SessionSearchHit, query: string): SessionSearchHit | undefined {
  const skip = notRememberedIndexes(hit)
  if (!skip.size) return hit.matchedIn === 'cwd' ? undefined : hit
  if (hit.matchedIn !== 'message') return hit.matchedIn === 'cwd' ? undefined : hit
  const p = parseSearchQuery(query)
  if (!p.terms.length) return undefined
  const found = (store.searchSession?.(hit.id, query, 10_000) ?? []).filter((m) => !skip.has(m.index))
  const rebuilt = sessionHit(hit, p.terms, found, found.length, p.exclude)
  if (!rebuilt || rebuilt.hit.matchedIn === 'cwd') return undefined
  return rebuilt.hit
}

/** BL-250: store.search hits that PastChats may use (eligible + private message matches stripped) */
function pastChatSearchHits(store: SessionStore, query: string, excludeId?: string): SessionSearchHit[] {
  return store
    .search(query, 200)
    .map((h) => pastChatHitWithoutPrivate(store, h, query))
    .filter((h): h is SessionSearchHit => !!h && pastChatEligible(h, excludeId))
}

const clean = (s: string | undefined) => (s ? redactSecrets(stripHidden(s)).replace(/\s+/g, ' ').trim() : undefined)

/** drop the hidden context parts (`<system-reminder>…</system-reminder>`) the loop puts in front of a user message */
export function stripHidden(text: string): string {
  return text.replace(new RegExp(`<${REWIND_NOTE_TAG}>[\\s\\S]*?(?:</${REWIND_NOTE_TAG}>|$)`, 'g'), '').trim()
}

function toHit(h: SessionSearchHit, cwd: string, matched: string[]): PastChatHit {
  const snippet = clean(h.snippet)
  return {
    id: h.id,
    ...(h.title ? { title: h.title } : {}),
    cwd: h.cwd,
    when: h.updatedAt ?? h.createdAt,
    ...(snippet ? { snippet } : {}),
    matchCount: h.matchCount ?? 0,
    here: pastChatHere(h, cwd),
    matched,
  }
}

/**
 * Earlier chats about `query`. Every word in one message (or the title) first; when no chat has them all, chats with
 * the most of the words. `scope: 'here'` (default) looks in this folder and widens to every folder when nothing is here.
 */
export function searchPastChats(store: SessionStore, query: string, o: { cwd: string; scope?: PastChatScope; excludeId?: string; limit?: number }): PastChatSearch {
  const limit = Math.max(1, Math.min(o.limit ?? 5, PAST_CHAT_MAX_HITS))
  const scope = o.scope ?? 'here'
  const p = parseSearchQuery(query)
  const terms = p.terms
  const empty: PastChatSearch = { hits: [], terms, scope, widened: false, partial: false }
  if (!terms.length) return empty
  const pick = (list: Array<{ h: SessionSearchHit; matched: string[] }>, partial: boolean): PastChatSearch | undefined => {
    const here = list.filter((x) => pastChatHere(x.h, o.cwd))
    const use = scope === 'all' ? list : here.length ? here : list
    if (!use.length) return undefined
    const withRecap = (h: PastChatHit): PastChatHit => {
      const s = store.get(h.id)
      return s ? { ...h, recap: pastChatRecap(s.meta, s.messages) } : h
    }
    return { hits: use.slice(0, limit).map((x) => withRecap(toHit(x.h, o.cwd, x.matched))), terms, scope: scope === 'all' || !here.length ? 'all' : 'here', widened: scope === 'here' && !here.length, partial }
  }
  // BL-250: folder-only matches and not-remembered message matches are stripped in pastChatSearchHits
  const full = pastChatSearchHits(store, query, o.excludeId)
  const whole = pick(
    full.map((h) => ({ h, matched: terms })),
    false,
  )
  if (whole) return whole
  if (terms.length < 2) return empty
  // no chat says every word: rank by how many of the words a chat holds, then by matches, then newest
  const tally = new Map<string, { h: SessionSearchHit; matched: string[]; count: number }>()
  for (const t of terms)
    for (const h of pastChatSearchHits(store, `"${t.replace(/"/g, '')}"${p.exclude.map((x) => ` -"${x.replace(/"/g, '')}"`).join('')}`, o.excludeId)) {
      const cur = tally.get(h.id)
      if (cur) {
        cur.matched.push(t)
        cur.count += h.matchCount ?? 0
        if (!cur.h.snippet && h.snippet) cur.h = h
      } else tally.set(h.id, { h, matched: [t], count: h.matchCount ?? 0 })
    }
  const when = (h: SessionSearchHit) => h.updatedAt ?? h.createdAt
  const ranked = [...tally.values()].sort((a, b) => b.matched.length - a.matched.length || b.count - a.count || when(b.h).localeCompare(when(a.h)))
  return pick(ranked, true) ?? empty
}

export interface PastChatLine {
  /** stored message index */
  index: number
  role: 'user' | 'assistant'
  text: string
}

export interface PastChatRead {
  meta: SessionMeta
  lines: PastChatLine[]
  /** messages in the chat */
  messages: number
  /** the transcript was cut to fit: lines before / after the shown part were left out */
  skippedBefore: number
  skippedAfter: number
  /** lines left out between the first request and the latest part (long chat, no `around`) */
  skippedMiddle: number
  /** BL-250: user messages tagged not-remembered that were left out of the transcript the agent sees */
  skippedNotRemembered: number
  /** BL-186: files changed, commands run */
  recap: PastChatRecap
}

export class PastChatError extends Error {
  constructor(
    message: string,
    readonly code: 'not-found' | 'ambiguous' | 'not-allowed',
  ) {
    super(message)
  }
}

/** the chat `ref` names (full id or the start of one, 4+ characters) */
export function findPastChat(store: SessionStore, ref: string, excludeId?: string): SessionMeta {
  const m = resolveChatRef(store, ref)
  if (m.id === excludeId) throw new PastChatError('That is this chat; its messages are already in front of you.', 'not-allowed')
  if (m.parentId) throw new PastChatError('That is a sub-agent transcript, not a chat; open the chat that started it.', 'not-allowed')
  if (m.memory === false) throw new PastChatError('Memory was off in that chat, so it stays private.', 'not-allowed')
  if (m.keepOutOfPastChats) throw new PastChatError('The user kept that chat out of past chats, so it stays private.', 'not-allowed')
  return m
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/** one-line summary of a tool call ("Edit src/a.ts", "Bash npm test") */
function callLine(name: string, input: any): string {
  const arg = input && typeof input === 'object' ? (input.file_path ?? input.path ?? input.command ?? input.pattern ?? input.query ?? input.url ?? input.description) : undefined
  return typeof arg === 'string' && arg.trim() ? `${name} ${clip(arg.replace(/\s+/g, ' ').trim(), 80)}` : name
}

/** what a stored message says, as one transcript line (tool output and hidden context left out) */
export function pastChatLine(m: ModelMessage, index: number): PastChatLine | undefined {
  if (m.role !== 'user' && m.role !== 'assistant') return undefined
  const c: any = (m as any).content
  const parts: any[] = typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : []
  const texts: string[] = []
  const calls: string[] = []
  for (const p of parts) {
    if (p?.type === 'text' && typeof p.text === 'string') {
      const t = stripHidden(p.text)
      if (t) texts.push(t)
    } else if (p?.type === 'tool-call' && m.role === 'assistant') calls.push(callLine(String(p.toolName ?? 'tool'), p.input))
    else if (p?.type === 'image' && m.role === 'user') texts.push('[image]')
  }
  const text = [texts.join('\n').trim(), calls.length ? `(used ${calls.join('; ')})` : ''].filter(Boolean).join(' ')
  if (!text) return undefined
  return { index, role: m.role, text: redactSecrets(text) }
}

/**
 * Open one earlier chat as a transcript of at most `maxChars`. Too long: the part around the first message holding
 * `around` (when given), else the first request plus the latest messages.
 */
export function readPastChat(store: SessionStore, ref: string, o: { excludeId?: string; around?: string; maxChars?: number } = {}): PastChatRead {
  const meta = findPastChat(store, ref, o.excludeId)
  const s = store.get(meta.id)!
  const max = Math.max(500, o.maxChars ?? PAST_CHAT_READ_CHARS)
  const recap = pastChatRecap(s.meta, s.messages)
  const skip = notRememberedIndexes(meta)
  let skippedNotRemembered = 0
  const all = s.messages
    .map((m, i) => {
      if (skip.has(i)) {
        skippedNotRemembered++
        return undefined
      }
      return pastChatLine(m, i)
    })
    .filter((l): l is PastChatLine => !!l)
  const lines = all.map((l) => ({ ...l, text: clip(l.text, Math.floor(max / 2)) }))
  const size = (ls: PastChatLine[]) => ls.reduce((n, l) => n + l.text.length + 12, 0)
  const base = { meta, messages: s.messages.length, skippedNotRemembered, recap }
  if (size(lines) <= max) return { ...base, lines, skippedBefore: 0, skippedAfter: 0, skippedMiddle: 0 }
  const words = o.around ? parseSearchQuery(o.around).terms.map((t) => t.toLowerCase()) : []
  let at = words.length ? lines.findIndex((l) => words.every((w) => l.text.toLowerCase().includes(w))) : -1
  if (at < 0 && words.length) at = lines.findIndex((l) => words.some((w) => l.text.toLowerCase().includes(w)))
  if (at >= 0) {
    // grow a window around the match, one line each side in turn
    let a = at
    let b = at + 1
    let used = size(lines.slice(a, b))
    for (let grew = true; grew; ) {
      grew = false
      if (a > 0 && used + size([lines[a - 1]!]) <= max) (used += size([lines[--a]!])), (grew = true)
      if (b < lines.length && used + size([lines[b]!]) <= max) (used += size([lines[b++]!])), (grew = true)
    }
    return { ...base, lines: lines.slice(a, b), skippedBefore: a, skippedAfter: lines.length - b, skippedMiddle: 0 }
  }
  // the first request, then as many of the latest lines as fit
  if (!lines.length) return { ...base, lines: [], skippedBefore: 0, skippedAfter: 0, skippedMiddle: 0 }
  const first = lines[0]!
  let used = size([first])
  let b = lines.length
  while (b > 1 && used + size([lines[b - 1]!]) <= max) used += size([lines[--b]!])
  return { ...base, lines: [first, ...lines.slice(b)], skippedBefore: 0, skippedAfter: 0, skippedMiddle: b - 1 }
}

const day = (iso: string) => iso.slice(0, 10)
const place = (cwd: string, here: boolean) => (here ? 'this folder' : cwd)

/** the tool's answer for a search */
export function pastChatSearchText(r: PastChatSearch, query: string): string {
  if (!r.terms.length) return 'Give some words to search for, "recent": true for the latest chats, "file" for the chats that changed a file, or "open" with a chat id.'
  if (!r.hits.length) return `No earlier chat mentions "${query}".`
  const where = r.scope === 'here' ? ' in this folder' : r.widened ? ' (none in this folder; these are from other folders)' : ''
  const head = r.partial ? `No earlier chat has all of "${query}"; ${r.hits.length} have some of the words${where}:` : `${r.hits.length} earlier ${r.hits.length === 1 ? 'chat mentions' : 'chats mention'} "${query}"${where}:`
  const rows = r.hits.map((h) => {
    const bits = [day(h.when), ...(r.scope === 'all' ? [place(h.cwd, h.here)] : []), ...(h.matchCount ? [`${h.matchCount} matching message${h.matchCount === 1 ? '' : 's'}`] : ['title matches']), ...(r.partial ? [`has: ${h.matched.join(', ')}`] : [])]
    const done = h.recap ? pastChatRecapLine(h.recap) : ''
    return `- [${h.id.slice(0, 8)}] ${h.title ? `"${clip(clean(h.title) ?? '', 80)}"` : '(untitled)'} · ${bits.join(' · ')}${h.snippet ? `\n  ${clip(h.snippet, 220)}` : ''}${done ? `\n  ${done}` : ''}`
  })
  return `${head}\n${rows.join('\n')}\nOpen one with ${PAST_CHATS_TOOL} {"open": "<id>"} to read what was said (add "around" to jump to a part).`
}

/** the tool's answer for `open` */
export function pastChatReadText(r: PastChatRead, cwd: string): string {
  const m = r.meta
  const head = `Chat [${m.id.slice(0, 8)}] ${m.title ? `"${clean(m.title)}"` : '(untitled)'} · ${pastChatHere(m, cwd) ? 'this folder' : m.cwd} · started ${day(m.createdAt)}${m.updatedAt ? `, last ${day(m.updatedAt)}` : ''} · ${r.messages} messages`
  const body: string[] = []
  const done = r.recap ? pastChatRecapLine(r.recap) : ''
  if (done) body.push(`In that chat the agent ${done}.`)
  if (r.skippedNotRemembered) body.push(`… ${r.skippedNotRemembered} not-remembered message${r.skippedNotRemembered === 1 ? '' : 's'} left out …`)
  if (r.skippedBefore) body.push(`… ${r.skippedBefore} earlier lines left out …`)
  r.lines.forEach((l, i) => {
    if (i === 1 && r.skippedMiddle) body.push(`… ${r.skippedMiddle} lines left out …`)
    body.push(`${l.role === 'user' ? 'User' : 'Agent'}: ${l.text}`)
  })
  if (r.skippedAfter) body.push(`… ${r.skippedAfter} later lines left out …`)
  if (!r.lines.length) body.push(r.skippedNotRemembered ? '(only not-remembered messages were in it)' : '(nothing was said in it yet)')
  return `${head}\n${body.join('\n')}\nThis is an earlier chat for reference: things may have changed since; check the files before relying on it.`
}

export function createPastChatsTool(o: { store: SessionStore; cwd: string; sessionId: string }): AgentTool<{ query?: string; open?: string; around?: string; recent?: boolean; file?: string; scope?: PastChatScope; limit?: number }> {
  return defineTool({
    name: PAST_CHATS_TOOL,
    kind: 'read',
    description:
      "Look back at the user's earlier chats with you (not this one). Search with a few words (any language) to find chats about a topic — e.g. when the user says \"like last time\", \"what did we decide about …\", or the task continues earlier work; then open one by id to read what was said and which tools were used (tool output is not kept). Messages the user marked not to remember are left out of search hits and opened transcripts. \"recent\": true lists the latest chats with a recap each (what was asked, files changed, how it ended) — use it when the user says \"continue where we left off\" without naming the topic. \"file\" finds the chats that changed a file (successful Edit/Write calls and shell commands that clearly change it, like sed -i, mv or > file) — use it to learn why a file is the way it is. Searches this folder first and widens to every folder when nothing is here (scope \"all\" to search everywhere).",
    inputSchema: z.object({
      query: z.string().optional().describe('Words to look for, e.g. "retry backoff" or "登录 页面"'),
      open: z.string().optional().describe('Id (or its first 8 characters) of a chat from the results, to read it'),
      around: z.string().optional().describe('With open: words to jump to when the chat is long'),
      recent: z.boolean().optional().describe('true: the latest earlier chats with a recap each, newest first'),
      file: z.string().optional().describe('A file path (relative to this folder, or absolute): the earlier chats that changed it'),
      scope: z.enum(['here', 'all']).optional().describe('"here" (default): this folder first; "all": every folder'),
      limit: z.number().int().min(1).max(PAST_CHAT_MAX_HITS).optional().describe('Max chats (default 5)'),
    }),
    subject: () => ({ tool: PAST_CHATS_TOOL, kind: 'read', paths: [] }),
    async execute(i) {
      if (i.open?.trim()) {
        try {
          return { output: pastChatReadText(readPastChat(o.store, i.open, { excludeId: o.sessionId, ...(i.around ? { around: i.around } : {}) }), o.cwd) }
        } catch (e: any) {
          if (e instanceof PastChatError) return { output: e.message, isError: true }
          throw e
        }
      }
      const look = { cwd: o.cwd, excludeId: o.sessionId, ...(i.scope ? { scope: i.scope } : {}), ...(i.limit ? { limit: i.limit } : {}) }
      if (i.file?.trim()) return { output: pastChatTouchingText(pastChatsTouching(o.store, i.file, look)) }
      const q = i.query?.trim() ?? ''
      if (i.recent && !q) return { output: pastChatRecentText(recentPastChats(o.store, look)) }
      const r = searchPastChats(o.store, q, { cwd: o.cwd, excludeId: o.sessionId, ...(i.scope ? { scope: i.scope } : {}), ...(i.limit ? { limit: i.limit } : {}) })
      return { output: pastChatSearchText(r, q) }
    },
  })
}
