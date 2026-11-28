/**
 * BL-196: evidence of harm. Lessons are promoted on evidence that they helped; this is the other side. Every chat
 * that had an active rule in its prompt records how it ended (one outcome per chat, the latest turn counts):
 * `ok` = the model finished on its own; bad = it got stuck repeating a tool call (`loop`) or ran out of steps
 * (`max_steps`). Errors (network, provider, key) and turns the user stopped say nothing about the lesson and are
 * not counted.
 *
 * Only chats since the lesson last became active (approve / reactivate / undo / edit) count. When at least
 * EXPERIENCE_HARM_MIN_FAILS of them ended badly and bad ones are at least twice the good ones, the lesson is
 * harmful: with `experience.autoRetire` on (default) it is retired automatically, with a note saying why, and the
 * user can undo that like any retire. The agent sees why a lesson was retired (in its prompt and when it proposes
 * the same lesson again), so it does not keep reintroducing it.
 */
import { experienceFor, loadExperience, saveExperienceData, tombstonesFor, type ExperienceHistoryEntry, type ExperienceItem, type ExperienceOutcome } from './index'

/** bad chats needed before a lesson counts as harmful */
export const EXPERIENCE_HARM_MIN_FAILS = 3
/** bad chats must be at least this many times the good ones */
export const EXPERIENCE_HARM_RATIO = 2
export const EXPERIENCE_OUTCOMES_MAX = 50
/** retired lessons named in one system prompt */
export const EXPERIENCE_RETIRED_PROMPT_LIMIT = 5

export type ExperienceBadEnd = 'loop' | 'max_steps'
/** how a turn's `done` reason counts for the lessons in its prompt (undefined = not counted) */
export function experienceOutcomeOf(reason: string, hadError: boolean): { ok: boolean; reason?: ExperienceBadEnd } | undefined {
  if (reason === 'loop' || reason === 'max_steps') return { ok: false, reason }
  if (reason === 'stop' && !hadError) return { ok: true }
  return undefined
}

const FRESH = new Set(['promoted', 'reactivated', 'rolled-back', 'edited', 'restored', 'imported'])
/** when the lesson last (re)started being judged: the newest approve / reactivate / undo / edit */
export function experienceJudgedSince(i: ExperienceItem): string {
  for (let k = i.history.length - 1; k >= 0; k--) {
    const h = i.history[k]!
    if (FRESH.has(h.action)) return h.at
  }
  return i.promotedAt ?? i.createdAt
}

const outcomesOf = (i: ExperienceItem): ExperienceOutcome[] => (Array.isArray(i.outcomes) ? i.outcomes.filter((o) => o && typeof o.sessionId === 'string' && typeof o.at === 'string' && typeof o.ok === 'boolean') : [])

export interface ExperienceHarm {
  /** chats since it became active that ended badly / well */
  failed: number
  ok: number
  loop: number
  maxSteps: number
  harmful: boolean
}

export function experienceHarm(i: ExperienceItem): ExperienceHarm {
  const since = experienceJudgedSince(i)
  const recent = outcomesOf(i).filter((o) => o.at >= since)
  const bad = recent.filter((o) => !o.ok)
  const ok = recent.length - bad.length
  const failed = bad.length
  return { failed, ok, loop: bad.filter((o) => o.reason === 'loop').length, maxSteps: bad.filter((o) => o.reason === 'max_steps').length, harmful: failed >= EXPERIENCE_HARM_MIN_FAILS && failed >= EXPERIENCE_HARM_RATIO * ok }
}

/** the automatic retire note (English; clients translate from `auto`) */
export function experienceHarmNote(h: Pick<ExperienceHarm, 'failed' | 'ok'>): string {
  const total = h.failed + h.ok
  return `Retired automatically: ${h.failed} of ${total} chats that used it got stuck in a loop or ran out of steps.`
}

export interface ExperienceRetiredByHarm {
  id: string
  kind: ExperienceItem['kind']
  title: string
  failed: number
  ok: number
  reason: string
}

/**
 * A turn ended in `sessionId` with these active lessons in its prompt: note how it went. With `autoRetire`, lessons
 * that are now harmful are retired (rules only; they have no SKILL.md). Returns the ones retired.
 */
export function recordExperienceOutcome(
  home: string,
  run: { sessionId: string; ids: string[]; ok: boolean; reason?: ExperienceBadEnd; autoRetire?: boolean; now?: Date },
): ExperienceRetiredByHarm[] {
  if (!run.ids.length) return []
  const d = loadExperience(home)
  const at = (run.now ?? new Date()).toISOString()
  const out: ExperienceRetiredByHarm[] = []
  let changed = false
  for (const i of d.items) {
    if (!run.ids.includes(i.id) || i.status !== 'active') continue
    const o: ExperienceOutcome = { sessionId: run.sessionId, at, ok: run.ok, ...(run.ok || !run.reason ? {} : { reason: run.reason }) }
    i.outcomes = [...outcomesOf(i).filter((x) => x.sessionId !== run.sessionId), o].slice(-EXPERIENCE_OUTCOMES_MAX)
    changed = true
    if (run.ok || run.autoRetire === false || i.kind !== 'rule') continue
    const h = experienceHarm(i)
    if (!h.harmful) continue
    const reason = experienceHarmNote(h)
    const entry: ExperienceHistoryEntry = { at, action: 'retired', by: 'agent', sessionId: run.sessionId, prev: { title: i.title, text: i.text, status: i.status, ...(i.skillName ? { skillName: i.skillName } : {}) }, reason, auto: { failed: h.failed, ok: h.ok } }
    i.history.push(entry)
    i.status = 'retired'
    i.updatedAt = at
    out.push({ id: i.id, kind: i.kind, title: i.title, failed: h.failed, ok: h.ok, reason })
  }
  if (changed) saveExperienceData(home, d)
  return out
}

export interface ExperienceRetiredWhy {
  at: string
  by: 'agent' | 'user'
  reason?: string
  auto?: { failed: number; ok: number }
  /** BL-198: the lesson was deleted (a tombstone with a reason), not just retired */
  deleted?: true
}

/** why a retired lesson was retired (the newest 'retired' entry); undefined when it isn't retired */
export function experienceRetiredWhy(i: ExperienceItem): ExperienceRetiredWhy | undefined {
  if (i.status !== 'retired') return undefined
  for (let k = i.history.length - 1; k >= 0; k--) {
    const h = i.history[k]!
    if (h.action === 'retired') return { at: h.at, by: h.by, ...(h.reason ? { reason: h.reason } : {}), ...(h.auto ? { auto: h.auto } : {}) }
  }
  return { at: i.updatedAt, by: 'user' }
}

/**
 * retired rules for this folder that have a reason (user's or automatic), newest first, for the prompt.
 * BL-198: deleted rules whose tombstone has a reason are included too (`why.deleted`).
 */
export function retiredRulesFor(home: string, cwd: string, d = loadExperience(home)): Array<ExperienceItem & { why: ExperienceRetiredWhy }> {
  const retired = experienceFor(home, cwd, d)
    .filter((i) => i.kind === 'rule' && i.status === 'retired')
    .map((i) => ({ ...i, why: experienceRetiredWhy(i)! }))
    .filter((i) => i.why.reason)
  const deleted = tombstonesFor(home, cwd, d)
    .filter((t) => t.kind === 'rule' && t.reason && !retired.some((r) => r.id === t.id))
    .map((t) => ({ ...t.item, updatedAt: t.deletedAt, why: { at: t.deletedAt, by: t.reasonBy ?? 'user', reason: t.reason, deleted: true } as ExperienceRetiredWhy }))
  return [...retired, ...deleted].sort((a, b) => b.why.at.localeCompare(a.why.at)).slice(0, EXPERIENCE_RETIRED_PROMPT_LIMIT)
}

/** the prompt lines naming retired lessons and why ('' when none) */
export function retiredExperiencePrompt(items: Array<ExperienceItem & { why: ExperienceRetiredWhy }>): string {
  if (!items.length) return ''
  const lines = [
    items.some((i) => i.why.deleted)
      ? 'Retired or deleted lessons: do NOT follow these, and do not propose them again unless this run clearly shows they are right (deleted ones: never propose again).'
      : 'Retired lessons: do NOT follow these, and do not propose them again unless this run clearly shows they are right.',
  ]
  for (const i of items) {
    const who = i.why.by === 'user' ? `the user ${i.why.deleted ? 'deleted' : 'retired'} it: "${i.why.reason}"` : `${i.why.deleted ? 'deleted; ' : ''}${i.why.reason}`
    lines.push(`- [${i.id}] ${i.title}: ${i.text.replace(/\n+/g, ' ').slice(0, 160)} — ${who}`)
  }
  return lines.join('\n')
}
