/**
 * long-term memory and global custom instructions.
 *
 * - Custom instructions are the user's `~/.ode/AGENTS.md` (already loaded into every system prompt); the app edits
 *   that file, so the CLI, editors and the desktop share one source.
 * - Memories live in `~/.ode/memory.json`. They are written only when the agent calls the `Remember` tool (the user
 *   asked it to remember something, or stated a lasting preference) or the user adds one in settings. Each memory is
 *   either for every project (`user`) or for one folder (`project`). The list is shown, edited and deleted in settings.
 * - A memory never stores a secret: text that looks like a key, token, password or card number is refused.
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { createHash } from 'node:crypto'
import { countSecrets } from '../secrets/redact'
import { defineTool, type AgentTool } from '../tools/types'
import { readSettingsText, writeSettingsJson, writeTextAtomic } from '../settings-text'
import { keepUnreadableJson, readDataJson } from '../data-file-keep'
import { sealText } from '../enterprise/at-rest'
import { recallMemories } from './recall'

export const REMEMBER_TOOL = 'Remember'
export const RECALL_TOOL = 'Recall'
export const MEMORY_MAX_CHARS = 500
export const MEMORY_MAX_COUNT = 200
/** memories put in one system prompt (newest first beyond this) */
export const MEMORY_PROMPT_LIMIT = 60

export type MemoryScope = 'user' | 'project'
/**
 * which kind of chat a user-wide memory is for. `assistant` = life memory (family, diet, home city, routines)
 * saved in Assistant chats; `coding` = how the user codes, saved in Coding chats. No space = both (older memories, ones the
 * user added in settings, and ones the agent marked `everywhere`). Project memories never have a space (the folder decides).
 */
export type MemorySpace = 'assistant' | 'coding'
export const isMemorySpace = (v: unknown): v is MemorySpace => v === 'assistant' || v === 'coding'
/** `learned`: the user accepted a suggestion from the turn-end pass */
export type MemorySource = 'agent' | 'user' | 'learned'

export interface MemoryItem {
  id: string
  text: string
  scope: MemoryScope
  /** absolute folder for `project` memories */
  project?: string
  /** only Assistant / only Coding chats see it (user scope only; none = both) */
  space?: MemorySpace
  source: MemorySource
  /** session the agent saved it from */
  sessionId?: string
  createdAt: string
  updatedAt?: string
  /** always in the prompt, even when there are too many memories to show them all */
  pinned?: boolean
  /** short labels for Recall (lowercase) */
  tags?: string[]
  /** how often Recall returned it */
  uses?: number
  lastUsedAt?: string
  /** when the user reviewed a fact an agent saved (kept / edited it); unset = waiting for review */
  reviewedAt?: string
}

export class MemoryError extends Error {
  constructor(
    message: string,
    readonly code: 'empty' | 'too-long' | 'secret' | 'full' | 'not-found' | 'bad-scope' | 'bad-tag',
  ) {
    super(message)
  }
}

export const memoryFile = (home = os.homedir()) => path.join(home, '.ode', 'memory.json')
export const customInstructionsFile = (home = os.homedir()) => path.join(home, '.ode', 'AGENTS.md')

/** "is"/"="/"：" between a secret word and its value; adds the Chinese ones (是/为/設為/改成 …), with an optional
 *  adverb before them ("令牌现在是 …", "密码一般为 …") */
const IS = String.raw`\s*(?:(?:都|就|也|一般|通常|现在|現在|目前|已经|已經|暂时|暫時|默认|默認|应该|應該)\s*)?(?:is|was|=|:|->|＝|：|是|为|為|设为|设置为|設為|設置為|改为|改成|改為|设成|設成)\s*["'\`“‘「『]?`
/** Words that always name a secret ("my password is …", "seed phrase: …", "密码是 …", "助记词：…"). */
const SECRET_NAMES = String.raw`\b(?:password|passwd|passphrase|pass ?code|pin(?: code)?|recovery (?:code|phrase)|seed phrase|mnemonic|otp|2fa code)\b|密码|密碼|口令|暗号|暗號|助记词|助記詞|恢复码|恢復碼|恢复短语|备用码|備用碼|验证码|驗證碼|动态码|動態碼|安全码|安全碼|PIN ?码|PIN ?碼`
/** Words that may name a secret; the value must look like one (has a digit or symbol). "密钥/令牌/私钥/凭证" for. */
const KEY_NAMES = String.raw`\b(?:api[ _-]?key|access[ _-]?key|secret(?:[ _-]?key)?|auth(?:entication)?[ _-]?token|bearer token|token|private[ _-]?key|key)\b|密钥|密鑰|秘钥|秘鑰|金钥|金鑰|私钥|私鑰|令牌|权杖|權杖|凭证|憑證|凭据|憑據|访问码|訪問碼`
// The value is the run of non-space, non-CJK characters right after the connector: "验证码是6位数字" has the value "6",
// "令牌为空" none, "密码是 hunter22。" "hunter22".
const VALUE = String.raw`([^\s\u3000-\u303f\u3400-\u9fff\uff01-\uff5e]+)`
const SECRET_WORD = new RegExp(`(?:${SECRET_NAMES})${IS}${VALUE}`, 'gi')
const KEY_WORD = new RegExp(`(?:${KEY_NAMES})${IS}${VALUE}`, 'gi')
/** a secret word followed straight by a random-looking value, no "is" ("部署令牌 Xk9fQ2mLp7Rt4vBw8Zs3", "token a8F3kd92Lq0x") */
const NAME_THEN_TOKEN = new RegExp(`(?:${SECRET_NAMES}|${KEY_NAMES})\\s*["'\`“‘「『]?([A-Za-z0-9+/_=-]{12,})`, 'gi')
/** "the password is stored in …" is fine: the value is an ordinary word */
const PLAIN_WORD = /^(?:stored|kept|saved|set|in|on|at|the|a|an|from|read|loaded|managed|required|needed|not|never|always|only|used|passed|provided|defined|located|available|given|handled|rotated|optional|missing|empty|secret|private|sensitive|via|through|under|inside|per|each|env|environment)\b/i
/** a long mixed-case + digit run (keys, tokens); lowercase hex such as git SHAs, paths and identifiers are allowed */
const LONG_TOKEN = /[A-Za-z0-9+_=-]{28,}/g
const tokenLike = (m: string, digits = 4) => (m.match(/\d/g)?.length ?? 0) >= digits && (m.match(/[A-Z]/g)?.length ?? 0) >= 2 && (m.match(/[a-z]/g)?.length ?? 0) >= 2
const CARD = /\b(?:\d[ -]?){13,19}\b/
const PEM = /-----BEGIN [A-Z ]*(?:PRIVATE KEY|CERTIFICATE)-----/

function luhn(digits: string): boolean {
  let sum = 0
  let alt = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i])
    if (alt) {
      n *= 2
      if (n > 9) n -= 9
    }
    sum += n
    alt = !alt
  }
  return sum % 10 === 0
}

/** Why `text` must not be stored as a memory (it looks like it holds a secret), or undefined when it's fine. */
export function memorySecretReason(text: string): string | undefined {
  if (PEM.test(text)) return 'it contains a private key or certificate'
  if (countSecrets(text) > 0) return 'it contains something that looks like an API key, token or password'
  // every mention counts: "the password is stored in 1Password; the db password is hunter22" is refused
  for (const [, v] of text.matchAll(SECRET_WORD)) if (v!.length >= 3 && !PLAIN_WORD.test(v!)) return 'it looks like a password or passcode'
  for (const [, v] of text.matchAll(KEY_WORD)) {
    if (v!.length >= 6 && !PLAIN_WORD.test(v!) && /[\d!@#$%^&*+=]/.test(v!) && !/^(?:process\.env|os\.environ|\$|<|%)/.test(v!)) return 'it looks like a key or token'
  }
  for (const m of text.matchAll(NAME_THEN_TOKEN)) if (tokenLike(m[1]!, 3)) return 'it looks like a key or token'
  for (const m of text.match(LONG_TOKEN) ?? []) if (tokenLike(m)) return 'it contains a long random-looking string (a key or token?)'
  const card = CARD.exec(text)
  if (card) {
    const d = card[0].replace(/\D/g, '')
    if (d.length >= 13 && luhn(d)) return 'it contains what looks like a card number'
  }
  return undefined
}

function normalize(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
}

/** Check memory text: trimmed text, or a MemoryError. */
export function validateMemoryText(text: unknown): string {
  if (typeof text !== 'string' || !normalize(text)) throw new MemoryError('A memory needs some text.', 'empty')
  const t = normalize(text)
  if (t.length > MEMORY_MAX_CHARS) throw new MemoryError(`A memory can be at most ${MEMORY_MAX_CHARS} characters (this one has ${t.length}). Keep it to one short fact.`, 'too-long')
  const secret = memorySecretReason(t)
  if (secret) throw new MemoryError(`Not saved: ${secret}. Memories never store secrets.`, 'secret')
  return t
}

function isItem(x: any): x is MemoryItem {
  return !!x && typeof x === 'object' && typeof x.id === 'string' && typeof x.text === 'string' && (x.scope === 'user' || x.scope === 'project') && typeof x.createdAt === 'string'
}

/** a memory the turn-end pass suggests; it is used only after the user accepts it */
export interface MemoryCandidate {
  id: string
  text: string
  scope: MemoryScope
  project?: string
  /** the kind of chat it was said in; accepted, it is kept to that kind of chat */
  space?: MemorySpace
  kind: 'preference' | 'fact'
  /** 0..1; grows when the user says it again in another turn */
  confidence: number
  /** times it was said (distinct turns) */
  seen: number
  /** the user's words it came from (trimmed) */
  quote: string
  sessionId?: string
  createdAt: string
  updatedAt?: string
}

export interface MemoryFileData {
  memories: MemoryItem[]
  candidates: MemoryCandidate[]
  /** normalized texts the user rejected: never suggested again */
  rejected: string[]
}

const SOURCES: MemorySource[] = ['agent', 'user', 'learned']
const cleanTags = (v: unknown): string[] | undefined => {
  if (!Array.isArray(v)) return undefined
  const out = [...new Set(v.filter((x): x is string => typeof x === 'string').map((x) => x.trim().toLowerCase().replace(/\s+/g, '-')).filter((x) => x && x.length <= 32))].slice(0, 8)
  return out.length ? out : undefined
}
function cleanItem(m: MemoryItem): MemoryItem {
  const out: MemoryItem = { ...m, source: SOURCES.includes(m.source) ? m.source : 'user' }
  if (m.pinned !== true) delete out.pinned
  if (m.scope !== 'user' || !isMemorySpace(m.space)) delete out.space
  const tags = cleanTags(m.tags)
  if (tags) out.tags = tags
  else delete out.tags
  if (typeof m.uses !== 'number' || m.uses <= 0) delete out.uses
  if (typeof m.reviewedAt !== 'string') delete out.reviewedAt
  return out
}
function isCandidate(x: any): x is MemoryCandidate {
  return !!x && typeof x === 'object' && typeof x.id === 'string' && typeof x.text === 'string' && (x.scope === 'user' || x.scope === 'project') && typeof x.createdAt === 'string'
}

/** The whole memory file: memories, pending suggestions and rejected texts. Missing/unreadable = empty. */
export function loadMemoryFile(home = os.homedir()): MemoryFileData {
  try {
    const raw = readDataJson(memoryFile(home))
    const list = Array.isArray(raw) ? raw : raw?.memories
    return {
      memories: Array.isArray(list) ? list.filter(isItem).map(cleanItem) : [],
      candidates: Array.isArray(raw?.candidates)
        ? raw.candidates.filter(isCandidate).map((c: MemoryCandidate) => ({
            ...c,
            kind: c.kind === 'fact' ? 'fact' : 'preference',
            confidence: typeof c.confidence === 'number' ? Math.max(0, Math.min(1, c.confidence)) : 0.5,
            seen: typeof c.seen === 'number' && c.seen > 0 ? c.seen : 1,
            quote: typeof c.quote === 'string' ? c.quote : c.text,
          }))
        : [],
      rejected: Array.isArray(raw?.rejected) ? raw.rejected.filter((x: unknown): x is string => typeof x === 'string') : [],
    }
  } catch {
    return { memories: [], candidates: [], rejected: [] }
  }
}

/** Every saved memory (oldest first). A missing or unreadable file is an empty list. */
export function loadMemories(home = os.homedir()): MemoryItem[] {
  return loadMemoryFile(home).memories
}

export function saveMemoryFile(home: string, data: MemoryFileData) {
  const file = memoryFile(home)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  keepUnreadableJson(file)
  const tmp = `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`
  const body: Record<string, unknown> = { version: 1, memories: data.memories }
  if (data.candidates.length) body.candidates = data.candidates
  if (data.rejected.length) body.rejected = data.rejected
  fs.writeFileSync(tmp, sealText(JSON.stringify(body, null, 2)) + '\n', { mode: 0o600 })
  fs.renameSync(tmp, file)
}

function saveMemories(home: string, list: MemoryItem[]) {
  saveMemoryFile(home, { ...loadMemoryFile(home), memories: list })
}

const sameFolder = (a: string, b: string) => path.resolve(a) === path.resolve(b)
/** `cwd` is the project folder or inside it */
const inProject = (project: string, cwd: string) => {
  const p = path.resolve(project)
  const c = path.resolve(cwd)
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep)
}

/** a user memory reaches a chat of `space` when it has no space or the same one (no `space` = every memory) */
export const memoryInSpace = (m: Pick<MemoryItem, 'space'>, space?: MemorySpace) => !space || !m.space || m.space === space

/**
 * Memories that apply in `cwd`: every user memory plus the project memories of this folder (or a parent of it).
 * with `space`, user memories of the other space (life memory in Coding, coding habits in Assistant) are left out.
 */
export function memoriesFor(home: string, cwd: string, space?: MemorySpace): MemoryItem[] {
  return loadMemories(home).filter((m) => m.scope === 'user' ? memoryInSpace(m, space) : m.project && inProject(m.project, cwd))
}

export interface AddMemoryInput {
  text: string
  scope?: MemoryScope
  /** folder for project memories */
  cwd?: string
  source?: MemorySource
  sessionId?: string
  tags?: string[]
  pinned?: boolean
  /** user scope only */
  space?: MemorySpace
  now?: Date
}

/** Save a memory. The same text in the same scope is not saved twice (`duplicate` is then true). */
export function addMemory(home: string, i: AddMemoryInput): { memory: MemoryItem; duplicate: boolean } {
  const text = validateMemoryText(i.text)
  const scope = i.scope ?? 'user'
  if (scope !== 'user' && scope !== 'project') throw new MemoryError('scope must be "user" or "project"', 'bad-scope')
  if (scope === 'project' && (!i.cwd || !path.isAbsolute(i.cwd))) throw new MemoryError('A project memory needs the project folder.', 'bad-scope')
  const list = loadMemories(home)
  const project = scope === 'project' ? path.resolve(i.cwd!) : undefined
  const dup = list.find((m) => m.scope === scope && (scope === 'user' || (m.project && sameFolder(m.project, project!))) && m.text.toLowerCase() === text.toLowerCase())
  if (dup) {
    // the same fact said in the other kind of chat (or saved for both) now applies in both
    if (scope === 'user' && dup.space && dup.space !== i.space) {
      const both = { ...dup }
      delete both.space
      saveMemories(home, list.map((m) => (m.id === dup.id ? both : m)))
      return { memory: both, duplicate: true }
    }
    return { memory: dup, duplicate: true }
  }
  if (list.length >= MEMORY_MAX_COUNT) throw new MemoryError(`Memory is full (${MEMORY_MAX_COUNT} items). Delete some in Settings → Memory first.`, 'full')
  const memory: MemoryItem = {
    id: 'mem_' + randomBytes(5).toString('hex'),
    text,
    scope,
    ...(project ? { project } : {}),
    ...(scope === 'user' && isMemorySpace(i.space) ? { space: i.space } : {}),
    source: i.source ?? 'user',
    ...(i.sessionId ? { sessionId: i.sessionId } : {}),
    ...(cleanTags(i.tags) ? { tags: cleanTags(i.tags) } : {}),
    ...(i.pinned ? { pinned: true } : {}),
    createdAt: (i.now ?? new Date()).toISOString(),
  }
  saveMemories(home, [...list, memory])
  return { memory, duplicate: false }
}

/** Change a memory's text (and optionally its scope). */
export function updateMemory(home: string, id: string, patch: { text?: string; scope?: MemoryScope; cwd?: string; pinned?: boolean; tags?: string[]; space?: MemorySpace | null }, now = new Date()): MemoryItem {
  const list = loadMemories(home)
  const i = list.findIndex((m) => m.id === id)
  if (i < 0) throw new MemoryError('No such memory.', 'not-found')
  const cur = { ...list[i]! }
  if (patch.text !== undefined) cur.text = validateMemoryText(patch.text)
  if (patch.scope !== undefined) {
    if (patch.scope === 'user') {
      cur.scope = 'user'
      delete cur.project
    } else if (patch.scope === 'project') {
      const folder = patch.cwd ?? cur.project
      if (!folder || !path.isAbsolute(folder)) throw new MemoryError('A project memory needs the project folder.', 'bad-scope')
      cur.scope = 'project'
      cur.project = path.resolve(folder)
      delete cur.space
    } else throw new MemoryError('scope must be "user" or "project"', 'bad-scope')
  }
  if (patch.pinned !== undefined) {
    if (patch.pinned) cur.pinned = true
    else delete cur.pinned
  }
  if (patch.tags !== undefined) {
    const tags = cleanTags(patch.tags)
    if (tags) cur.tags = tags
    else delete cur.tags
  }
  // null = both kinds of chat; a project memory has no space
  if (patch.space !== undefined) {
    if (patch.space !== null && !isMemorySpace(patch.space)) throw new MemoryError('space must be "assistant", "coding" or null', 'bad-scope')
    if (patch.space && cur.scope !== 'user') throw new MemoryError('Only a memory for every project can be kept to Assistant or Coding chats.', 'bad-scope')
    if (patch.space) cur.space = patch.space
    else delete cur.space
  }
  // pinning is not an edit of the memory itself
  if (patch.text !== undefined || patch.scope !== undefined || patch.tags !== undefined || patch.space !== undefined) cur.updatedAt = now.toISOString()
  // changing the words of a fact an agent saved counts as reviewing it
  if (patch.text !== undefined && cur.source === 'agent') cur.reviewedAt = now.toISOString()
  list[i] = cur
  saveMemories(home, list)
  return cur
}

/** project-scoped tombstone; no raw memory text goes into the rejected list. */
export const autoProjectRejectionKey = (cwd: string, text: string) => 'auto-project:' + createHash('sha256').update(path.resolve(cwd) + '\n' + text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()).digest('hex')

/** Delete one memory; false when it wasn't there. */
export function deleteMemory(home: string, id: string): boolean {
  return forgetMemories(home, [id]).length > 0
}

/**
 * put a just-forgotten memory back exactly as it was (same id, source, tags, pin, use count), for Undo.
 * The text is checked again (secrets are still refused); an existing id or the same text in the same place
 * is not added twice (`duplicate`).
 */
export function restoreMemory(home: string, item: MemoryItem): { memory: MemoryItem; duplicate: boolean } {
  if (!item || typeof item !== 'object') throw new MemoryError('Nothing to restore.', 'empty')
  const text = validateMemoryText(item.text)
  const scope = item.scope
  if (scope !== 'user' && scope !== 'project') throw new MemoryError('scope must be "user" or "project"', 'bad-scope')
  if (scope === 'project' && (typeof item.project !== 'string' || !path.isAbsolute(item.project))) throw new MemoryError('A project memory needs the project folder.', 'bad-scope')
  if (typeof item.id !== 'string' || !/^mem_[a-z0-9]{1,40}$/i.test(item.id)) throw new MemoryError('That memory has no valid id.', 'bad-scope')
  const list = loadMemories(home)
  const same = list.find((m) => m.id === item.id) ?? list.find((m) => m.scope === scope && (scope === 'user' || (!!m.project && sameFolder(m.project, item.project!))) && m.text.toLowerCase() === text.toLowerCase())
  if (same) return { memory: same, duplicate: true }
  if (list.length >= MEMORY_MAX_COUNT) throw new MemoryError(`Memory is full (${MEMORY_MAX_COUNT} items). Delete some in Settings → Memory first.`, 'full')
  const valid = (v: unknown) => typeof v === 'string' && !Number.isNaN(Date.parse(v))
  const memory = cleanItem({
    id: item.id,
    text,
    scope,
    ...(scope === 'project' ? { project: path.resolve(item.project!) } : {}),
    ...(scope === 'user' && isMemorySpace(item.space) ? { space: item.space } : {}),
    source: item.source,
    ...(typeof item.sessionId === 'string' ? { sessionId: item.sessionId } : {}),
    ...(item.tags ? { tags: item.tags } : {}),
    ...(item.pinned === true ? { pinned: true } : {}),
    ...(typeof item.uses === 'number' && item.uses > 0 ? { uses: Math.floor(item.uses) } : {}),
    ...(valid(item.lastUsedAt) ? { lastUsedAt: item.lastUsedAt } : {}),
    createdAt: valid(item.createdAt) ? item.createdAt : new Date().toISOString(),
    ...(valid(item.updatedAt) ? { updatedAt: item.updatedAt } : {}),
    ...(valid(item.reviewedAt) ? { reviewedAt: item.reviewedAt } : {}),
  } as MemoryItem)
  saveMemories(home, [...list, memory])
  return { memory, duplicate: false }
}

/** forget several memories at once (one write). Returns the forgotten ones as they were, for Undo. */
export function forgetMemories(home: string, ids: readonly string[]): MemoryItem[] {
  const want = new Set(ids.filter((x) => typeof x === 'string'))
  if (!want.size) return []
  const data = loadMemoryFile(home)
  const list = data.memories
  const gone = list.filter((m) => want.has(m.id))
  const rejected = gone.filter((m) => m.project && m.tags?.includes('auto-project')).map((m) => autoProjectRejectionKey(m.project!, m.text))
  if (gone.length) saveMemoryFile(home, { ...data, memories: list.filter((m) => !want.has(m.id)), rejected: [...new Set([...data.rejected, ...rejected])].slice(-1000) })
  return gone
}

/** Undo for a bulk forget: `restoreMemory` for each; failures are listed (text start + reason), not thrown. */
export function restoreMemories(home: string, items: readonly MemoryItem[]): { restored: number; duplicates: number; failed: string[] } {
  let restored = 0
  let duplicates = 0
  const failed: string[] = []
  for (const item of items) {
    try {
      if (restoreMemory(home, item).duplicate) duplicates++
      else restored++
    } catch (e) {
      failed.push(`${typeof item?.text === 'string' ? item.text.slice(0, 60) : (item as MemoryItem | undefined)?.id}: ${(e as Error).message}`)
    }
  }
  return { restored, duplicates, failed }
}

/**
 * Undo for an edit — put the memory back exactly as `before` (text, folder, tags, pin, dates).
 * When it was forgotten since, it is restored instead. The text is checked again (secrets are still refused).
 */
export function revertMemoryEdit(home: string, before: MemoryItem): { memory: MemoryItem; restored: boolean } {
  const list = loadMemories(home)
  const i = list.findIndex((m) => m.id === before?.id)
  if (i < 0) return { memory: restoreMemory(home, before).memory, restored: true }
  const text = validateMemoryText(before.text)
  if (before.scope === 'project' && (typeof before.project !== 'string' || !path.isAbsolute(before.project))) throw new MemoryError('A project memory needs the project folder.', 'bad-scope')
  const cur = list[i]!
  const back = cleanItem({ ...cur, ...before, text, ...(typeof cur.uses === 'number' ? { uses: cur.uses } : {}), ...(cur.lastUsedAt ? { lastUsedAt: cur.lastUsedAt } : {}) } as MemoryItem)
  if (before.scope === 'user') delete back.project
  if (!before.space) delete back.space
  if (!before.updatedAt) delete back.updatedAt
  if (!before.pinned) delete back.pinned
  if (!before.tags?.length) delete back.tags
  list[i] = back
  saveMemories(home, list)
  return { memory: back, restored: false }
}

/** one memory's tags before a tag rename/merge/remove, so Undo can put them back */
export interface MemoryTagsSnapshot {
  id: string
  tags?: string[]
  updatedAt?: string
}
export interface MemoryTagChange {
  /** memories whose tags changed */
  changed: number
  /** of those, how many already had the new tag (the two became one) */
  merged: number
  /** the tag after cleaning ('' for remove) */
  to: string
  /** tags as they were, for Undo (POST /api/memory/tags/restore) */
  before: MemoryTagsSnapshot[]
}

const oneTag = (v: unknown): string => (typeof v === 'string' ? v.trim().toLowerCase().replace(/\s+/g, '-') : '')

/**
 * rename tag `from` to `to` on every memory that has it. When a memory already has `to`, the two become
 * one (merge). `to` = '' removes the tag everywhere. Throws `not-found` when no memory has `from`.
 */
export function renameMemoryTag(home: string, from: string, to: string, now = new Date()): MemoryTagChange {
  const a = oneTag(from)
  const b = oneTag(to)
  if (!a) throw new MemoryError('Say which tag to change.', 'empty')
  if (b.length > 32) throw new MemoryError('A tag can be at most 32 characters.', 'too-long')
  if (b && /[,，#]/.test(b)) throw new MemoryError('A tag can’t contain commas or #.', 'bad-tag')
  const list = loadMemories(home)
  if (!list.some((m) => m.tags?.includes(a))) throw new MemoryError(`No memory has the tag #${a}.`, 'not-found')
  if (a === b) return { changed: 0, merged: 0, to: b, before: [] }
  const before: MemoryTagsSnapshot[] = []
  let merged = 0
  const next = list.map((m) => {
    if (!m.tags?.includes(a)) return m
    before.push({ id: m.id, tags: [...m.tags], ...(m.updatedAt ? { updatedAt: m.updatedAt } : {}) })
    const had = !!b && m.tags.includes(b)
    if (had) merged++
    const tags = had || !b ? m.tags.filter((x) => x !== a) : m.tags.map((x) => (x === a ? b : x))
    const cur: MemoryItem = { ...m, updatedAt: now.toISOString() }
    if (tags.length) cur.tags = tags
    else delete cur.tags
    return cur
  })
  saveMemories(home, next)
  return { changed: before.length, merged, to: b, before }
}

/** remove a tag from every memory (the memories stay). */
export const removeMemoryTag = (home: string, tag: string, now = new Date()): MemoryTagChange => renameMemoryTag(home, tag, '', now)

/** Undo for a tag rename/merge/remove: put each memory's tags (and its last-changed time) back. Missing memories are skipped. */
export function restoreMemoryTags(home: string, items: MemoryTagsSnapshot[]): { restored: number } {
  if (!Array.isArray(items)) throw new MemoryError('Nothing to restore.', 'empty')
  const by = new Map(items.filter((x) => x && typeof x.id === 'string').map((x) => [x.id, x]))
  let restored = 0
  const next = loadMemories(home).map((m) => {
    const s = by.get(m.id)
    if (!s) return m
    restored++
    const cur: MemoryItem = { ...m }
    const tags = cleanTags(s.tags)
    if (tags) cur.tags = tags
    else delete cur.tags
    if (typeof s.updatedAt === 'string' && !Number.isNaN(Date.parse(s.updatedAt))) cur.updatedAt = s.updatedAt
    else delete cur.updatedAt
    return cur
  })
  if (restored) saveMemories(home, next)
  return { restored }
}

/** Delete every memory, or only the user-wide ones / one project's. Returns how many were removed. */
export function clearMemories(home: string, which: { scope?: MemoryScope; project?: string } = {}): number {
  const list = loadMemories(home)
  const gone = (m: MemoryItem) => (!which.scope || m.scope === which.scope) && (!which.project || (!!m.project && sameFolder(m.project, which.project)))
  return forgetMemories(home, list.filter(gone).map((m) => m.id)).length
}

/** The global custom instructions (`~/.ode/AGENTS.md`), '' when there are none. */
export function readCustomInstructions(home = os.homedir()): string {
  try {
    return fs.readFileSync(customInstructionsFile(home), 'utf8')
  } catch {
    return ''
  }
}

export const CUSTOM_INSTRUCTIONS_MAX = 20_000

/** Save the global custom instructions; empty text removes the file. */
export function saveCustomInstructions(home: string, text: string): { path: string; chars: number } {
  if (typeof text !== 'string') throw new Error('instructions must be text')
  const t = text.replace(/\r\n?/g, '\n')
  if (t.length > CUSTOM_INSTRUCTIONS_MAX) throw new Error(`custom instructions can be at most ${CUSTOM_INSTRUCTIONS_MAX} characters`)
  const file = customInstructionsFile(home)
  if (!t.trim()) {
    fs.rmSync(file, { force: true })
    return { path: file, chars: 0 }
  }
  const secret = countSecrets(t) > 0
  if (secret) throw new Error('custom instructions look like they contain an API key or token; keep secrets in environment variables')
  writeTextAtomic(file, t.endsWith('\n') ? t : t + '\n')
  return { path: file, chars: t.trim().length }
}

/** with more memories than this, only pinned + the most useful go in the prompt; Recall finds the rest */
export const MEMORY_PROMPT_SHOWN = 30

export interface PromptMemories {
  shown: MemoryItem[]
  hidden: number
}

/** Keep pins, then promote up to six matches inside the existing budget. The rest
 * keep the usage/recency policy. Only user-entered or reviewed facts get a boost.
 * This ranking is local and never increments Recall usage or saves the query. */
export function promptMemories(memories: MemoryItem[], limit = MEMORY_PROMPT_SHOWN, query = ''): PromptMemories {
  if (limit <= 0) return { shown: [], hidden: memories.length }
  if (memories.length <= limit) return { shown: memories, hidden: 0 }
  const pinned = memories.filter((m) => m.pinned).slice(-limit)
  const keep = new Set(pinned)
  if (query && keep.size < limit) {
    const approved = memories.filter((m) => !m.pinned && (m.source === 'user' || m.reviewedAt || (m.source === 'learned' && !m.tags?.includes('auto-project'))))
    const hits = recallMemories(approved, query, { limit: Math.min(6, limit - keep.size), preferProject: true })
    for (const hit of hits) keep.add(hit.memory)
  }
  const rest = memories
    .filter((m) => !m.pinned && !keep.has(m))
    .map((m, i) => ({ m, i }))
    .sort((a, b) => (b.m.uses ?? 0) - (a.m.uses ?? 0) || b.i - a.i)
    .slice(0, limit - keep.size)
    .map((x) => x.m)
  for (const m of rest) keep.add(m)
  // keep file order (oldest first) so the prompt is stable between turns
  const shown = memories.filter((m) => keep.has(m))
  return { shown, hidden: memories.length - shown.length }
}

/** The `<memory>` block for the system prompt ('' when there's nothing to say and the tool is off). */
export function memoryPrompt(memories: MemoryItem[] | PromptMemories, o: { tool: boolean; recall?: boolean; space?: MemorySpace }): string {
  const { shown, hidden } = Array.isArray(memories) ? promptMemories(memories) : memories
  const lines: string[] = []
  const life = o.space === 'assistant'
  if (shown.length) {
    lines.push(
      life
        ? 'What you know about the user from earlier chats (their life, people, habits and preferences). Use it naturally when it helps; they may be out of date.'
        : 'Things the user asked you to remember from earlier sessions. Follow them unless the user says otherwise now; they may be out of date.',
    )
    for (const m of shown) lines.push(`- ${m.text.replace(/\n+/g, ' ')}${m.scope === 'project' ? ' (this project)' : ''}`)
  }
  if (hidden && o.recall)
    lines.push(`\n${hidden} more saved ${hidden === 1 ? 'memory is' : 'memories are'} not listed here. Call ${RECALL_TOOL} with a few keywords when the task may depend on the user's preferences or facts about this project.`)
  if (o.tool && life)
    lines.push(
      `${shown.length ? '\n' : ''}Use the ${REMEMBER_TOOL} tool when the user asks you to remember something or tells you a lasting fact about their life or preferences (family and friends, birthdays, diet, home city, routines, how they like answers). These stay in Assistant chats; set everywhere only for preferences that also matter when coding (language, name). Never save secrets, passwords, ID / card / account numbers, health records or details that only matter today.`,
    )
  else if (o.tool)
    lines.push(
      `${shown.length ? '\n' : ''}Use the ${REMEMBER_TOOL} tool only when the user asks you to remember something or states a lasting preference about how you should work (e.g. "always use pnpm", "answer in Chinese"). Never save secrets, credentials, personal data, or details that only matter for the current task.`,
    )
  return lines.length ? `<memory>\n${lines.join('\n')}\n</memory>` : ''
}

/** where a saved memory applies, for the Remember tool's answer */
export const memoryWhere = (m: Pick<MemoryItem, 'scope' | 'space'>) => (m.scope === 'project' ? 'this project' : m.space === 'assistant' ? 'Assistant chats' : m.space === 'coding' ? 'Coding chats' : 'all projects')

type RememberInput = { memory: string; scope?: MemoryScope; everywhere?: boolean; tags?: string[] }

/**
 * `Remember`: save one durable fact to the user's long-term memory.
 * `space` = the kind of chat it runs in. Assistant chats save life memory (only Assistant chats see it); Coding
 * chats save user-wide habits for Coding chats only; `everywhere: true` saves for both. No space (bots, old hosts) = both.
 */
export function createRememberTool(o: { home: string; cwd: string; sessionId?: string; space?: MemorySpace; onSaved?: (m: MemoryItem) => void }): AgentTool<RememberInput> {
  const tags = z.array(z.string()).max(8).optional().describe('Optional short labels that help find it later with Recall, e.g. ["tooling", "git"]')
  const everywhere = z.boolean().optional().describe('true = also in the other kind of chat (Assistant / Coding), e.g. language, name')
  const life = o.space === 'assistant'
  return defineTool<RememberInput>({
    name: REMEMBER_TOOL,
    kind: 'read',
    description: life
      ? `Save one short, lasting fact about the user's life or preferences (people, birthdays, diet, home city, routines, how they like answers) so later Assistant chats know it. Use it when the user asks you to remember something or tells you such a fact. One standalone sentence, max ${MEMORY_MAX_CHARS} characters. Never store secrets, passwords, ID / card / account numbers; such text is refused.`
      : `Save one short, durable fact to the user's long-term memory so future sessions know it. Use it ONLY when the user explicitly asks you to remember something, or states a lasting preference about how you should work. Write it as a standalone instruction or fact (max ${MEMORY_MAX_CHARS} characters). scope "project" = only for this folder; "user" (default) = every project. Never store secrets, passwords, keys, tokens or personal data; such text is refused.`,
    inputSchema: (life
      ? z.object({ memory: z.string().describe('The fact, e.g. "My daughter Mia was born on 2019-04-12"'), ...(o.space ? { everywhere } : {}), tags })
      : z.object({
          memory: z.string().describe('The fact or preference, e.g. "Use pnpm, not npm, in this repo"'),
          scope: z.enum(['user', 'project']).optional().describe('"user" (default): every project; "project": only this folder'),
          ...(o.space ? { everywhere } : {}),
          tags,
        })) as unknown as z.ZodType<RememberInput>,
    subject: () => ({ tool: REMEMBER_TOOL, kind: 'read', paths: [] }),
    async execute(i) {
      try {
        const scope = life ? 'user' : (i.scope ?? 'user')
        const space = scope === 'user' && o.space && i.everywhere !== true ? o.space : undefined
        const r = addMemory(o.home, { text: i.memory, scope, cwd: o.cwd, source: 'agent', sessionId: o.sessionId, ...(space ? { space } : {}), ...(i.tags ? { tags: i.tags } : {}) })
        if (!r.duplicate) o.onSaved?.(r.memory)
        return {
          output: r.duplicate
            ? `Already remembered (${r.memory.id}): ${r.memory.text}`
            : `Remembered (${r.memory.id}, ${memoryWhere(r.memory)}): ${r.memory.text}\nThe user can review or delete it in Settings → Memory.`,
        }
      } catch (e: any) {
        return { output: e?.message ?? String(e), isError: true }
      }
    },
  })
}

/** Memory on/off for new sessions, in ~/.ode/settings.json (`memory.enabled`); other settings are kept. */
export function saveMemoryEnabled(home: string, enabled: boolean): boolean {
  if (typeof enabled !== 'boolean') throw new Error('enabled must be true or false')
  saveMemorySetting(home, { enabled })
  return enabled
}

/** memory settings in ~/.ode/settings.json (`memory.enabled`, `memory.autoLearn`, `memory.pastChats`); other settings are kept. */
export function saveMemorySetting(home: string, patch: { enabled?: boolean; autoLearn?: boolean; pastChats?: boolean }): void {
  const file = path.join(home, '.ode', 'settings.json')
  let s: Record<string, unknown> = {}
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(readSettingsText(file))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`)
    s = parsed
  }
  const cur = s.memory && typeof s.memory === 'object' && !Array.isArray(s.memory) ? (s.memory as Record<string, unknown>) : {}
  s.memory = { ...cur, ...patch }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSettingsJson(file, s)
}

export * from './text'
export * from './learn'
export * from './recall'
export * from './transfer'
export * from './undo'
export * from './clear'
export * from './past-chats'
export * from './past-chat-recap'
export * from './command-file-changes'
export * from './session-diff'
export * from './profile'
export * from './profile-transfer'
