import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { z } from 'zod'
import { redactSecrets } from '../secrets/redact'
import type { LessonWrite, SessionMeta, SessionStore, StoredLesson } from '../session/store'
import { lessonReceipts, lessonTarget, workText } from './work-library'
import { LONG_TASKS } from './work-limits'
import { lessonRanker, overlapLesson } from './work-relevance'

export type WorkLesson = {
  id: string
  revision: string
  sessionId: string
  workId: string
  sourceTitle: string
  title: string
  text: string
  status: 'candidate' | 'active' | 'retired'
  updatedAt: string
  expiresAt?: string
  expiredAt?: string
  conflicted?: true
}
export type WorkLessonPage = { enabled: boolean; items: WorkLesson[]; lifetime?: true }

const clean = (s: string) => s === redactSecrets(s) && s === workText(s) &&
  !/[\p{Cc}\p{Cf}]/u.test(s.replaceAll('\n', '')) && !/(?:密码|密钥|秘钥|令牌)\s*[:：=]\s*\S/.test(s)
const content = {
  title: z.string().trim().min(1).max(80).refine(s => !s.includes('\n') && clean(s)),
  text: z.string().trim().min(1).max(400).refine(clean),
}
const identity = {
  id: z.string().regex(/^pin:[\w-]{1,128}:[a-f0-9]{64}$/),
  revision: z.string().min(1).max(80),
}
export const workLessonChange = z.union([
  z.strictObject({
    ...identity, action: z.literal('save'), ...content,
    // Omitting the duration preserves the old deadline when revising a note.
    days: z.union([z.literal(0), z.literal(7), z.literal(30), z.literal(90)]).optional(),
    replace: z.array(z.strictObject(identity)).min(1).max(50).optional(),
  }),
  z.strictObject({ ...identity, action: z.enum(['retire', 'delete']) }),
])
export type WorkLessonChange = z.infer<typeof workLessonChange>
const approved = z.strictObject({
  ...content, cwd: z.string(), updatedAt: z.iso.datetime(), status: z.enum(['active', 'retired']),
  expiresAt: z.iso.datetime().optional(),
})
const expired = z.strictObject({ expiredAt: z.iso.datetime() })

// An opt-in may only originate from a completed repair checked by the last
// verifier. The original task and verifier remain in the audit transcript.
const trail = z.object({
  lessonsOff: z.boolean().optional(),
  tasks: z.array(z.object({
    id: z.string(), status: z.enum(['done', 'failed']), workKind: z.string(), recoveredFrom: z.string().optional(),
    superseded: z.boolean().optional(), repair: z.boolean().optional(),
    reviewNote: z.string().optional(), from: z.array(z.string()).optional(),
  })).min(4).max(LONG_TASKS),
})

function suggestion(output: string) {
  const parsed = trail.safeParse(JSON.parse(output)).data
  if (!parsed || parsed.lessonsOff) return
  const { tasks } = parsed
  // A column recovery can precede an unrelated verified correction. Only
  // exclude the failed read if its exact replacement actually succeeded.
  const failed = tasks.filter(t => t.status === 'failed')
  if (failed.length) {
    const bad = failed[0]!
    const index = tasks.indexOf(bad)
    if (failed.length !== 1 || bad.workKind !== 'table' || !bad.superseded || bad.repair ||
        !tasks.slice(index + 1, -3).some(t => t.workKind === 'table' && t.status === 'done' && t.recoveredFrom === bad.id)) return
  }
  const review = tasks.at(-3)!
  const fix = tasks.at(-2)!
  const verified = tasks.at(-1)!
  if (review.workKind !== 'review' || !review.superseded || !review.reviewNote ||
      !fix.repair || fix.superseded || !tasks.some(t => t.id === fix.from?.[0] && t.status === 'done' && t.superseded && t.workKind === fix.workKind) ||
      verified.workKind !== 'review' || verified.superseded || !verified.from?.includes(fix.id)) return
  return workText(redactSecrets(review.reviewNote), 400).replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim()
}

function* eligible(store: SessionStore, target: SessionMeta, activeOnly: boolean, pin?: string, writing = false) {
  const savedIds = new Set(store.lessonSessions!())
  if (activeOnly && !savedIds.size) return
  const chats = store.list().filter(m => !activeOnly || savedIds.has(m.id))
  for (const source of chats) {
    if (pin && source.id !== pin.split(':')[1]) continue
    let saved: Map<string, StoredLesson> | undefined
    for (const { row, output, index, pin: id } of lessonReceipts(store, target, source)) {
      if (pin && id !== pin) continue
      saved ??= new Map(savedIds.has(source.id) ? store.loadLessons!(source.id).map(v => [v.pin, v]) : [])
      const existing = saved.get(id)
      if (activeOnly && !existing) continue
      const text = suggestion(output)
      if (!text) continue
      const sourceTitle = workText(redactSecrets(row.title), 120).replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim()
      const item: WorkLesson = {
        id, revision: existing?.revision ?? 'new', sessionId: source.id, workId: row.workId,
        sourceTitle, status: 'candidate', title: sourceTitle.slice(0, 80), text,
        updatedAt: row.completedAt ?? source.updatedAt ?? source.createdAt,
      }
      if (existing && existing.state !== '{}') {
        if (index !== existing.index) continue
        try {
          const state = JSON.parse(existing.state)
          const erased = expired.safeParse(state).data
          if (erased) item.expiredAt = erased.expiredAt
          else {
            const edit = approved.safeParse(state).data
            if (!edit || edit.cwd !== path.resolve(target.cwd)) continue
            if (edit.expiresAt && Date.parse(edit.expiresAt) <= Date.now()) {
              // Never return or re-enable expired edits. At the next permitted
              // read, forget their text, retaining only a date and a new revision.
              if (writing) continue
              const revision = randomUUID()
              const tombstone = JSON.stringify({ expiredAt: edit.expiresAt })
              if (!store.writeLesson!(source.id, { pin: id, index, revision, state: tombstone }, existing.revision)) continue
              item.expiredAt = edit.expiresAt
              item.revision = revision
            } else {
              item.title = edit.title
              item.text = edit.text
              item.status = edit.status
              item.updatedAt = edit.updatedAt
              if (edit.expiresAt) item.expiresAt = edit.expiresAt
            }
          }
        } catch { continue }
      }
      if (!activeOnly || item.status === 'active') yield { item, index }
    }
  }
}

function canUse(store: SessionStore, sessionId: string, allow: boolean) {
  if (allow && store.writeLesson && store.loadLessons && store.lessonSessions) return lessonTarget(store, sessionId)
}

type Note = Pick<WorkLesson, 'title' | 'text'>
type Existing = { item: WorkLesson; index: number }
const topic = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\d]+/gu, '')
const normalized = (s: string) => s.normalize('NFKC').trim().replace(/\s+/g, ' ')
const exclusion = /排除|不要|忽略|不纳入|不计|无需|不含|扣除|剔除|除外|不包|不应|不可|禁止|\b(?:no|not|never|without|exclude\w*|omit\w*|remove\w*)\b/iu
const polarity = /排除|不要|忽略|不纳入|计入|不计入?|无需|含有|不含|扣除|剔除|除外|包含|不包含?|不应|不可|应该|禁止|必须|全部|需要|纳入|加上|\b(?:no|not|never|without|exclude\w*|omit\w*|remove\w*|include\w*|add|the|all|do|should|must)\b/giu

function opposite(a: string, b: string) {
  if (exclusion.test(a) === exclusion.test(b)) return false
  const left = topic(a.replace(polarity, '')), right = topic(b.replace(polarity, ''))
  return Math.min(left.length, right.length) >= 2 && (left.includes(right) || right.includes(left))
}

/** Conservative overlap check, not a claim that either policy is correct.
 * Identical advice from two independent reviews is not a contradiction. */
function conflicts(a: Note, b: Note) {
  if (opposite(a.title, b.title)) return true
  if (normalized(a.text) === normalized(b.text)) return false
  const x = topic(a.title), y = topic(b.title)
  if (x && (x === y || (Math.min(x.length, y.length) >= 4 && (x.includes(y) || y.includes(x))))) return true
  return opposite(a.text, b.text) || overlapLesson(a, b)
}

export function workLessons(store: SessionStore, sessionId: string, allow: boolean): WorkLessonPage {
  const target = canUse(store, sessionId, allow)
  if (!target) return { enabled: false, items: [] }
  const items = Array.from(eligible(store, target, false), entry => entry.item)
  const active = items.filter(item => item.status === 'active')
  for (const item of active) if (active.some(other => item !== other && conflicts(item, other))) item.conflicted = true
  items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
  return { enabled: true, items, lifetime: true }
}

function update({ item, index }: Existing, state: string): LessonWrite {
  return {
    id: item.sessionId, entry: { pin: item.id, index, revision: randomUUID(), state },
    expected: item.revision === 'new' ? '' : item.revision,
  }
}

/** Both the conflict scan and all revision checks run under the write lock.
 * A stale or partial replacement cannot change even one of the notes. */
export function saveWorkLesson(store: SessionStore, sessionId: string, allow: boolean, request: WorkLessonChange,
  overlap?: (existing: WorkLesson[]) => void) {
  const change = workLessonChange.safeParse(request).data
  if (!allow || !change) return false
  const prepare = (): LessonWrite[] | undefined => {
    const target = canUse(store, sessionId, allow)
    if (!target) return
    const matched = eligible(store, target, false, change.id, true).next().value
    if (!matched || matched.item.revision !== change.revision) return
    const { item } = matched
    if (change.action !== 'save' && (item.status === 'candidate' || (change.action === 'retire' && item.status === 'retired'))) return
    if (change.action === 'delete') return [update(matched, '{}')]
    const now = Date.now()
    const metadata = { cwd: path.resolve(target.cwd), updatedAt: new Date(now).toISOString() }
    const retire = (r: Existing) => update(r, JSON.stringify({
      ...metadata, title: r.item.title, text: r.item.text, status: 'retired', expiresAt: r.item.expiresAt,
    }))
    if (change.action !== 'save') return [retire(matched)]
    const similar = Array.from(eligible(store, target, true, undefined, true))
      .filter(({ item: other }) => other.id !== item.id && conflicts(change, other))
    if (similar.length && !change.replace) {
      overlap?.(similar.map(row => row.item))
      return
    }
    const expected = new Map(change.replace?.map(t => [t.id, t.revision]))
    if (similar.length !== (change.replace?.length ?? 0) || similar.some(r => expected.get(r.item.id) !== r.item.revision)) return
    const expiresAt = change.days === undefined ? item.expiresAt
      : change.days === 0 ? undefined : new Date(now + change.days * 86_400_000).toISOString()
    const state = JSON.stringify({ ...metadata, title: change.title, text: change.text, status: 'active', expiresAt })
    return [...similar.map(retire), update(matched, state)]
  }
  if (store.writeLessons) return store.writeLessons(prepare)
  // Older custom stores support single-row edits only.
  const writes = prepare()
  if (writes?.length !== 1) return false
  const changeRow = writes[0]!
  return store.writeLesson!(changeRow.id, changeRow.entry, changeRow.expected)
}

/** Only approved edits are ranked. If previously hidden records resurface or
 * an old database already has conflicting advice, neither side can be used. */
export function applicableLessons(store: SessionStore, sessionId: string, allow: boolean, request: string) {
  const target = canUse(store, sessionId, allow)
  if (!target) return []
  const active = Array.from(eligible(store, target, true), row => row.item)
  if (!active.length) return []
  const rank = lessonRanker(request.split(/<attached_file\b/i, 1)[0]!.slice(0, 32000))
  const ranked = active.map(item => ({ item, score: rank(item.title, item.text) })).filter(r => r.score > 0)
  ranked.sort((a, b) => b.score - a.score || b.item.updatedAt.localeCompare(a.item.updatedAt) || a.item.id.localeCompare(b.item.id))
  const result: Pick<WorkLesson, 'id' | 'title' | 'text'>[] = []
  for (const { item } of ranked) {
    if (active.some(other => item !== other && conflicts(item, other))) continue
    result.push({ id: item.id, title: item.title, text: item.text })
    if (result.length === 3) break
  }
  return result
}
