import { createHash } from 'node:crypto'
import path from 'node:path'
import { matchesAll, parseSearchQuery } from '../session/search'
import { readWorkspaceBytes } from '../tools/work-read'
import { redactReply } from '../secrets/redact-kinds'
import { redactDisplay } from '../secrets/redact-display'
import type { SessionMeta, SessionStore } from '../session/store'
import { renderPreview, type WorkFilePreview, type WorkPreviewRequest } from './work-preview'
import { parseWorkResult, type WorkHistoryItem } from './work-memory'

export const workText = (s: string, max = 1800) =>
  redactDisplay(redactReply(s), { kind: 'command' }).text.slice(0, max)

const safeId = /^[A-Za-z0-9_-]{1,128}$/
const mainChat = (meta: SessionMeta) => !meta.parentId && !meta.agentRole && !meta.agentDepth
const recipient = (meta: SessionMeta) => mainChat(meta) && meta.memory !== false && !meta.archivedAt
const inProject = (target: SessionMeta, source: SessionMeta) => safeId.test(source.id) &&
  recipient(source) && !source.keepOutOfPastChats && path.isAbsolute(target.cwd) && path.isAbsolute(source.cwd) &&
  path.resolve(target.cwd) === path.resolve(source.cwd)

type Receipt = NonNullable<ReturnType<typeof parseWorkResult>>
const pinned = /^pin:([A-Za-z0-9_-]{1,128}):[a-f0-9]{64}$/
const key = (sessionId: string, output: string) => 'pin:' + sessionId + ':' + createHash('sha256').update(output).digest('hex')
export const validWorkReference = (id: string) => pinned.test(id) || /^(?:[A-Za-z0-9_-]{1,128}:)?[A-Za-z0-9_-]{1,128}$/.test(id)

// Only a matching assistant call and tool result can qualify. Keep a separate
// privacy flag so a private latest result doesn't revive an older legacy id.
function* receipts(store: SessionStore, sessionId: string, target?: SessionMeta) {
  const source = store.get(sessionId)
  if (!source || source.meta.id !== sessionId || (target && !inProject(target, source.meta))) return
  const { messages, meta } = source
  for (let i = messages.length - 1; i > 0; i--) {
    const prev = messages[i - 1]!
    const msg = messages[i]!
    if (msg.role !== 'tool' || prev.role !== 'assistant' || !Array.isArray(prev.content)) continue
    for (const r of msg.content) {
      if (r.type !== 'tool-result' || r.toolName !== 'WorkTeam' || r.output.type !== 'text' ||
        !prev.content.some(c => c.type === 'tool-call' && c.toolName === 'WorkTeam' && c.toolCallId === r.toolCallId)) continue
      const row = parseWorkResult(r.output.value, sessionId, r.toolCallId)
      if (!row || !safeId.test(row.workId)) continue
      let user = i - 2
      while (user >= 0 && messages[user]?.role !== 'user') user--
      const visible = !row.privateWork && row.workId.startsWith('call_') && user >= 0 &&
        !meta.notRemembered?.some(entry => entry.index === user)
      yield { row, visible, output: r.output.value, index: i }
    }
  }
}

/** Shared read boundary for the project library and saved corrections.
 * Never export the raw receipt outside the engine. */
export function* lessonReceipts(store: SessionStore, target: SessionMeta, source: SessionMeta) {
  if (!recipient(target) || !inProject(target, source) || source.experience === false) return
  for (const item of receipts(store, source.id, target)) {
    if (item.visible) yield { ...item, pin: key(source.id, item.output) }
  }
}

export function lessonTarget(store: SessionStore, sessionId: string) {
  const target = store.get(sessionId)?.meta
  if (target && recipient(target) && target.experience !== false && !target.keepOutOfPastChats) return target
}

function latestWork(store: SessionStore, sessionId: string, target?: SessionMeta) {
  const latest = receipts(store, sessionId, target).next().value
  if (latest && (!target || latest.visible)) return latest.row
}

function selected(store: SessionStore, target: SessionMeta, id: string) {
  const sourceId = pinned.exec(id)?.[1]
  if (!sourceId || !recipient(target)) return
  for (const { row, visible, output } of receipts(store, sourceId, target)) {
    if (visible && key(sourceId, output) === id) return row
  }
}

function context(row: Receipt) {
  return {
    title: workText(row.title, 120), summary: workText(row.summary, 2000),
    sources: row.sources.map(s => ({ ref: workText(s.ref, 2048), ...(s.digest && /^[a-f0-9]{64}$/i.test(s.digest) ? { digest: s.digest } : {}) })),
  }
}

/** Pins bind a particular completed receipt, including older results. Recheck
 * access every time. Existing short references still require the latest id. */
export function workMemory(store: SessionStore, sessionId: string, id: string, allowCross = false) {
  const target = store.get(sessionId)?.meta
  if (!target || !mainChat(target) || !validWorkReference(id)) return
  if (pinned.test(id)) {
    const row = allowCross && selected(store, target, id)
    return row ? context(row) : undefined
  }
  const parts = id.split(':')
  const cross = parts.length === 2
  if (cross && (!allowCross || !recipient(target) || parts[0] === sessionId)) return
  const row = cross ? latestWork(store, parts[0]!, target) : latestWork(store, sessionId)
  if (row && row.workId === parts.at(-1)) return context(row)
}

/** Latest completed result per other eligible project chat. No implicit prompt injection. */
export function workHistory(store: SessionStore, sessionId: string, allowCross = false): WorkHistoryItem[] {
  if (!allowCross) return []
  const target = store.get(sessionId)?.meta
  if (!target || !recipient(target)) return []
  const when = (m: SessionMeta) => m.updatedAt ?? m.createdAt
  const chats = store.list().filter(m => target.id !== m.id && inProject(target, m)).sort((a, b) => when(b).localeCompare(when(a)))
  const items: WorkHistoryItem[] = []
  for (const source of chats) {
    const row = latestWork(store, source.id, target)
    if (!row) continue
    items.push({
      id: source.id + ':' + row.workId, updatedAt: when(source),
      title: workText(row.title, 120), summary: workText(row.summary, 160),
    })
    if (items.length === 10) break
  }
  return items
}

export interface WorkLibraryItem extends WorkHistoryItem {
  sessionId: string
  workId: string
  sources: Receipt['sources']
  files: NonNullable<Receipt['files']>
}
export interface WorkLibraryQuery { q?: string; offset?: number; limit?: number }
export interface WorkLibraryPage { items: WorkLibraryItem[]; total: number; enabled: boolean }

/** No second index of sensitive data. Only the selected result is passed to
 * a planner, never the search string or the other items on this page. */
export function workLibrary(store: SessionStore, sessionId: string, allow: boolean, query: WorkLibraryQuery = {}): WorkLibraryPage {
  const target = allow && store.get(sessionId)?.meta
  if (!target || !recipient(target)) return { items: [], total: 0, enabled: false }
  const terms = parseSearchQuery((query.q ?? '').normalize('NFKC'))
  const offset = Math.max(0, query.offset ?? 0)
  const limit = Math.max(1, Math.min(50, query.limit ?? 30))
  const items: WorkLibraryItem[] = []
  for (const source of store.list()) {
    if (!inProject(target, source)) continue
    for (const { row, output, visible } of receipts(store, source.id, target)) {
      if (!visible) continue
      const preview = context(row)
      const files = (row.files ?? []).filter(f => workText(f.path) === f.path)
      const haystack = [preview.title, preview.summary, ...preview.sources.map(s => s.ref), ...files.map(f => f.path)]
      if (!matchesAll(haystack.join('\n').normalize('NFKC'), terms)) continue
      items.push({
        id: key(source.id, output), sessionId: source.id, workId: row.workId, ...preview, files,
        updatedAt: row.completedAt ?? source.updatedAt ?? source.createdAt,
      })
    }
  }
  items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.sessionId.localeCompare(b.sessionId))
  return { items: items.slice(offset, offset + limit), total: items.length, enabled: true }
}

export type WorkFileState = 'same' | 'changed' | 'unavailable'

/** Transcript buttons know their call id and digest, but only pinned ids
 * may address a different chat. Both paths re-check the same visibility. */
function previewPin(store: SessionStore, target: SessionMeta, id: string) {
  if (target.keepOutOfPastChats || !recipient(target)) return
  if (pinned.test(id)) return id
  if (!id.startsWith('call_') || !safeId.test(id)) return
  let pin: string | undefined
  for (const item of receipts(store, target.id, target)) {
    if (item.row.workId !== id) continue
    if (!item.visible || pin) return
    pin = key(target.id, item.output)
  }
  return pin
}

// Keep the original file bytes inside this module. Resolve names against the
// selected receipt before opening, and check identity again after decoding.
async function verifiedFile(store: SessionStore, sessionId: string, id: string, file: string,
  canRead: (absolute: string) => boolean, signal?: AbortSignal, digest?: string) {
  const target = store.get(sessionId)?.meta
  if (!target || !path.isAbsolute(target.cwd)) return
  const cwd = target.cwd
  const pin = digest === undefined ? id : previewPin(store, target, id)
  if (!pin) return
  const receipt = selected(store, target, pin)?.files?.find(f => f.path === file && workText(f.path) === f.path)
  if (!receipt || (digest !== undefined && digest !== receipt.digest)) return
  const absolute = path.join(cwd, receipt.path)
  if (!canRead(absolute)) return
  const { bytes, unchanged } = await readWorkspaceBytes({
    cwd, readFiles: new Set(), readDenied: abs => abs !== absolute || !canRead(abs), signal,
  }, receipt.path, 'Read')
  const current = async () => {
    if (!await unchanged() || signal?.aborted || !canRead(absolute)) return false
    const meta = store.get(sessionId)?.meta
    return !!meta && meta.cwd === cwd && (digest === undefined || previewPin(store, meta, id) === pin) &&
      !!selected(store, meta, pin)
  }
  if (!await current()) return
  if (bytes.length !== receipt.bytes || createHash('sha256').update(bytes).digest('hex') !== receipt.digest) return 'changed'
  return { bytes, current }
}

/** Check on demand without exposing content or the fresh fingerprint. */
export async function checkWorkFile(store: SessionStore, sessionId: string, id: string, file: string,
  canRead: (absolute: string) => boolean, signal?: AbortSignal): Promise<WorkFileState> {
  try {
    const result = await verifiedFile(store, sessionId, id, file, canRead, signal)
    return result === 'changed' ? 'changed' : result ? 'same' : 'unavailable'
  } catch { return 'unavailable' }
}

export async function previewWorkFile(store: SessionStore, sessionId: string, request: WorkPreviewRequest,
  canRead: (absolute: string) => boolean, signal?: AbortSignal): Promise<WorkFilePreview> {
  try {
    const { reference, path, digest } = request
    if (!/^[a-f0-9]{64}$/.test(digest)) return { state: 'unavailable' }
    const source = await verifiedFile(store, sessionId, reference, path, canRead, signal, digest)
    if (!source || source === 'changed') return { state: source ?? 'unavailable' }
    const content = await renderPreview(source.bytes, request, signal).catch(() => undefined)
    if (!await source.current()) return { state: 'unavailable' }
    return content ? { state: 'same', digest, path, content } : { state: 'unsupported' }
  } catch { return { state: 'unavailable' } }
}
