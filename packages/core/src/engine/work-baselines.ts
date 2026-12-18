import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { z } from 'zod'
import { isSecretFile } from '../permission/engine'
import { redactSecrets } from '../secrets/redact'
import type { LessonWrite, SessionMeta, SessionStore, StoredLesson } from '../session/store'
import { sensitiveColumn } from '../tools/work-read'
import { lessonReceipts, lessonTarget, workText } from './work-library'
import { LONG_TASKS } from './work-limits'

const safe = (n: number) => z.string().min(1).max(n).refine(s => s === s.trim() && !/[\p{Cc}\p{Cf}]/u.test(s) &&
  s === workText(s, n) && s === redactSecrets(s) && !/(?:密码|密钥|秘钥|令牌)\s*[:：=]\s*\S/.test(s))
const column = safe(120).refine(s => !sensitiveColumn(s))
const local = safe(512).refine(s => !/[:\\]/.test(s) && /\.(csv|tsv|xlsx)$/i.test(s) &&
  s.split('/').every(p => p && !p.startsWith('.') && !/[. ]$/.test(p) && !isSecretFile(p) && !sensitiveColumn(p)))
const quantity = z.union([z.number().refine(n => Math.abs(n) <= Number.MAX_SAFE_INTEGER && Number(n.toFixed(12)) === n),
  z.string().regex(/^-?\d{1,45}(?:\.\d{1,12})?$/)])
/** Only the host can supply a sample. The API never accepts numerical rows,
 * file paths or query definitions from the client. */
export const baselineSample = z.strictObject({
  path: local,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  sheet: safe(64).optional(),
  operation: z.enum(['sum', 'count', 'min', 'max', 'mean']),
  value: column.optional(), groupBy: column,
  values: z.array(z.tuple([safe(2048), quantity])).min(1).max(20).refine(rows => JSON.stringify(rows).length <= 3200),
}).refine(r => (r.operation === 'count' || !!r.value) && /\.xlsx$/i.test(r.path) === !!r.sheet &&
  new Set(r.values.map(([name]) => name)).size === r.values.length)
export type BaselineSample = z.infer<typeof baselineSample>

export type WorkBaseline = Omit<BaselineSample, 'values'> & {
  id: string
  revision: string
  sessionId: string
  workId: string
  sampleIndex: number
  sourceTitle: string
  groups: number
  status: 'candidate' | 'active'
  updatedAt: string
}
export type WorkBaselinePage = { enabled: boolean; items: WorkBaseline[] }
const identity = {
  id: z.string().regex(/^base:pin:[\w-]{1,128}:[a-f0-9]{64}:\d{1,2}$/),
  revision: z.string().min(1).max(80),
}
export const workBaselineChange = z.union([
  z.strictObject({ ...identity, action: z.literal('save'), replace: z.strictObject(identity).optional() }),
  z.strictObject({ ...identity, action: z.literal('delete') }),
])
export type WorkBaselineChange = z.infer<typeof workBaselineChange>

const trail = z.object({
  lessonsOff: z.boolean().optional(),
  samples: z.array(z.unknown()).min(1).max(12),
  tasks: z.array(z.object({
    id: z.string(), status: z.enum(['done', 'failed']), workKind: z.string(), superseded: z.boolean().optional(),
    from: z.array(z.string()).optional(), sourceRefs: z.array(z.string()).optional(),
  })).min(2).max(LONG_TASKS),
})
const approved = z.strictObject({ cwd: z.string(), updatedAt: z.iso.datetime() })

type Entry = { item: WorkBaseline; sample: BaselineSample; index: number }
type CanRead = (absolute: string) => boolean

function targetFor(store: SessionStore, sessionId: string, allow: boolean) {
  if (allow && store.writeLessons && store.loadLessons && store.lessonSessions) return lessonTarget(store, sessionId)
}

/** Bind consent to the exact tool message and sample, using the lesson
 * store's message foreign key and transaction. Store only an opaque pointer,
 * project and timestamp. Rewind, privacy and history rules apply on every read. */
function* eligible(store: SessionStore, target: SessionMeta, activeOnly: boolean, canRead?: CanRead): Generator<Entry> {
  const savedIds = new Set(store.lessonSessions!())
  if (activeOnly && !savedIds.size) return
  for (const source of store.list()) {
    if (activeOnly && !savedIds.has(source.id)) continue
    const activePins = new Set<string>()
    let saved: Map<string, StoredLesson> | undefined
    for (const { row, output, index, pin } of lessonReceipts(store, target, source)) {
      if (!saved) {
        saved = new Map()
        if (savedIds.has(source.id)) for (const v of store.loadLessons!(source.id)) {
          if (!v.pin.startsWith('base:')) continue
          saved.set(v.pin, v)
          if (v.state !== '{}') activePins.add(v.pin.slice(0, v.pin.lastIndexOf(':') + 1))
        }
        if (activeOnly && !activePins.size) break
      }
      const prefix = 'base:' + pin + ':'
      if (activeOnly && !activePins.has(prefix)) continue
      const parsed = trail.safeParse(JSON.parse(output)).data
      if (!parsed || parsed.lessonsOff) continue
      const { tasks, samples } = parsed
      const review = tasks.at(-1)!
      if (review.workKind !== 'review' || review.superseded || !review.from?.length ||
          tasks.some(t => !t.superseded && t.status !== 'done')) continue
      for (const [sampleIndex, raw] of samples.entries()) {
        const id = prefix + sampleIndex
        const existing = saved.get(id)
        if (activeOnly && (!existing || existing.state === '{}')) continue
        if (existing && existing.index !== index) continue
        const sample = baselineSample.safeParse(raw).data
        if (!sample || !row.sources.some(s => s.ref === sample.path && s.digest === sample.digest) ||
            !tasks.some(t => !t.superseded && t.sourceRefs?.includes(sample.path) &&
              (t === review || (t.workKind === 'table' && review.from!.includes(t.id)))) ||
            (canRead && !canRead(path.join(target.cwd, sample.path)))) continue
        const { values, ...info } = sample
        const item: WorkBaseline = {
          ...info, id, sampleIndex, sessionId: source.id, workId: row.workId, revision: existing?.revision ?? 'new',
          sourceTitle: workText(redactSecrets(row.title), 120).replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim(),
          groups: values.length, status: 'candidate', updatedAt: row.completedAt ?? source.updatedAt ?? source.createdAt,
        }
        if (existing && existing.state !== '{}') {
          try {
            const state = approved.safeParse(JSON.parse(existing.state)).data
            if (!state || state.cwd !== path.resolve(target.cwd)) continue
            item.status = 'active'
            item.updatedAt = state.updatedAt
          } catch { continue }
        }
        yield { item, sample, index }
      }
    }
  }
}

export function workBaselines(store: SessionStore, sessionId: string, allow: boolean, canRead?: CanRead): WorkBaselinePage {
  const target = targetFor(store, sessionId, allow)
  if (!target) return { enabled: false, items: [] }
  const items = Array.from(eligible(store, target, false, canRead), row => row.item)
  items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
  return { enabled: true, items }
}

function update({ item, index }: Entry, state: string): LessonWrite {
  return {
    id: item.sessionId, entry: { pin: item.id, index, revision: randomUUID(), state },
    expected: item.revision === 'new' ? '' : item.revision,
  }
}

/** One baseline per exact path. Compare both revisions while holding the
 * write lock. A removed pin retains a tombstone to reject stale approvals. */
export function saveWorkBaseline(store: SessionStore, sessionId: string, allow: boolean,
  request: WorkBaselineChange, canRead?: CanRead): boolean {
  const change = workBaselineChange.safeParse(request).data
  if (!allow || !change || !store.writeLessons) return false
  return store.writeLessons(() => {
    const target = targetFor(store, sessionId, allow)
    if (!target) return
    const rows = Array.from(eligible(store, target, false, canRead))
    const row = rows.find(({ item }) => item.id === change.id && item.revision === change.revision)
    if (!row) return
    if (change.action === 'delete') return row.item.status === 'active' ? [update(row, '{}')] : undefined
    if (row.item.status !== 'candidate') return
    const matches = rows.filter(({ item }) => item.path === row.item.path && item.status === 'active')
    if (matches.length !== (change.replace ? 1 : 0) || matches.some(({ item }) =>
      item.id !== change.replace?.id || item.revision !== change.replace.revision)) return
    return [...matches.map(old => update(old, '{}')),
      update(row, JSON.stringify({ cwd: path.resolve(target.cwd), updatedAt: new Date().toISOString() }))]
  })
}

// A path must stand on its own in the user's request. Don't use basename
// matching, URL substrings, attached text or partial names to trigger recall.
function named(text: string, file: string) {
  for (let i = text.indexOf(file); i !== -1; i = text.indexOf(file, i + 1)) {
    const end = i + file.length
    if ((i === 0 || /[\s"'“‘「『《（(【\x60\[,，、;；。！？：]/u.test(text[i - 1]!)) &&
      (end === text.length || /[\s"'”’」』》）)】\x60\],，、;；。！？!：]/u.test(text[end]!) ||
        (text[end] === '.' && (end + 1 === text.length || /\s/.test(text[end + 1]!))))) return true
  }
  return false
}

export function applicableBaselines(store: SessionStore, sessionId: string, allow: boolean, request: string): BaselineSample[] {
  const target = targetFor(store, sessionId, allow)
  if (!target) return []
  const text = request.split(/<attached_file\b/i, 1)[0]!.slice(0, 32000)
    .replace(/(?:[a-z][a-z0-9+.-]{0,30}:)?\/\/[^\s，。！？]+/gi, ' ')
  const found = new Map<string, BaselineSample | null>()
  for (const { sample } of eligible(store, target, true)) {
    if (!named(text, sample.path)) continue
    // If an older, hidden source resurfaces, neither pin wins implicitly.
    found.set(sample.path, found.has(sample.path) ? null : sample)
  }
  return [...found.values()].filter((sample): sample is BaselineSample => !!sample)
    .sort((a, b) => text.indexOf(a.path) - text.indexOf(b.path) || a.path.localeCompare(b.path)).slice(0, 3)
}
