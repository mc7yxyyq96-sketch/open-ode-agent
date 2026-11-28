/**
 * BL-352b: the user's profile — one editable document of facts about the user (`~/.ode/profile.md`), plus the
 * review of facts the agent saved on its own (the `Remember` tool).
 *
 * - The profile is the user's own words: name, family, work, places, how they like answers. It is plain text (Markdown
 *   is fine), at most `PROFILE_MAX_CHARS`, never a secret (same check as memories). It goes into every chat's
 *   prompt while memory is on, in its own `<profile>` block, as the most trusted source about the user.
 * - Facts an agent saved (`source: 'agent'`) are "learned". Until the user looks at one (`reviewedAt` unset) it counts
 *   as waiting for review. Review = keep (mark reviewed), edit, forget, or move it into the profile document (the
 *   fact is appended as a "- " line and the separate memory is forgotten).
 * Clean-room: written for this product.
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { openText, sealText } from '../enterprise/at-rest'
import { forgetMemories, loadMemoryFile, memorySecretReason, saveMemoryFile, MemoryError, type MemoryItem } from './index'

export const PROFILE_MAX_CHARS = 4000
export const profileFile = (home: string) => path.join(home, '.ode', 'profile.md')

export interface ProfileDoc {
  text: string
  /** last saved (file time), unset when there is no profile yet */
  updatedAt?: string
}

/** The profile document; '' when there is none (or it can't be read). */
export function readProfile(home: string): ProfileDoc {
  try {
    const file = profileFile(home)
    const raw = fs.readFileSync(file, 'utf8')
    const text = raw.startsWith('enc1:') ? `${openText(raw.trim())}\n` : raw
    return { text, updatedAt: fs.statSync(file).mtime.toISOString() }
  } catch {
    return { text: '' }
  }
}

const tidy = (t: string) => t.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim()

/** Check profile text: the tidied text, or a MemoryError (too long / looks like a secret). */
export function validateProfileText(text: unknown): string {
  if (typeof text !== 'string') throw new MemoryError('The profile must be text.', 'empty')
  const t = tidy(text)
  if (t.length > PROFILE_MAX_CHARS) throw new MemoryError(`The profile can be at most ${PROFILE_MAX_CHARS} characters (this one has ${t.length}).`, 'too-long')
  const secret = memorySecretReason(t)
  if (secret) throw new MemoryError(`Not saved: ${secret}. The profile never stores secrets.`, 'secret')
  return t
}

/** Save the profile (atomic, 0600). Empty text removes the file. */
export function saveProfile(home: string, text: string): ProfileDoc {
  const t = validateProfileText(text)
  const file = profileFile(home)
  if (!t) {
    fs.rmSync(file, { force: true })
    return { text: '' }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`
  fs.writeFileSync(tmp, sealText(t) + '\n', { mode: 0o600 })
  fs.renameSync(tmp, file)
  return readProfile(home)
}

/** The `<profile>` block for the system prompt ('' without a profile). */
export function profilePrompt(text: string): string {
  const t = tidy(text)
  if (!t) return ''
  return `<profile>\nThe user's own profile, written and edited by them. It is the most reliable source about the user; when a memory says otherwise, follow the profile.\n${t}\n</profile>`
}

/** A fact an agent saved (for the review list). */
export interface LearnedFact {
  memory: MemoryItem
  /** true until the user kept, edited or moved it */
  pending: boolean
}

/** Facts the agent saved on its own (`source: 'agent'`), newest first. */
export function learnedFacts(memories: MemoryItem[], o: { pendingOnly?: boolean } = {}): LearnedFact[] {
  const out: LearnedFact[] = []
  for (const m of memories) {
    if (m.source !== 'agent') continue
    const pending = !m.reviewedAt
    if (o.pendingOnly && !pending) continue
    out.push({ memory: m, pending })
  }
  return out.sort((a, b) => (b.memory.updatedAt ?? b.memory.createdAt).localeCompare(a.memory.updatedAt ?? a.memory.createdAt))
}

/** Mark a learned fact as looked at (keep it as it is). */
export function markMemoryReviewed(home: string, id: string, now = new Date()): MemoryItem {
  const data = loadMemoryFile(home)
  const i = data.memories.findIndex((m) => m.id === id)
  if (i < 0) throw new MemoryError('No such memory.', 'not-found')
  const cur = { ...data.memories[i]!, reviewedAt: now.toISOString() }
  data.memories[i] = cur
  saveMemoryFile(home, data)
  return cur
}

/**
 * Move a memory into the profile document: its text is appended as a "- " line (unless the profile already says it)
 * and the separate memory is forgotten. Returns the forgotten memory (for Undo) and the new profile.
 */
export function moveMemoryToProfile(home: string, id: string): { forgotten: MemoryItem; profile: ProfileDoc; alreadyThere: boolean } {
  const m = loadMemoryFile(home).memories.find((x) => x.id === id)
  if (!m) throw new MemoryError('No such memory.', 'not-found')
  const cur = tidy(readProfile(home).text)
  const line = m.text.replace(/\s*\n+\s*/g, ' ').trim()
  const alreadyThere = cur.toLowerCase().includes(line.toLowerCase())
  const profile = alreadyThere ? readProfile(home) : saveProfile(home, cur ? `${cur}\n- ${line}` : `- ${line}`)
  const [forgotten] = forgetMemories(home, [id])
  return { forgotten: forgotten ?? m, profile, alreadyThere }
}
