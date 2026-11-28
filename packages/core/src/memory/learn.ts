/**
 * BL-115a: auto-learn. At the end of a turn that went well, the user's own message is scanned for lasting
 * preferences ("from now on…", "I prefer…", "以后都…") and stable facts ("we use Vitest", "我是前端开发"). Each hit
 * becomes a *suggestion* (candidate) in ~/.ode/memory.json; nothing reaches a prompt until the user accepts it.
 *
 * Local and free (no model call). Never runs when memory is off, the user turned auto-learn off, or the message says
 * "don't remember this" / 「别记住」. Text that looks like a secret is dropped. Same idea said again → the existing
 * suggestion gets seen+1 and more confidence; already-saved or rejected ideas are not suggested again.
 */
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { addMemory, loadMemoryFile, MEMORY_MAX_CHARS, memoryInSpace, memorySecretReason, saveMemoryFile, type MemoryCandidate, type MemoryItem, type MemoryScope, type MemorySpace } from './index'
import { memoryHasCjk, memoryTextKey, memorySimilarity } from './text'
import { readProfile } from './profile'

export const MEMORY_CANDIDATE_MAX = 30
export const MEMORY_REJECTED_MAX = 300
/** suggestions at least this similar to a memory / another suggestion are the same idea */
export const MEMORY_SAME = 0.6

/** "don't remember this" in the message: nothing from it is suggested */
export const NO_REMEMBER = /\b(?:don'?t|do not|never) (?:remember|memori[sz]e|save) (?:this|that|it)\b|\boff the record\b|(?:不要|别|不用|无需)(?:记住|记下|记录|保存)(?:这|这个|这些|它)?|这句别记/i

export interface LearnedSuggestion {
  text: string
  kind: 'preference' | 'fact'
  confidence: number
  /** true when the user tied it to this repo/project */
  project: boolean
}

const EN_STRONG = /\b(?:from now on|going forward|in (?:the )?future|(?:please )?always|never|every time|by default)\b/i
const EN_PREF = /\b(?:i (?:really |strongly )?(?:prefer|like|love|want you to|hate|dislike|don'?t like)|i'?d (?:rather|prefer|like you to)|my preference is|please don'?t|don'?t ever|stop (?:using|adding|writing))\b/i
const EN_FACT = /\b(?:i am an?|i'?m an?|i work (?:on|at|with|in)|my (?:name|role|job|team|timezone|time zone|editor|os|stack|main language) is|we use|our (?:team|repo|project|stack|ci) (?:uses|is|runs)|this (?:repo|project) uses)\b/i
const ZH_STRONG = /(?:以后|今后|从现在开始|从今以后|往后|每次都|始终|永远|总是|一律|默认)/
const ZH_PREF = /(?:我(?:更|比较|很|一般)?(?:喜欢|偏好|习惯|讨厌|不喜欢)|我希望你|请(?:你)?(?:总是|一直|始终|永远)|不要再|别再|尽量(?:用|使用|不要))/
const ZH_FACT = /(?:我是(?:一名|一个|个)?|我叫|我的名字是|我在\S{1,12}(?:工作|上班)|我们(?:团队|项目|公司)?(?:用|使用|采用)|这个(?:仓库|项目)(?:用|使用|采用))/
const PROJECT = /\b(?:this|the|our) (?:repo|repository|project|codebase)\b|\bin here\b|(?:这个|本|我们的)(?:仓库|项目|代码库)/i
/** one-off or task-bound wording: not a lasting preference */
const ONE_OFF = /\b(?:this time|for now|right now|just (?:this|once)|today|for this (?:task|file|function|bug|pr|commit)|in this (?:file|function|line)|this (?:file|function|line|bug|error))\b|(?:这次|这一次|暂时|先这样|今天|现在先|这个(?:文件|函数|报错|错误|bug)|这一行)/i
const QUESTION = /[?？]\s*$|^(?:how|what|why|when|where|which|who|can you|could you|would you|do you|is there|are there|should i)\b|^(?:怎么|如何|为什么|能不能|可以吗|是不是|有没有)|(?:吗|呢)\s*[。.]?$/i
const FILLER = /^(?:(?:ok(?:ay)?|also|and|so|btw|by the way|note|fyi|hey|hi|well|and also|oh|嗯|好的|好|另外|还有|对了|顺便说一下|顺便)[,，:：\s]+)+/i

function sentences(text: string): string[] {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
  return cleaned
    .split(/(?<=[.!?])\s+|[\n。！？；;]+/)
    .map((s) => s.replace(/^\s*[-*>•\d.)]+\s*/, '').trim())
    .filter(Boolean)
}

function tidy(s: string): string {
  let t = s.replace(FILLER, '').replace(/^(?:please,?\s+|请)/i, '').trim()
  t = t.replace(/[\s,，、:：]+$/, '').replace(/[.。!！]+$/, '')
  if (!memoryHasCjk(t)) t = t.charAt(0).toUpperCase() + t.slice(1)
  return t
}

/** Lasting preferences and facts in one user message (empty when it says "don't remember this"). */
export function extractMemorySuggestions(message: string): LearnedSuggestion[] {
  if (!message || NO_REMEMBER.test(message)) return []
  const out: LearnedSuggestion[] = []
  for (const raw of sentences(message)) {
    const s = raw.trim()
    const len = [...s].length
    if (len < (memoryHasCjk(s) ? 6 : 12) || len > 240) continue
    if (QUESTION.test(s) || ONE_OFF.test(s)) continue
    const strong = EN_STRONG.test(s) || ZH_STRONG.test(s)
    const pref = EN_PREF.test(s) || ZH_PREF.test(s)
    const fact = EN_FACT.test(s) || ZH_FACT.test(s)
    if (!strong && !pref && !fact) continue
    const text = tidy(s)
    if (!text || text.length > MEMORY_MAX_CHARS) continue
    if (memorySecretReason(text)) continue
    const kind = strong || pref ? 'preference' : 'fact'
    const confidence = strong && pref ? 0.8 : strong ? 0.7 : pref ? 0.6 : 0.5
    if (out.some((o) => memorySimilarity(o.text, text) >= MEMORY_SAME)) continue
    out.push({ text, kind, confidence, project: PROJECT.test(s) })
  }
  return out.slice(0, 3)
}

export interface SuggestResult {
  candidate: MemoryCandidate
  /** false: an existing suggestion was seen again */
  created: boolean
}

const sameScope = (a: { scope: MemoryScope; project?: string }, scope: MemoryScope, project?: string) =>
  a.scope === scope && (scope === 'user' || (!!a.project && !!project && path.resolve(a.project) === path.resolve(project)))

/**
 * Turn-end pass: store suggestions from `message` (the user's text for the turn). Returns new and re-seen suggestions.
 * Skips ideas already saved as a memory (in any scope that applies here) or rejected before.
 */
export function suggestMemories(home: string, i: { message: string; cwd: string; sessionId?: string; space?: MemorySpace; now?: Date }): SuggestResult[] {
  const found = extractMemorySuggestions(i.message)
  if (!found.length) return []
  const data = loadMemoryFile(home)
  const rejected = new Set(data.rejected)
  const now = (i.now ?? new Date()).toISOString()
  const out: SuggestResult[] = []
  const applies = (m: MemoryItem) => (m.scope === 'user' && memoryInSpace(m, i.space)) || (!!m.project && path.resolve(i.cwd).startsWith(path.resolve(m.project)))
  for (const f of found) {
    if (rejected.has(memoryTextKey(f.text))) continue
    if (data.memories.some((m) => applies(m) && memorySimilarity(m.text, f.text) >= MEMORY_SAME)) continue
    const scope: MemoryScope = f.project ? 'project' : 'user'
    const project = scope === 'project' ? path.resolve(i.cwd) : undefined
    const prev = data.candidates.find((c) => sameScope(c, scope, project) && memorySimilarity(c.text, f.text) >= MEMORY_SAME)
    if (prev) {
      // the same session repeating itself is not new evidence
      if (prev.sessionId === i.sessionId && i.sessionId) continue
      prev.seen += 1
      prev.confidence = Math.min(0.95, Math.round((prev.confidence + 0.15) * 100) / 100)
      prev.updatedAt = now
      if (i.sessionId) prev.sessionId = i.sessionId
      out.push({ candidate: { ...prev }, created: false })
      continue
    }
    const c: MemoryCandidate = {
      id: 'cand_' + randomBytes(5).toString('hex'),
      text: f.text,
      scope,
      ...(project ? { project } : {}),
      ...(scope === 'user' && i.space ? { space: i.space } : {}),
      kind: f.kind,
      confidence: f.confidence,
      seen: 1,
      quote: f.text.slice(0, 240),
      ...(i.sessionId ? { sessionId: i.sessionId } : {}),
      createdAt: now,
    }
    data.candidates.push(c)
    out.push({ candidate: c, created: true })
  }
  if (!out.length) return []
  // keep the newest MEMORY_CANDIDATE_MAX
  if (data.candidates.length > MEMORY_CANDIDATE_MAX) data.candidates = data.candidates.slice(-MEMORY_CANDIDATE_MAX)
  saveMemoryFile(home, data)
  return out
}

/** pending suggestions, most confident first */
export function listMemoryCandidates(home: string): MemoryCandidate[] {
  return loadMemoryFile(home).candidates.sort((a, b) => b.confidence - a.confidence || (b.updatedAt ?? b.createdAt).localeCompare(a.updatedAt ?? a.createdAt))
}

export class MemoryCandidateError extends Error {
  constructor(message: string) {
    super(message)
  }
}

/** Accept a suggestion (optionally edited / moved): it becomes a memory (source `learned`). */
export function acceptMemoryCandidate(home: string, id: string, patch: { text?: string; scope?: MemoryScope; cwd?: string } = {}, now = new Date()): { memory: MemoryItem; duplicate: boolean } {
  const data = loadMemoryFile(home)
  const c = data.candidates.find((x) => x.id === id)
  if (!c) throw new MemoryCandidateError('No such suggestion.')
  const scope = patch.scope ?? c.scope
  const r = addMemory(home, { text: patch.text ?? c.text, scope, cwd: scope === 'project' ? (patch.cwd ?? c.project) : patch.cwd, source: 'learned', ...(c.sessionId ? { sessionId: c.sessionId } : {}), ...(scope === 'user' && c.space ? { space: c.space } : {}), now })
  const after = loadMemoryFile(home)
  after.candidates = after.candidates.filter((x) => x.id !== id)
  saveMemoryFile(home, after)
  return r
}

/** Reject a suggestion: it is removed and the same idea is not suggested again. */
export function rejectMemoryCandidate(home: string, id: string): boolean {
  const data = loadMemoryFile(home)
  const c = data.candidates.find((x) => x.id === id)
  if (!c) return false
  data.candidates = data.candidates.filter((x) => x.id !== id)
  data.rejected = [...data.rejected.filter((k) => k !== memoryTextKey(c.text)), memoryTextKey(c.text)].slice(-MEMORY_REJECTED_MAX)
  saveMemoryFile(home, data)
  return true
}

/** Drop every pending suggestion (not remembered as rejected). */
export function clearMemoryCandidates(home: string): number {
  const data = loadMemoryFile(home)
  const n = data.candidates.length
  if (n) saveMemoryFile(home, { ...data, candidates: [] })
  return n
}

/** BL-115a export: memories (and pending suggestions) as portable JSON. */
export function exportMemories(home: string, now = new Date()): { exportedAt: string; memories: MemoryItem[]; candidates: MemoryCandidate[]; profile?: string } {
  const d = loadMemoryFile(home)
  // BL-352e: the profile document travels with the memories (only when there is one)
  const profile = readProfile(home).text.trim()
  return { exportedAt: now.toISOString(), memories: d.memories, candidates: d.candidates, ...(profile ? { profile } : {}) }
}
