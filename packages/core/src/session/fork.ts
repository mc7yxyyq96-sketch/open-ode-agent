import crypto from 'node:crypto'
import { shellSecrets } from './agent-shell'
import { shellTarget } from './shell-rewind'
import { lessonNoticesUpTo, lessonsRecordedUpTo, notRememberedBefore, type SessionMeta, type SessionStore } from './store'
import { rewindTargets, userText } from './checkpoints'

export interface ForkInput {
  store: SessionStore
  sessionId: string
  /**
   * Stored index of a user message: the fork keeps everything before it and hands the message back as
   * `prompt` (to edit and resend in the new branch). Omit (or pass the message count) to copy it all.
   */
  index?: number
  /** id for the new session (tests); default a random UUID */
  newId?: string
  /** title for the new session; default "<source title> (fork)" */
  title?: string
  /** INV-2e: cut at this stored message instead (mid-turn, before a model reply; `index` = the user message it belongs to) */
  at?: number
  /** INV-2e: false = don't copy checkpoints (the caller copies them with paths moved to the new folder) */
  checkpoints?: boolean
  /** INV-2e: extra `forkedFrom` fields (the step and the new folder) */
  origin?: Pick<NonNullable<SessionMeta['forkedFrom']>, 'step' | 'attempt'>
}

export interface ForkResult {
  meta: SessionMeta
  /** the user message the fork starts before ('' when the whole conversation was copied) */
  prompt: string
  /** messages copied into the new session */
  copied: number
  /** file checkpoints copied (so the fork can still rewind the edits it inherited) */
  checkpoints: number
}

/** Where a session can be forked: before any of the user's messages, or after the last message. */
export function forkTargets(messages: Parameters<typeof rewindTargets>[0]): number[] {
  return [...rewindTargets(messages), messages.length]
}

/**
 * Copy a session into a new, independent one up to (not including) the user message at `index`.
 * The source is not touched. Compactions that cover only copied messages and the checkpoints of
 * copied turns come along; sub-agent transcripts stay with the source (the copied Task results still
 * carry their reports).
 */
export function forkSession(o: ForkInput): ForkResult {
  const src = o.store.get(o.sessionId)
  if (!src) throw new Error(`Unknown session ${o.sessionId}`)
  const total = src.messages.length
  const index = o.index ?? total
  if (!Number.isInteger(index) || index < 0 || index > total) throw new Error(`bad fork index ${o.index}`)
  if (index < total && src.messages[index]!.role !== 'user') throw new Error(`message ${index} is not a user message`)
  const cut = o.at ?? index
  if (!Number.isInteger(cut) || cut < index || cut > total) throw new Error(`bad fork cut ${o.at}`)
  const m = src.meta
  const baseTitle = (m.title ?? 'Untitled').replace(/ \(fork(?: \d+)?\)$/, '')
  const now = new Date().toISOString()
  const meta: SessionMeta = {
    id: o.newId ?? crypto.randomUUID(),
    cwd: m.cwd,
    model: m.model,
    createdAt: now,
    updatedAt: now,
    title: o.title ?? `${baseTitle} (fork)`,
    ...(m.mode ? { mode: m.mode } : {}),
    ...(m.thinking ? { thinking: m.thinking } : {}),
    // BL-184: a copy of a private chat stays private (memory off / kept out of PastChats)
    ...(typeof m.memory === 'boolean' ? { memory: m.memory } : {}),
    // BL-190: the copy keeps this chat's lessons switch too
    ...(typeof m.experience === 'boolean' ? { experience: m.experience } : {}),
    ...(m.keepOutOfPastChats ? { keepOutOfPastChats: m.keepOutOfPastChats } : {}),
    // BL-080b: the copy keeps the plugins picked for this chat (unset = every enabled plugin)
    ...(Array.isArray(m.plugins) ? { plugins: [...m.plugins] } : {}),
    ...(Array.isArray(m.sessionRules) && m.sessionRules.length ? { sessionRules: [...m.sessionRules] } : {}),
    forkedFrom: { id: m.id, index, title: m.title, at: now, ...(index < total ? { prompt: userText(src.messages[index]).slice(0, 200) } : {}), ...o.origin },
  }
  const cpStore = o.store.checkpoints
  const forkedShell = index < total && cpStore ? (shellTarget(cpStore, o.sessionId, index) ?? m.shell) : m.shell
  if (forkedShell && (forkedShell.cwd || Object.keys(forkedShell.env).length)) meta.shell = structuredClone(forkedShell)
  o.store.create(meta)
  if (meta.shell) {
    const srcSecrets = shellSecrets(o.sessionId)
    if (srcSecrets.size) {
      const dstSecrets = shellSecrets(meta.id)
      for (const [k, v] of srcSecrets) if (meta.shell.env[k]?.secret) dstSecrets.set(k, v)
    }
  }
  const messages = structuredClone(src.messages.slice(0, cut))
  if (messages.length) o.store.append(meta.id, ...messages)
  const compactions = (m.compactions ?? []).filter((c) => c.index <= cut)
  if (compactions.length) o.store.updateMeta(meta.id, { compactions: structuredClone(compactions) })
  // BL-238: the copy keeps the lesson chips of the turns it copies
  const lessons = lessonsRecordedUpTo(m.lessonsRecorded, cut)
  if (lessons.length) o.store.updateMeta(meta.id, { lessonsRecorded: structuredClone(lessons) })
  const notices = lessonNoticesUpTo(m.lessonNotices, cut)
  if (notices.length) o.store.updateMeta(meta.id, { lessonNotices: structuredClone(notices) })
  // BL-246: the copied messages keep their "not remembered" tags
  const notRem = notRememberedBefore(m.notRemembered, cut)
  if (notRem.length) o.store.updateMeta(meta.id, { notRemembered: structuredClone(notRem) })
  // the model's own limit (named when it refused the source as too long) is a fact about the model, the copy keeps it
  if (m.modelLimit) o.store.updateMeta(meta.id, { modelLimit: { ...m.modelLimit } })
  // the rewind note belongs to the source's next turn; it only applies if the fork keeps the whole conversation
  if (m.rewindNote && index === total) o.store.updateMeta(meta.id, { rewindNote: m.rewindNote })
  let cps = 0
  if (cpStore && o.checkpoints !== false)
    for (const cp of cpStore.list(o.sessionId).filter((c) => c.index < index && c.index >= 0)) {
      cpStore.save(meta.id, cp)
      cps++
    }
  return { meta: o.store.get(meta.id)!.meta, prompt: index < total && cut === index ? userText(src.messages[index]) : '', copied: messages.length, checkpoints: cps }
}
