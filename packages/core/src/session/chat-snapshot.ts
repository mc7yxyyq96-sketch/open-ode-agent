/**
 * INV-2c 「时光倒流」 slice 3: chat snapshots. A rewind that cuts the conversation keeps the cut-off messages (and the
 * per-message notes that went with them: compactions, lesson chips / notices, "not remembered" tags) in its restore
 * point, so undo can put the conversation back and redo can cut it again. A snapshot only applies while the chat still
 * has exactly the length it left (`expect`): a message sent after the rewind means it is refused (never interleaved).
 */
import type { ModelMessage } from 'ai'
import type { SessionMeta, SessionStore } from './store'

/** the per-message notes that follow the conversation when it is cut or restored */
export type ChatMeta = Pick<SessionMeta, 'compactions' | 'lessonsRecorded' | 'lessonNotices' | 'notRemembered'>

export interface ChatSnapshot {
  /** applying it: keep messages [0, at), then append `messages` */
  at: number
  /** the message count the chat must have for it to apply */
  expect: number
  messages: ModelMessage[]
  meta: ChatMeta
}

/** cut-off conversations bigger than this (pictures…) are not kept: the files part of the rewind still undoes */
export const CHAT_SNAPSHOT_MAX_BYTES = 4 * 1024 * 1024

const chatMeta = (m: SessionMeta): ChatMeta => structuredClone({ compactions: m.compactions, lessonsRecorded: m.lessonsRecorded, lessonNotices: m.lessonNotices, notRemembered: m.notRemembered })
const fits = (s: ChatSnapshot) => JSON.stringify(s).length <= CHAT_SNAPSHOT_MAX_BYTES

/** Cut the conversation to its first `at` messages (and the notes of what was cut); returns how to put it back (undefined = too big to keep). */
export function cutChat(store: SessionStore, sessionId: string, at: number): ChatSnapshot | undefined {
  const s = store.get(sessionId)!
  const snap: ChatSnapshot = { at, expect: at, messages: structuredClone(s.messages.slice(at)), meta: chatMeta(s.meta) }
  store.truncate(sessionId, at)
  const m = s.meta
  store.updateMeta(sessionId, {
    compactions: (m.compactions ?? []).filter((c) => c.index <= at),
    // BL-238 / BL-242: lesson chips and notices from turns after the cut go with them
    ...(m.lessonsRecorded ? { lessonsRecorded: m.lessonsRecorded.filter((l) => l.index <= at) } : {}),
    ...(m.lessonNotices ? { lessonNotices: m.lessonNotices.filter((l) => l.index <= at) } : {}),
    // BL-246: and the "not remembered" tags of the cut messages
    ...(m.notRemembered ? { notRemembered: m.notRemembered.filter((e) => e.index < at) } : {}),
  })
  return fits(snap) ? snap : undefined
}

/** Put a snapshot back; returns its inverse (to redo / undo again), or 'changed' when the chat moved on since. */
export function applyChat(store: SessionStore, sessionId: string, snap: ChatSnapshot): ChatSnapshot | 'changed' {
  const s = store.get(sessionId)!
  if (s.messages.length !== snap.expect || snap.at > s.messages.length) return 'changed'
  const inverse: ChatSnapshot = { at: snap.at, expect: snap.at + snap.messages.length, messages: structuredClone(s.messages.slice(snap.at)), meta: chatMeta(s.meta) }
  store.truncate(sessionId, snap.at)
  if (snap.messages.length) store.append(sessionId, ...structuredClone(snap.messages))
  store.updateMeta(sessionId, structuredClone(snap.meta))
  return inverse
}
