/**
 * Messages a person queued behind a running turn ("send when this one is done") were kept only in memory: when Hi
 * Agent was quit, updated or crashed before the turn ended, every queued message was gone without a word and had to be
 * typed again. Each chat's queue is now saved to ~/.ode/queues/<session id>.json (written whole, temp file +
 * rename, 600) every time it changes, and read back when the chat is opened after a restart. Restored messages wait
 * in the queue (nothing is sent by itself); the person sends, edits or drops them as before. An empty queue removes
 * the file; deleting the chat removes it too.
 *
 * A message sent to steer the running turn ("tell it now") waits in the core session until the turn's next step. A
 * quit stops the turn, and steers it never got go back to the queue (saved). After a crash, a force quit or the
 * computer losing power that never happened, so they were gone. They are saved with the queue too (the turn's own
 * ones first, the way a stopped turn puts them back) and come back as queued messages.
 */
import fs from 'node:fs'
import path from 'node:path'
import { attachmentDir, writeTextAtomic } from '@ode/core'
import type { AttachedImage, QueueItem } from './protocol-chat'

export function queueFile(home: string, sessionId: string): string | undefined {
  if (!/^[\w-]{1,128}$/.test(sessionId)) return undefined
  return path.join(home, '.ode', 'queues', `${sessionId}.json`)
}

/** save a chat's pending messages: steers the running turn has not got yet (they come back queued) and queued ones */
export function saveQueue(home: string, sessionId: string, items: readonly QueueItem[]): void {
  const file = queueFile(home, sessionId)
  if (!file) return
  const keep = items.map((x) => (x.kind === 'queue' ? x : { ...x, kind: 'queue' as const }))
  try {
    if (!keep.length) return removeQueue(home, sessionId)
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    writeTextAtomic(file, JSON.stringify({ version: 1, items: keep }) + '\n', { mode: 0o600 })
  } catch {
    /* a full disk must not break the chat; the queue still works in memory */
  }
}

export function removeQueue(home: string, sessionId: string): void {
  const file = queueFile(home, sessionId)
  if (file) fs.rmSync(file, { force: true })
}

/** the saved queue of a chat; a missing or damaged file is an empty queue */
export function loadQueue(home: string, sessionId: string): QueueItem[] {
  const file = queueFile(home, sessionId)
  if (!file) return []
  let raw: unknown
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return []
  }
  const list = (raw as { version?: unknown; items?: unknown })?.version === 1 ? (raw as { items?: unknown }).items : undefined
  if (!Array.isArray(list)) return []
  const dir = attachmentDir(home, sessionId) + path.sep
  const out: QueueItem[] = []
  for (const x of list.slice(0, 50)) {
    if (!x || typeof x !== 'object' || typeof x.id !== 'string' || typeof x.text !== 'string' || typeof x.at !== 'string') continue
    // pictures only from this chat's own attachment folder
    const images: AttachedImage[] = Array.isArray(x.images) ? x.images.filter((i: any) => i && typeof i.path === 'string' && typeof i.mediaType === 'string' && path.resolve(i.path).startsWith(dir)) : []
    if (!x.text.trim() && !images.length) continue
    out.push({ id: x.id, text: x.text, kind: 'queue', at: x.at, ...(images.length ? { images } : {}), ...(x.remember === false ? { remember: false as const } : {}) })
  }
  return out
}
