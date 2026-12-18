import type { PlanRecord } from '../plan/document'
import type { GoalRecord } from '../goal'
import fs from 'node:fs'
import path from 'node:path'
import type { ModelMessage } from 'ai'
import type { RunMarker } from './run-state'
import type { CompactionRecord } from '../context/compact'
import type { ShellSnapshot } from './agent-shell'
import { MemoryCheckpointStore, type CheckpointStore } from './checkpoints'
import { buildSnippet, matchesAll, parseSearchQuery, type MessageMatch } from './search'
import { wakePatch } from './auto-archive'

/** The UI can see the count, never the saved worker prompts or tool inputs. */
export interface WorkCheckpoint {
  mode?: 'quick' | 'council'
  version: 1
  workId: string
  sessionId: string
  title: string
  stage: 'investigate' | 'followup' | 'review' | 'delivery'
  completed: number
  total: number
  research?: true
  long?: true
  /** An additional host-side crash claim is required. Never a grant for tools or exports. */
  autoResume?: true
  recoveries?: number
}

export interface SessionMeta {
  workCheckpoint?: WorkCheckpoint
  id: string
  cwd: string
  model: string
  createdAt: string
  title?: string
  /** permission mode last used in this session */
  mode?: string
  /** thinking level chosen for this session ('off' | 'low' | 'high' | 'max'); unset = provider default */
  thinking?: string
  /** last activity (set by stores that track it) */
  updatedAt?: string
  messageCount?: number
  /** the context length the model service named when it refused this chat as too long (kept so a reopened chat compacts in time; only for that model) */
  modelLimit?: { model: string; tokens: number }
  /** context compactions, oldest first; the model sees the last summary plus the messages after it */
  compactions?: CompactionRecord[]
  /** set by a code-only rewind: told to the model with the next user message, then cleared */
  rewindNote?: string
  /** the agent shell's folder and variables (secret values never stored, only their hash) */
  shell?: ShellSnapshot
  /** sub-agent sessions: the parent session, its Task call and the role */
  parentId?: string
  parentToolCallId?: string
  agentRole?: string
  /** the sub-agent ran as a background helper */
  agentBackground?: boolean
  /** how many times you woke this sub-agent up with a follow-up message */
  agentFollowUps?: number
  /** sub-agent level (1 = a sub-agent of the main chat, 2 = its sub-agent, …) */
  agentDepth?: number
  /** sub-agent sessions: how the run ended (written when the child finishes) */
  agentRun?: { status: 'done' | 'failed' | 'interrupted'; steps: number; toolCalls: number; inputTokens: number; outputTokens: number; durationMs: number }
  /** Initial team task only. Up to 16 recent workspace-relative read paths, newest first. */
  agentReadPaths?: string[]
  /** sub-agent sessions: estimated cost of the child's model calls (paid providers only) */
  agentCostUSD?: number
  /** forked sessions: the source session and the stored index the copy starts before */
  forkedFrom?: {
    id: string
    index: number
    title?: string
    at: string
    /** start of the user message the fork begins before (unset for a full copy) */
    prompt?: string
    /** forked from just before this edit step (tool call id) */
    step?: string
    /** a new attempt in its own folder: a git worktree on a new branch, or a plain copy */
    attempt?: { kind: 'worktree' | 'copy'; folder: string; from: string; branch?: string }
  }
  /** pinned to the top of the session list (when) */
  pinnedAt?: string
  /** moved out of the main list into "Archived" (when); still searchable */
  archivedAt?: string
  /** archived by 自动归档 (unset = you archived it). New activity brings an auto-archived chat back. */
  archivedBy?: 'auto'
  /** last brought back from Archived (by you or by new activity); the idle clock starts again here */
  restoredAt?: string
  /** you said "don't auto-archive this chat" (when) */
  keepFromAutoArchive?: string
  /** the session runs in an agent task worktree: `cwd` is the worktree folder */
  worktree?: { id: string; branch: string; /** main checkout */ root: string; base: string }
  /** the latest plan presented in plan mode (document under `.ode/plans/`) */
  plan?: PlanRecord
  /** the latest goal run (objective, criteria, rounds, verdict) */
  goal?: GoalRecord
  /** earlier goal runs in this session, oldest first (capped); `goal` is the latest */
  pastGoals?: GoalRecord[]
  /** the installed plugins picked for this session (unset = every enabled plugin) */
  plugins?: string[]
  /** memory on/off for this session (unset = the memory.enabled setting, default on) */
  memory?: boolean
  /** learned lessons (experience) on/off for this chat (unset = the experience.enabled setting; only works while memory is on) */
  experience?: boolean
  /** kept out of PastChats by the user (when); other chats never search or open it. Unset = it may be found. */
  keepOutOfPastChats?: string
  /**
   * lessons a turn recorded (the `experience.recorded` chip), oldest first, capped at LESSONS_RECORDED_MAX.
   * `index` is the stored message count when the turn ended, so a reopened chat shows the chip where the turn ended;
   * rewinds and forks keep only the entries at or before their cut.
   */
  lessonsRecorded?: LessonsRecordedEntry[]
  /**
   * the other lesson rows a chat showed while it worked — lessons retired automatically when the turn ended
   * (`experience.retired`) and lessons changed elsewhere mid-turn (`experience.refreshed`), oldest first, capped at
   * LESSON_NOTICES_MAX. `index` is the stored message count at that moment (same meaning as in lessonsRecorded).
   * also saved memories changed mid-turn (`memory.refreshed`, type 'memory') and memory / lessons switched on or
   * off for the chat mid-turn (`learning.switched`, type 'switched'). Readers skip types they don't know.
   */
  lessonNotices?: LessonNoticeEntry[]
  /**
   * the user's messages that asked not to be remembered — with the composer's "Don't remember this message"
   * switch (`by: 'switch'`) or by saying so in the message (`by: 'words'`, the NO_REMEMBER marker). Nothing from those
   * messages is suggested as a memory; clients tag them. `index` is the stored index of that user message. Oldest first,
   * capped at NOT_REMEMBERED_MAX; rewinds and forks keep only the messages they keep.
   */
  notRemembered?: NotRememberedEntry[]
  /** checkpoint of the turn that is running (cleared when it ends; left behind by a crash) */
  run?: RunMarker
  /** Set when a turn paused at its step cap. Cleared when the next turn starts. Continue resumes the same task. */
  stepPause?: { steps: number; at: string }
  /** the preset this chat switched to (a snapshot of its instructions and tool groups; mode / model / effort live above) */
  preset?: import('../agents/chat-presets').SessionPreset
  /** Session-scoped "Always allow" permission rules approved in this chat (kept across in-memory session rebuilds). */
  sessionRules?: string[]
  /** multi-stage gated workflow orchestration state (stages, 8-state tasks, gates, rework & pause state). */
  workflow?: import('../agents/workflow').WorkflowState
}

/** one user message that asked not to be remembered */
export interface NotRememberedEntry {
  index: number
  by: 'switch' | 'words'
}

/** at most this many "not remembered" tags are kept per chat (the oldest are dropped) */
export const NOT_REMEMBERED_MAX = 200

/** add a message's "not remembered" tag (one per message: a later entry for the same index replaces it; capped) */
export function withNotRemembered(prev: readonly NotRememberedEntry[] | undefined, entry: NotRememberedEntry, max = NOT_REMEMBERED_MAX): NotRememberedEntry[] {
  return [...(prev ?? []).filter((e) => e.index !== entry.index), entry].sort((a, b) => a.index - b.index).slice(-max)
}

/** the tags that still belong to a conversation cut before stored message `index` (that message itself is gone) */
export function notRememberedBefore(list: readonly NotRememberedEntry[] | undefined, index: number): NotRememberedEntry[] {
  return (list ?? []).filter((e) => e.index < index)
}

/** one turn's recorded lessons (same fields as the `experience.recorded` event's items) */
export interface LessonsRecordedEntry {
  index: number
  at: string
  items: Array<{ id: string; kind: 'rule' | 'skill' | 'role' | 'tool-note'; title: string; status: 'candidate' | 'active' | 'retired'; runs: number; ready: boolean; created: boolean }>
}

/** at most this many turns' lesson chips are kept per chat (the oldest are dropped) */
export const LESSONS_RECORDED_MAX = 50

/** append a turn's lesson chip to the saved list (capped, oldest dropped) */
export function withLessonsRecorded(prev: readonly LessonsRecordedEntry[] | undefined, entry: LessonsRecordedEntry, max = LESSONS_RECORDED_MAX): LessonsRecordedEntry[] {
  return [...(prev ?? []), entry].slice(-max)
}

/** the saved lesson chips that still belong to a conversation cut before stored message `index` */
export function lessonsRecordedUpTo(list: readonly LessonsRecordedEntry[] | undefined, index: number): LessonsRecordedEntry[] {
  return (list ?? []).filter((l) => l.index <= index)
}

/** a saved lesson row other than "this chat taught" (same fields as the `experience.retired` / `experience.refreshed` events) */
export type LessonNoticeEntry =
  | { index: number; at: string; type: 'retired'; items: Array<{ id: string; kind: 'rule' | 'skill' | 'role' | 'tool-note'; title: string; failed: number; ok: number; reason: string }> }
  | { index: number; at: string; type: 'refreshed'; items: Array<{ id: string; title: string; change: 'retired' | 'deleted' | 'edited' | 'approved' | 'removed' }> }
  /** saved memories changed while it worked (the `memory.refreshed` event's items) */
  | { index: number; at: string; type: 'memory'; items: Array<{ id: string; text: string; scope: 'user' | 'project'; change: 'added' | 'edited' | 'forgotten' | 'removed' }> }
  /** memory / lessons switched for this chat while it worked (the `learning.switched` event's fields) */
  | { index: number; at: string; type: 'switched'; memory: boolean; experience: boolean; changed: Array<'memory' | 'experience'>; memories: number; lessons: number }

/** longest memory text kept in a saved "memories changed" row (the row is a reminder, not a copy of the memory) */
export const LESSON_NOTICE_TEXT_MAX = 300

/** at most this many lesson rows (retired / changed) are kept per chat (the oldest are dropped) */
export const LESSON_NOTICES_MAX = 50

/**
 * append a lesson row to the saved list (capped, oldest dropped). A "changed while it worked" row at the same
 * point as the previous one (nothing said in between) joins it, as the live rows fold; its items stay in order so each
 * client folds them the way it folds live events.
 */
export function withLessonNotice(prev: readonly LessonNoticeEntry[] | undefined, entry: LessonNoticeEntry, max = LESSON_NOTICES_MAX): LessonNoticeEntry[] {
  const list = [...(prev ?? [])]
  const last = list[list.length - 1]
  if (entry.type === 'refreshed' && last?.type === 'refreshed' && last.index === entry.index) {
    list[list.length - 1] = { ...last, at: entry.at, items: [...last.items, ...entry.items] }
    return list.slice(-max)
  }
  if (entry.type === 'memory') entry = { ...entry, items: entry.items.map((i) => (i.text.length > LESSON_NOTICE_TEXT_MAX ? { ...i, text: i.text.slice(0, LESSON_NOTICE_TEXT_MAX - 1) + '…' } : i)) }
  // back-to-back memory changes / switches at the same point join the previous row, as the live rows fold
  if (entry.type === 'memory' && last?.type === 'memory' && last.index === entry.index) {
    list[list.length - 1] = { ...last, at: entry.at, items: [...last.items, ...entry.items] }
    return list.slice(-max)
  }
  if (entry.type === 'switched' && last?.type === 'switched' && last.index === entry.index) {
    const changed = (['memory', 'experience'] as const).filter((k) => last.changed.includes(k) || entry.changed.includes(k))
    list[list.length - 1] = { ...entry, changed }
    return list.slice(-max)
  }
  return [...list, entry].slice(-max)
}

/** the saved lesson rows that still belong to a conversation cut before stored message `index` */
export function lessonNoticesUpTo(list: readonly LessonNoticeEntry[] | undefined, index: number): LessonNoticeEntry[] {
  return (list ?? []).filter((l) => l.index <= index)
}

export interface SessionSearchHit extends SessionMeta {
  /** text around the best match */
  snippet?: string
  /** [start, end) ranges of the query terms inside `snippet` */
  snippetRanges?: Array<[number, number]>
  /** where the snippet came from */
  matchedIn?: 'title' | 'cwd' | 'message'
  /** the best matching message (jump target) */
  match?: MessageMatch
  /** how many messages in the session match */
  matchCount?: number
}

/** Only the explicitly approved edit is stored. Its source remains the exact
 * WorkTeam tool result at the given message index, not a copied transcript. */
export interface StoredLesson {
  pin: string
  index: number
  revision: string
  state: string
}
export type LessonWrite = { id: string; entry: StoredLesson; expected: string }

export interface SessionStore {
  lessonSessions?(): string[]
  loadLessons?(id: string): StoredLesson[]
  writeLesson?(id: string, entry: StoredLesson, expected: string): boolean
  /** Read, check and replace conflicting notes in the same write transaction. */
  writeLessons?(prepare: () => LessonWrite[] | undefined): boolean
  /** Private execution state. No prompt or fixture data is accepted from the UI. */
  saveWork?(id: string, entry?: { info: WorkCheckpoint; state: string }): void
  loadWork?(id: string): string | undefined
  create(meta: SessionMeta): void
  get(id: string): { meta: SessionMeta; messages: ModelMessage[] } | undefined
  append(id: string, ...messages: ModelMessage[]): void
  list(): SessionMeta[]
  /** merge fields into the session's meta record */
  updateMeta(id: string, patch: Partial<SessionMeta>): void
  /** remove a session and its messages; returns false if it did not exist */
  delete(id: string): boolean
  /**
   * Sessions whose title, folder or a message contains every term of `query` (case-insensitive;
   * "quoted phrases", -exclusions); best matches first, then newest.
   */
  search(query: string, limit?: number): SessionSearchHit[]
  /** every message of one session matching `query`, in order (find-in-session) */
  searchSession?(id: string, query: string, limit?: number): MessageMatch[]
  /** keep only the first `count` messages (rewind) */
  truncate(id: string, count: number): void
  /** file snapshots for checkpoints and rewind (sessions fall back to an in-memory store) */
  readonly checkpoints?: CheckpointStore
}

/** Plain text of a message, for search. */
export function messageText(m: ModelMessage): string {
  const c: any = (m as any).content
  if (typeof c === 'string') return c
  if (!Array.isArray(c)) return ''
  return c
    .map((p: any) => {
      if (p.type === 'text' || p.type === 'reasoning') return p.text ?? ''
      if (p.type === 'tool-call') return `${p.toolName} ${JSON.stringify(p.input ?? {})}`
      if (p.type === 'tool-result') return typeof p.output?.value === 'string' ? p.output.value : JSON.stringify(p.output?.value ?? '')
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

export function snippetAround(text: string, query: string, width = 60): string | undefined {
  const i = text.toLowerCase().indexOf(query.toLowerCase())
  if (i < 0) return undefined
  const start = Math.max(0, i - width)
  const end = Math.min(text.length, i + query.length + width)
  return (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ').trim() + (end < text.length ? '…' : '')
}

export class MemorySessionStore implements SessionStore {
  protected sessions = new Map<string, { meta: SessionMeta; messages: ModelMessage[] }>()
  readonly checkpoints: CheckpointStore = new MemoryCheckpointStore()
  private lessons = new Map<string, Map<string, StoredLesson>>()
  lessonSessions() { return [...this.lessons.keys()] }
  loadLessons(id: string) { return Array.from(this.lessons.get(id)?.values() ?? [], row => ({ ...row })) }
  writeLesson(id: string, entry: StoredLesson, expected: string) {
    return this.writeLessons(() => [{ id, entry, expected }])
  }
  writeLessons(prepare: () => LessonWrite[] | undefined) {
    const changes = prepare()
    if (!changes?.length) return false
    for (const { id, entry, expected } of changes) {
      if ((this.lessons.get(id)?.get(entry.pin)?.revision ?? '') !== expected || this.get(id)?.messages[entry.index]?.role !== 'tool') return false
    }
    for (const { id, entry } of changes) {
      const rows = this.lessons.get(id) ?? new Map<string, StoredLesson>()
      rows.set(entry.pin, { ...entry })
      this.lessons.set(id, rows)
    }
    return true
  }
  private work = new Map<string, string>()
  saveWork(id: string, entry?: { info: WorkCheckpoint; state: string }) {
    this.updateMeta(id, { workCheckpoint: entry?.info })
    if (entry) this.work.set(id, entry.state)
    else this.work.delete(id)
  }
  loadWork(id: string) {
    return this.work.get(id)
  }
  create(meta: SessionMeta) {
    this.sessions.set(meta.id, { meta, messages: [] })
  }
  get(id: string) {
    return this.sessions.get(id)
  }
  append(id: string, ...messages: ModelMessage[]) {
    const s = this.sessions.get(id)
    if (!s) throw new Error(`Unknown session ${id}`)
    s.messages.push(...messages)
    // new activity brings an auto-archived chat back
    const wake = messages.length ? wakePatch(s.meta, new Date().toISOString()) : undefined
    if (wake) this.updateMeta(id, wake)
  }
  list() {
    return [...this.sessions.values()].map((s) => s.meta)
  }
  updateMeta(id: string, patch: Partial<SessionMeta>) {
    const s = this.get(id)
    if (!s) throw new Error(`Unknown session ${id}`)
    Object.assign(s.meta, patch)
  }
  delete(id: string) {
    this.work.delete(id)
    this.lessons.delete(id)
    this.checkpoints.dropFrom(id, Number.MIN_SAFE_INTEGER) // restore points too
    return this.sessions.delete(id)
  }
  truncate(id: string, count: number) {
    const s = this.get(id)
    if (!s) throw new Error(`Unknown session ${id}`)
    if (s.meta.workCheckpoint && count < s.messages.length) this.saveWork(id)
    s.messages.splice(Math.max(0, count))
    const rows = this.lessons.get(id)
    if (rows) {
      for (const [pin, row] of rows) if (row.index >= count) rows.delete(pin)
      if (!rows.size) this.lessons.delete(id)
    }
  }
  search(query: string, limit = 50): SessionSearchHit[] {
    const p = parseSearchQuery(query)
    if (!p.terms.length) return this.list().slice(0, limit)
    const ranked: RankedHit[] = []
    for (const meta of this.list()) {
      const found = this.searchSession(meta.id, query, 10_000)
      const r = sessionHit(meta, p.terms, found, found.length, p.exclude)
      // fewer matching messages rank lower (more hits = more relevant here)
      if (r) ranked.push({ ...r, rank: -found.length })
    }
    return finishHits(ranked, limit)
  }
  searchSession(id: string, query: string, limit = 200): MessageMatch[] {
    const s = this.get(id)
    const p = parseSearchQuery(query)
    if (!s || !p.terms.length) return []
    const out: MessageMatch[] = []
    s.messages.forEach((m, index) => {
      if (out.length >= limit) return
      const text = messageText(m)
      if (!matchesAll(text, p)) return
      const sn = buildSnippet(text, p.terms)
      if (sn) out.push({ index, role: m.role, snippet: sn.text, ranges: sn.ranges })
    })
    return out
  }
}

export interface RankedHit {
  hit: SessionSearchHit
  /** the title contains every term */
  title: boolean
  /** lower is better (bm25 for FTS) */
  rank: number
}

/** A session search hit from its meta and matching messages (title/folder matches count too). */
export function sessionHit(meta: SessionMeta, terms: string[], found: MessageMatch[], count = found.length, exclude: string[] = []): Omit<RankedHit, 'rank'> | undefined {
  const p = { terms, exclude: [] }
  // `-word` also drops sessions whose title says it ("retry -flaky" hides "Fix flaky retry test")
  const lowTitle = (meta.title ?? '').toLowerCase()
  if (exclude.some((x) => x && lowTitle.includes(x.toLowerCase()))) return undefined
  const t = meta.title && matchesAll(meta.title, p) ? buildSnippet(meta.title, terms, 200) : undefined
  if (found.length) {
    const m = found[0]!
    return { hit: { ...meta, snippet: m.snippet, snippetRanges: m.ranges, matchedIn: 'message', match: m, matchCount: count }, title: !!t }
  }
  if (t) return { hit: { ...meta, snippet: t.text, snippetRanges: t.ranges, matchedIn: 'title', matchCount: 0 }, title: true }
  if (matchesAll(meta.cwd, p)) {
    const c = buildSnippet(meta.cwd, terms, 200)!
    return { hit: { ...meta, snippet: c.text, snippetRanges: c.ranges, matchedIn: 'cwd', matchCount: 0 }, title: false }
  }
  return undefined
}

/** title matches first, then by rank, then newest */
export function finishHits(list: RankedHit[], limit: number): SessionSearchHit[] {
  const when = (h: SessionSearchHit) => h.updatedAt ?? h.createdAt
  return list
    .sort((a, b) => Number(b.title) - Number(a.title) || a.rank - b.rank || when(b.hit).localeCompare(when(a.hit)))
    .slice(0, limit)
    .map((r) => r.hit)
}

/**
 * Append-only JSONL store: one file per session, first line is the meta record.
 * Superseded by SqliteSessionStore; kept for tests and for importing old sessions.
 */
export class JsonlSessionStore extends MemorySessionStore {
  constructor(private dir: string) {
    super()
    fs.mkdirSync(dir, { recursive: true })
  }
  private file(id: string) {
    return path.join(this.dir, `${id}.jsonl`)
  }
  override create(meta: SessionMeta) {
    super.create(meta)
    fs.writeFileSync(this.file(meta.id), JSON.stringify({ meta }) + '\n')
  }
  override get(id: string) {
    const mem = super.get(id)
    if (mem) return mem
    if (!fs.existsSync(this.file(id))) return undefined
    const lines = fs.readFileSync(this.file(id), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    const s = { meta: lines[0].meta as SessionMeta, messages: lines.slice(1).map((l) => l.message as ModelMessage) }
    this.sessions.set(id, s)
    return s
  }
  override append(id: string, ...messages: ModelMessage[]) {
    if (!super.get(id)) this.get(id)
    super.append(id, ...messages)
    fs.appendFileSync(this.file(id), messages.map((m) => JSON.stringify({ message: m })).join('\n') + '\n')
  }
  override updateMeta(id: string, patch: Partial<SessionMeta>) {
    super.updateMeta(id, patch)
    const f = this.file(id)
    const lines = fs.readFileSync(f, 'utf8').split('\n')
    lines[0] = JSON.stringify({ meta: super.get(id)!.meta })
    fs.writeFileSync(f + '.tmp', lines.join('\n'))
    fs.renameSync(f + '.tmp', f)
  }
  override truncate(id: string, count: number) {
    if (!super.get(id)) this.get(id)
    super.truncate(id, count)
    const s = super.get(id)!
    const f = this.file(id)
    fs.writeFileSync(f + '.tmp', [JSON.stringify({ meta: s.meta }), ...s.messages.map((m) => JSON.stringify({ message: m }))].join('\n') + '\n')
    fs.renameSync(f + '.tmp', f)
  }
  override delete(id: string) {
    super.delete(id)
    if (!fs.existsSync(this.file(id))) return false
    fs.unlinkSync(this.file(id))
    return true
  }
  override list() {
    return fs
      .readdirSync(this.dir)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8').split('\n')[0]).meta as SessionMeta)
  }
}
